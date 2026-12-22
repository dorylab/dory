import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import type { DBService } from '@dory/database';
import { listWorkWriteDatabases, workWriteCapabilities } from '@dory/drivers/work-writes';
import { newEntityId } from '@dory/shared/id';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import type { WorkWriteChoice, WorkWriteMode, WorkWriteState } from '@dory/shared/types/work-write';
import { getAnalysisDatabases } from '@dory/shared/utils/analysis-scope';
import { z } from 'zod';
import { allowsSource } from './apps/permissions';
import { resolveOrganizationAccess } from './authz';
import { ensureConnection } from './ensure-connection';
import { getSqlAuditConnectionSnapshot } from './sql-audit';
import { validateAnalysisScope } from './work-documents';
import { resolveWorkProject } from './work-projects';

export type WriteContext = { db: DBService; req: NextRequest; organizationId: string; userId: string; sessionId: string };
export const writeChoice = z.strictObject({
    mode: z.enum(['read', 'ask', 'full']),
    targets: z.array(z.string().length(64)).max(5000).optional(),
    policyRevision: z.string().optional(),
});
export const ownerOf = ({ organizationId, userId, sessionId }: WriteContext) => ({ organizationId, userId, sessionId });

export function effectiveWriteMode(input: {
    writable: boolean;
    allowFull: boolean;
    mode: WorkWriteMode;
    granted: string[];
    targets: string[];
    incomplete: boolean;
}): WorkWriteMode {
    if (!input.writable || input.mode === 'read') return 'read';
    if (input.mode !== 'full' || !input.allowFull || input.incomplete || !input.targets.length || input.targets.some(id => !input.granted.includes(id))) return 'ask';
    return 'full';
}

async function inspectConnection(ctx: WriteContext, scope: AnalysisScope, connectionId: string) {
    const driver = await ensureConnection(ctx.req, { organizationId: ctx.organizationId, level: 'write', workTarget: { connectionId, userId: ctx.userId } });
    if ('response' in driver) throw new Error('Data source unavailable.');
    const snapshot = getSqlAuditConnectionSnapshot(driver);
    if (!snapshot || snapshot.connectionId !== connectionId || driver.config.id !== connectionId) throw new Error('Unverified write identity.');
    const config = driver.config;
    if (config.options?.managedBy === 'local-files' || config.options?.readOnly || config.options?.readonly || config.options?.access_mode === 'READ_ONLY') return [];
    const selected = getAnalysisDatabases(scope, connectionId);
    const databases = await listWorkWriteDatabases(driver, selected);
    return databases.map(database => {
        const key = createHash('sha256')
            .update(
                JSON.stringify([
                    scope.projectId,
                    scope.projectRevision,
                    connectionId,
                    snapshot.identityFingerprint,
                    config.type,
                    config.host,
                    config.port,
                    config.path,
                    config.database,
                    config.updatedAt,
                    config.configVersion,
                    config.options,
                    database,
                ]),
            )
            .digest('hex');
        return { key, connectionId, database, driver, identityId: snapshot.identityId, connection: snapshot.connectionName ?? connectionId };
    });
}

async function inspect(ctx: WriteContext, scope: AnalysisScope) {
    const { db, userId, organizationId } = ctx;
    const [policy, access] = await Promise.all([db.chat.writes.policy(organizationId), resolveOrganizationAccess(organizationId, userId)]);
    const permissions = access?.permissions;
    const eligible = Boolean(
        access?.isMember && permissions?.work?.write && permissions.sql?.write && permissions.sql.read && permissions.connection.read && permissions.data.read,
    );
    let incomplete = false;
    const targets: Awaited<ReturnType<typeof inspectConnection>> = [];
    if (policy.writable && eligible && scope.connectionMode !== 'none') {
        const available = await db.connections.list(organizationId);
        const candidates = available.filter(
            ({ connection: c }) => scope.connectionIds.includes(c.id) && allowsSource(access, c.id) && allowsSource(access, c.id, 'write') && workWriteCapabilities[c.type]?.length,
        );
        for (let start = 0; start < candidates.length; start += 4) {
            const sources = await Promise.all(
                candidates.slice(start, start + 4).map(({ connection }) =>
                    inspectConnection(ctx, scope, connection.id).catch(() => {
                        incomplete = true;
                        return [];
                    }),
                ),
            );
            targets.push(...sources.flat());
        }
    }
    const restricted: WorkWriteState['restricted'] = !policy.writable ? 'workspace' : !eligible ? 'member' : !targets.length ? 'scope' : undefined;
    return { policy, targets, keys: targets.map(t => t.key).sort(), incomplete, restricted };
}

async function scopeFor(ctx: WriteContext, preview?: AnalysisScope) {
    const { db } = ctx;
    const owner = ownerOf(ctx);
    const chat = owner.sessionId ? await db.chat.readSession(owner) : null;
    if (chat && (chat.type !== 'global' || chat.userId !== owner.userId || chat.tabId || chat.archivedAt)) throw new Error('Work unavailable.');
    if (!chat && !preview) throw new Error('Work unavailable.');
    const connectionId = chat?.connectionId;
    const stored =
        chat?.metadata?.analysisScope ??
        (connectionId
            ? {
                  connectionMode: 'manual',
                  connectionIds: [connectionId],
                  databasesByConnection: chat?.activeDatabase ? { [connectionId]: chat.activeDatabase } : undefined,
              }
            : { connectionIds: [], connectionMode: 'none' });
    const scope = chat?.projectId
        ? (await resolveWorkProject(db, owner, chat.projectId, chat.metadata?.projectSelection, Number(chat.metadata?.projectRevision))).scope
        : !chat && preview?.projectId
          ? (await resolveWorkProject(db, owner, preview.projectId, preview, preview.projectRevision)).scope
          : await validateAnalysisScope(db, owner, preview ?? stored);
    if (connectionId && !chat?.metadata?.analysisScope && (scope.connectionIds.length !== 1 || scope.connectionIds[0] !== connectionId)) throw new Error('Connection changed.');
    return { chat, scope };
}

export async function writeAccess(ctx: WriteContext, options: { preview?: AnalysisScope; choice?: WorkWriteChoice; requestId?: string; expectedRevision?: string } = {}) {
    const owner = ownerOf(ctx);
    const repo = ctx.db.chat.writes;
    const previous = owner.sessionId ? await repo.session(owner) : undefined;
    const { chat, scope } = await scopeFor(ctx, options.preview).catch(async error => {
        // A revoked or moved source can make validating the old selection fail.
        // Invalidate grants even if the source is restored later.
        if (previous && previous.mode !== 'read') await repo.save({ ...previous, revision: newEntityId(), mode: 'read', targets: [] }, previous.revision);
        throw error;
    });
    if (options.expectedRevision && previous?.revision !== options.expectedRevision) throw new Error('Stale write session.');
    const { policy, targets, keys, incomplete, restricted } = await inspect(ctx, scope);
    const initial = !previous && (!chat || !chat.lastMessageAt);
    const choice = options.choice;
    const selected = choice?.mode ?? previous?.mode ?? (initial ? 'ask' : 'read');
    const currentPolicy = (choice?.policyRevision ?? previous?.policyRevision ?? policy.revision) === policy.revision;
    const mode = effectiveWriteMode({
        mode: selected,
        writable: !restricted && currentPolicy,
        allowFull: policy.allowFull,
        granted: choice?.targets ?? previous?.targets ?? [],
        targets: keys,
        incomplete,
    });
    const expanded = (!choice && previous?.expanded) || (selected === 'full' && mode === 'ask');
    const changed = previous?.mode !== mode || previous?.policyRevision !== policy.revision || JSON.stringify(previous.targets) !== JSON.stringify(keys);
    // The composer can preview a draft scope, but it cannot grant access to a
    // target outside the scope persisted by the server for the current turn.
    let revision = previous?.revision;
    if (chat && !options.preview && (choice || options.requestId || (previous && changed))) {
        revision = changed || choice ? newEntityId() : previous!.revision;
        const saved = await repo.save(
            { ...owner, mode, revision, policyRevision: policy.revision, targets: keys, scope, expanded, requestId: options.requestId ?? previous?.requestId ?? null },
            previous?.revision,
        );
        revision = saved.revision;
    }
    if (options.expectedRevision && (await repo.session(owner))?.revision !== revision) throw new Error('Write permissions changed.');
    const state: WorkWriteState = {
        mode,
        writable: !restricted,
        allowFull: !restricted && policy.allowFull && !incomplete,
        restricted: restricted ?? (expanded ? 'expanded' : undefined),
        batches: [],
        saved: Boolean(chat),
        revision,
        targets: keys,
        policyRevision: policy.revision,
    };
    return { state, targets, requestId: options.requestId ?? previous?.requestId, changed };
}

export async function writeStatus(ctx: WriteContext, preview?: AnalysisScope) {
    const owner = ownerOf(ctx);
    const chat = owner.sessionId ? await ctx.db.chat.readSession(owner) : null;
    const { state, targets } = await writeAccess(ctx, chat ? {} : { preview });
    if (state.revision) {
        const batches = await ctx.db.chat.writes.list(owner, state.revision);
        // A draft selection is not a grant. Hide approvals outside the current
        // picker until that selection has been saved by a new Work turn.
        const visible = targets.filter(target => {
            if (!preview) return true;
            if (preview.connectionMode === 'none') return false;
            const automatic = preview.connectionMode === 'auto' || (!preview.connectionMode && !preview.connectionIds.length);
            return (automatic || preview.connectionIds.includes(target.connectionId)) && (getAnalysisDatabases(preview, target.connectionId)?.includes(target.database) ?? true);
        });
        state.batches = batches
            .filter(b => b.status !== 'pending' || visible.some(t => t.connectionId === b.connectionId && t.database === b.database))
            .map(({ connectionId: _id, ...b }) => ({
                ...b,
                steps: b.steps.map(({ check: _check, append: _append, ...step }) => ({ ...step, params: b.status === 'pending' ? step.params : [] })),
            }));
    }
    return state;
}

import { createHash } from 'node:crypto';
import type { NextRequest } from 'next/server';
import type { DBService } from '@dory/database';
import { workWriteCapabilities } from '@dory/drivers/work-writes';
import { newEntityId } from '@dory/shared/id';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import type { WorkWriteChoice, WorkWriteMode, WorkWriteState } from '@dory/shared/types/work-write';
import { getAnalysisDatabases } from '@dory/shared/utils/analysis-scope';
import { z } from 'zod';
import { isPluginConnection } from '@getdory/app-protocol';
import { pluginWriteTargets } from './apps/work-agent';
import { allowsSource } from './apps/permissions';
import { resolveOrganizationAccess } from './authz';
import { ensureConnection } from './ensure-connection';
import { verifiedWriteDatabases } from '@/lib/connection/work-write-target';
import { validateAnalysisScope } from './work-documents';
import { resolveWorkProject } from './work-projects';
import { workActionStatus } from './work-action-approval';
import { workTurnMode } from './work-write-mode';

export type WriteContext = { db: DBService; req: NextRequest; organizationId: string; userId: string; sessionId: string };
export const writeChoice = z.strictObject({
    mode: z.enum(['read', 'ask', 'full']),
    targets: z.array(z.string().length(64)).max(5000).optional(),
    policyRevision: z.string().optional(),
});
export const ownerOf = ({ organizationId, userId, sessionId }: WriteContext) => ({ organizationId, userId, sessionId });

export function effectiveWriteMode(input: { writable: boolean; allowFull: boolean; mode: WorkWriteMode }): WorkWriteMode {
    if (!input.writable || input.mode === 'read') return 'read';
    return input.mode === 'full' && input.allowFull ? 'full' : 'ask';
}

async function inspectConnection(ctx: WriteContext, scope: AnalysisScope, connectionId: string) {
    const driver = await ensureConnection(ctx.req, { organizationId: ctx.organizationId, level: 'write', workTarget: { connectionId, userId: ctx.userId } });
    if ('response' in driver) throw new Error('Data source unavailable.');
    const config = driver.config;
    const { snapshot, databases } = await verifiedWriteDatabases(driver, connectionId, getAnalysisDatabases(scope, connectionId));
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
    const [policy, access] = await Promise.all([db.chat.writes.policy(organizationId, 'work'), resolveOrganizationAccess(organizationId, userId)]);
    const permissions = access?.permissions;
    const eligible = access?.isMember && permissions?.work?.write;
    const canWriteSql = eligible && permissions.sql?.write && permissions.sql.read && permissions.connection.read && permissions.data.read;
    const targets: Awaited<ReturnType<typeof inspectConnection>> = [];
    const plugins: (Awaited<ReturnType<typeof pluginWriteTargets>>[number] & { key: string })[] = [];
    if (policy.writable && canWriteSql && scope.connectionMode !== 'none') {
        if (scope.connectionIds.some(isPluginConnection)) {
            for (const target of await pluginWriteTargets(db, access, scope.connectionIds)) {
                const key = createHash('sha256')
                    .update(JSON.stringify(['plugin', scope.projectId, scope.projectRevision, target.revision]))
                    .digest('hex');
                plugins.push({ ...target, key });
            }
        }
        const available = scope.connectionIds.some(id => !isPluginConnection(id)) ? await db.connections.list(organizationId) : [];
        const candidates = available.filter(
            ({ connection: c }) =>
                !isPluginConnection(c.id) &&
                scope.connectionIds.includes(c.id) &&
                allowsSource(access, c.id) &&
                allowsSource(access, c.id, 'write') &&
                workWriteCapabilities[c.type]?.length,
        );
        for (let start = 0; start < candidates.length; start += 4) {
            const sources = await Promise.all(candidates.slice(start, start + 4).map(({ connection }) => inspectConnection(ctx, scope, connection.id).catch(() => [])));
            targets.push(...sources.flat());
        }
    }
    const restricted: WorkWriteState['restricted'] = !policy.writable ? 'workspace' : !eligible ? 'member' : !targets.length && !plugins.length ? 'scope' : undefined;
    return { policy, targets, plugins, keys: [...targets, ...plugins].map(t => t.key).sort(), restricted };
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

type WriteAccessOptions = {
    preview?: AnalysisScope;
    choice?: WorkWriteChoice;
    requestId?: string;
    expectedRevision?: string;
    retryWriteRequestId?: string;
};

export async function writeAccess(ctx: WriteContext, options: WriteAccessOptions = {}) {
    const owner = ownerOf(ctx);
    const repo = ctx.db.chat.writes;
    const previous = owner.sessionId ? await repo.session(owner) : undefined;
    const { chat, scope } = await scopeFor(ctx, options.preview).catch(async error => {
        // A revoked or moved source can make validating the old selection fail.
        // Invalidate grants even if the source is restored later.
        if (previous && previous.mode !== 'read')
            await repo.save({ ...previous, revision: newEntityId(), mode: 'read', targets: [], approvalOnlyRequestId: null }, previous.revision);
        throw error;
    });
    if (options.expectedRevision && previous?.revision !== options.expectedRevision) throw new Error('Stale write session.');
    const { policy, targets, plugins, keys, restricted } = await inspect(ctx, scope);
    // The mode controls confirmation. Only verified targets can receive SQL, and
    // a change to their identity or scope invalidates in-flight grants below.
    const canChoose = !restricted || restricted === 'scope';
    const initial = !previous && (!chat || !chat.lastMessageAt);
    const choice = options.choice;
    const selected = choice?.mode ?? previous?.mode ?? (initial ? 'ask' : 'read');
    const currentPolicy = (choice?.policyRevision ?? previous?.policyRevision ?? policy.revision) === policy.revision;
    const mode = effectiveWriteMode({
        mode: selected,
        writable: canChoose && currentPolicy,
        allowFull: policy.allowFull,
    });
    const expanded = (!choice && previous?.expanded) || (selected === 'full' && mode === 'ask');
    const changed = previous?.mode !== mode || previous?.policyRevision !== policy.revision || JSON.stringify(previous.targets) !== JSON.stringify(keys);
    if (options.retryWriteRequestId && (!chat || !previous || changed || mode === 'read' || choice || options.preview || !options.requestId || !options.expectedRevision))
        throw new Error('Write permissions changed.');
    // The composer can preview a draft scope, but it cannot grant access to a
    // target outside the scope persisted by the server for the current turn.
    let revision = previous?.revision;
    let approvalOnlyRequestId = previous?.approvalOnlyRequestId ?? null;
    if (chat && !options.preview && (choice || options.requestId || (previous && changed))) {
        revision = changed || choice ? newEntityId() : previous!.revision;
        const saved = await repo.save(
            {
                ...owner,
                mode,
                revision,
                policyRevision: policy.revision,
                targets: keys,
                scope,
                expanded,
                requestId: options.requestId ?? previous?.requestId ?? null,
                approvalOnlyRequestId: options.retryWriteRequestId ? options.requestId : null,
            },
            previous?.revision,
            options.retryWriteRequestId,
        );
        revision = saved.revision;
        approvalOnlyRequestId = saved.approvalOnlyRequestId;
    }
    if (options.expectedRevision && ((!choice && options.expectedRevision !== revision) || (await repo.session(owner))?.revision !== revision))
        throw new Error('Write permissions changed.');
    const state: WorkWriteState = {
        mode,
        writable: canChoose,
        allowFull: canChoose && policy.allowFull,
        restricted: restricted ?? (expanded ? 'expanded' : undefined),
        batches: [],
        saved: Boolean(chat),
        approvalOnlyRequestId,
        revision,
        targets: keys,
        policyRevision: policy.revision,
    };
    return { state, targets, plugins, requestId: options.requestId ?? previous?.requestId, changed };
}

export function requiresPluginApproval(b: { steps: { kind: string }[]; connectionId: string; database: string }, plugins: Awaited<ReturnType<typeof inspect>>['plugins']) {
    return b.steps.length === 1 && b.steps[0].kind === 'plugin' && plugins.some(p => p.requiresApproval && p.connectionId === b.connectionId && p.database === b.database);
}

export async function writeStatus(ctx: WriteContext, preview?: AnalysisScope, resolveAccess: typeof writeAccess = writeAccess) {
    const owner = ownerOf(ctx);
    const chat = owner.sessionId ? await ctx.db.chat.readSession(owner) : null;
    const { state, targets, plugins, requestId } = await resolveAccess(ctx, chat ? {} : { preview });
    if (chat) state.actions = await workActionStatus(ctx, plugins);
    if (state.revision) {
        const batches = await ctx.db.chat.writes.list(owner, state.revision);
        // A draft selection is not a grant. Hide approvals outside the current
        // picker until that selection has been saved by a new Work turn.
        const authorized = [...targets, ...plugins];
        const visible = authorized.filter(target => {
            if (!preview) return true;
            if (preview.connectionMode === 'none') return false;
            const automatic = preview.connectionMode === 'auto' || (!preview.connectionMode && !preview.connectionIds.length);
            return (automatic || preview.connectionIds.includes(target.connectionId)) && (getAnalysisDatabases(preview, target.connectionId)?.includes(target.database) ?? true);
        });
        const canSee = (b: (typeof batches)[number], sources = visible) => sources.some(t => t.connectionId === b.connectionId && t.database === b.database);
        const failed = batches.filter(b => b.status === 'failed' && canSee(b)).map(b => b.requestId);
        if (state.mode !== 'read' && failed.length) state.editableRequestIds = await ctx.db.chat.writes.editableRequestIds(owner, state.revision, [...new Set(failed)]);
        state.batches = batches
            .filter(
                b =>
                    b.status !== 'pending' ||
                    ((workTurnMode(state, b.requestId) === 'ask' || (state.mode === 'full' && requiresPluginApproval(b, plugins))) &&
                        (!b.approvalOnly || (requestId === b.requestId && state.approvalOnlyRequestId === requestId)) &&
                        (!b.steps.some(step => step.kind === 'plugin') || requestId === b.requestId) &&
                        canSee(b)),
            )
            .map(batch => {
                const { connectionId: _id, updatedAt, approvalOnly: _approvalOnly, rejectedSummary, ...b } = batch;
                if (!canSee(batch, authorized)) return { ...b, connection: '', database: '', steps: [] };
                return {
                    ...b,
                    ...(rejectedSummary && canSee(batch) && { rejectedSummary }),
                    steps:
                        b.status === 'rejected'
                            ? []
                            : b.steps.map(({ check: _check, append: _append, notSubmitted: _notSubmitted, ...step }) => ({
                                  ...step,
                                  params: b.status === 'pending' ? step.params : [],
                                  ...(step.verification?.status === 'checking' &&
                                      Date.now() - updatedAt.getTime() > 60000 && { verification: { status: 'inconclusive' as const } }),
                              })),
                };
            });
    }
    const requestIds = new Set([...state.batches, ...(state.actions ?? [])].map(item => item.requestId));
    if (requestIds.size) {
        const receipts = await ctx.db.chat.actions.receipts(
            owner,
            [...requestIds].map(requestId => ({ sessionId: owner.sessionId, requestId })),
        );
        state.approvalReceipts = receipts.map(({ requestId, status, partialWrite }) => ({ requestId, status, ...(partialWrite && { partialWrite }) }));
    }
    return state;
}

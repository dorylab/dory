import { createHash } from 'node:crypto';
import { ActionError, type ActionContext, type ActionId } from '@dory/actions';
import { newEntityId } from '@dory/shared/id';
import type { StudioActionResult, WorkActionApproval, WorkActionResult } from '@dory/shared/types/work-write';
import { decrypt, encrypt } from '@dory/shared/utils/crypto';
import { z } from 'zod';
import type { WebActionServices } from '@/lib/actions/server/types';
import type { WriteContext } from './work-write-access';
import { workTurnMode } from './work-write-mode';

// Do not put credentials into a human review card, even if storage is encrypted.
// For credential-bearing changes, direct the user to the existing settings form.
export function reviewable(value: unknown, depth = 0): boolean {
    if (depth > 20) return false;
    if (typeof value === 'string')
        return !/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|:\/\/[^/\s]+:[^/\s]+@|\bbearer\s+\S+|(?:password|secret|private[_-]?key|token|api[_-]?key)["']?\s*[:=]/i.test(value);
    if (!value || typeof value !== 'object') return true;
    return Object.entries(value).every(([key, child]) => {
        if (child == null || child === '') return true;
        return (
            !/password|passwd|passphrase|secret|token|apikey|privatekey|authorization|cookie|credential|accesskey|headers|^pwd$/i.test(key.replace(/[_-]/g, '')) &&
            reviewable(child, depth + 1)
        );
    });
}

const payloadSchema = z.object({ id: z.string(), actionId: z.string(), writeRevision: z.string().min(1), input: z.record(z.string(), z.unknown()) });
async function readInput(row: { id: string; actionId: string; encryptedInput: string | null }) {
    if (!row.encryptedInput) throw new Error('Approval payload missing.');
    const payload = payloadSchema.parse(JSON.parse(await decrypt(row.encryptedInput)));
    if (payload.id !== row.id || payload.actionId !== row.actionId) throw new Error('Invalid approval payload.');
    return payload;
}

export async function queueWorkAction(ctx: ActionContext<WebActionServices>, actionId: ActionId, input: unknown) {
    const { db, agentTurn: turn } = ctx.services;
    const { organizationId, userId } = ctx;
    if (!turn || !ctx.access.isMember || !ctx.access.permissions.work?.write || ctx.actor.metadata?.principalType === 'service')
        throw new Error('An active Work chat is required.');
    const { workId, requestId } = turn;
    const work = await db.works.assertChatTurn({ organizationId, userId, workId, requestId });
    const sessionId = work.metadata?.chatId;
    if (work.metadata?.source !== 'internal_chat' || typeof sessionId !== 'string') throw new Error('An internal chat is required.');
    const owner = { organizationId, userId, sessionId };
    const chat = await db.chat.readSession(owner);
    if (!chat || chat.type !== 'global' || chat.tabId || chat.archivedAt || chat.userId !== userId) throw new Error('Work unavailable.');
    if (!input || typeof input !== 'object' || Array.isArray(input) || !reviewable(input)) throw new Error('Use the Dory settings form for credentials and sensitive inputs.');
    const id = newEntityId();
    const grant = ctx.services.workGrant;
    const session = await db.chat.writes.session(owner);
    if (!grant || !session || workTurnMode(session, requestId) !== grant.mode || session.revision !== grant.revision || session.requestId !== requestId)
        throw new Error('Work write permission unavailable or changed.');
    const automatic = grant.mode === 'full';
    const payload = JSON.stringify({ id, actionId, input, writeRevision: grant.revision });
    if (payload.length > 256000) throw new Error('The action is too large to review.');
    const fingerprint = inputFingerprint(input);
    const encryptedInput = await encrypt(payload);
    ctx.signal?.throwIfAborted();
    // Reserve automatic work as running so polling can never expose a second, manual approval.
    const row = { ...owner, id, workId, requestId, actionId, encryptedInput, fingerprint };
    const proposal = await db.chat.actions.propose({ ...row, status: automatic ? 'running' : 'pending' }, grant.revision);
    if (!proposal) {
        const prior = (await db.chat.actions.list(owner)).find(row => row.requestId === requestId && row.actionId === actionId && row.fingerprint === fingerprint);
        return {
            status: 'duplicate',
            actionId,
            id: prior?.id,
            originalStatus: prior?.status ?? 'unknown',
            instruction: 'Already submitted in this turn. Do not repeat. Check the Work result.',
        };
    }
    if (automatic) return runWorkAction({ ...owner, db, req: grant.req }, row, true);
    return { status: 'pending', id, actionId, instruction: 'Waiting for the user to approve the action in Work. Nothing has executed. End this turn.' };
}

type StudioSource = { connectionId: string; connection: string };

function inputFingerprint(input: unknown) {
    const canonical = JSON.stringify(input, (_key, value: unknown) =>
        value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value,
    );
    return createHash('sha256').update(canonical).digest('hex');
}

// Project just the display fields. Older requests used different version constraints.
const studioTarget = z.object({
    connectionId: z.string(),
    driver: z.string(),
    table: z.string().min(1),
    operation: z.enum(['insert', 'update', 'delete']),
});

function studioSummary(input: unknown, sources: StudioSource[]): StudioActionResult | undefined {
    const parsed = studioTarget.safeParse(input);
    if (!parsed.success) return;
    const { connectionId, table, operation } = parsed.data;
    const source = sources.find(item => item.connectionId === connectionId);
    if (source) return { kind: 'studio', connectionId, name: source.connection, table, operation };
}

// Older approvals erased the input on settlement without storing a summary.
// Only accept the matching tool call, never text from the conversation.
async function legacyStudioResults(ctx: WriteContext, rows: Awaited<ReturnType<WriteContext['db']['chat']['actions']['list']>>, sources: StudioSource[]) {
    const results = new Map<string, StudioActionResult>();
    const missing = new Map(rows.filter(r => r.actionId === 'query.studioChange' && r.status === 'success' && !r.result).map(r => [r.id, r.fingerprint]));
    if (!missing.size || !sources.length) return results;
    const tool = z.object({
        type: z.enum(['tool-dory_write', 'dynamic-tool']),
        toolName: z.literal('dory_write').optional(),
        input: z.object({ actionId: z.literal('query.studioChange'), input: z.record(z.string(), z.unknown()) }),
        output: z.object({ id: z.string(), status: z.literal('pending') }),
    });
    const messages = await ctx.db.chat.listMessages({ sessionId: ctx.sessionId, organizationId: ctx.organizationId, userId: ctx.userId });
    for (const message of messages) {
        if (message.role !== 'assistant' || !Array.isArray(message.parts)) continue;
        for (const part of message.parts) {
            const parsed = tool.safeParse(part);
            if (!parsed.success) continue;
            const {
                output: { id },
                input: { input },
            } = parsed.data;
            if (!missing.has(id) || missing.get(id) !== inputFingerprint(input)) continue;
            const summary = studioSummary(input, sources);
            // The legacy driver accepted success only when exactly one record changed.
            if (summary) results.set(id, { ...summary, affected: 1 });
        }
    }
    return results;
}

function visibleResult(row: { result: WorkActionResult | null; updatedAt: Date }) {
    const { result } = row;
    if (result?.kind === 'studio' && result.verification?.status === 'checking' && Date.now() - row.updatedAt.getTime() > 60000)
        return { ...result, verification: { status: 'inconclusive' as const } };
    return result;
}

export async function workActionStatus(ctx: WriteContext, sources: StudioSource[] = []): Promise<WorkActionApproval[]> {
    const rows = await ctx.db.chat.actions.list(ctx);
    const legacy = await legacyStudioResults(ctx, rows, sources);
    const session = rows.some(row => row.status === 'pending') ? await ctx.db.chat.writes.session(ctx) : undefined;
    return Promise.all(
        rows.map(async row => {
            const { id, requestId, actionId, status } = row;
            if (actionId === 'query.studioChange' && status === 'pending') return { id, requestId, actionId, status: 'expired' as const };
            if (status === 'pending') {
                const input = await readInput(row)
                    .then(payload =>
                        session && session.requestId === requestId && workTurnMode(session, requestId) === 'ask' && payload.writeRevision === session.revision
                            ? payload.input
                            : null,
                    )
                    .catch(() => null);
                if (!input) return { id, requestId, actionId, status: 'expired' as const, reason: 'invalid' as const };
                return { id, requestId, actionId, status, input };
            }
            return { id, requestId, actionId, status, result: visibleResult(row) ?? legacy.get(id), reason: row.reason ?? undefined };
        }),
    );
}

export async function decideWorkAction(ctx: WriteContext, id: string, approve: boolean) {
    const owner = { organizationId: ctx.organizationId, userId: ctx.userId, sessionId: ctx.sessionId };
    const repo = ctx.db.chat.actions;
    ctx.req.signal.throwIfAborted();
    const row = await repo.claim(owner, id, approve);
    if (!row) throw new Error('This approval has expired or has already been processed.');
    if (!approve) return;
    return runWorkAction(ctx, row, false);
}

async function runWorkAction(ctx: WriteContext, row: { id: string; actionId: string; workId: string; requestId: string; encryptedInput: string | null }, automatic: boolean) {
    const { id, actionId } = row;
    const settle = async (status: 'success' | 'unknown' | 'failed', result?: WorkActionResult, reason?: WorkActionApproval['reason']) => {
        await ctx.db.chat.actions.settle(ctx, id, status, result, reason);
        return { id, actionId, status, result, reason, ...(status === 'success' ? {} : { instruction: 'Do not retry. Check the Work result.' }) };
    };
    let result: WorkActionResult | undefined;
    let submitted = false;
    try {
        const { webActionRegistry } = await import('@/lib/actions/server/registry');
        const action = webActionRegistry.list().find(a => a.id === row.actionId);
        if (!action) throw new Error('Action unavailable.');
        const { input, writeRevision } = await readInput(row);
        ctx.req.signal.throwIfAborted();
        submitted = true;
        const { executeApprovedWorkAction } = await import('./agent-actions');
        const data = await executeApprovedWorkAction({
            db: ctx.db,
            req: ctx.req,
            writeRevision,
            automatic,
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            chatId: ctx.sessionId,
            workId: row.workId,
            requestId: row.requestId,
            actionId: action.id,
            input,
        });
        // Keep arbitrary action results (which can contain credentials) out of the chat.
        if (action.id === 'connection.createLocalSample') {
            const { connectionCreateLocalSampleAction } = await import('@/lib/actions/server/domains/connection/create-local-sample');
            result = connectionCreateLocalSampleAction.outputSchema.parse(data);
            if (result.name !== input.name) result.renamed = true;
        } else if (action.id === 'connection.duplicate' && input.copyDatabase === true) {
            const { connection } = z.object({ connection: z.object({ id: z.string(), name: z.string(), database: z.string() }) }).parse(data);
            result = { kind: 'duckdbCopy', connectionId: connection.id, name: connection.name, database: connection.database, table: null };
        }
    } catch (error) {
        // Lost responses can indicate a commit. Never retry an already claimed action.
        const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
        if (row.actionId === 'connection.createLocalSample' && error instanceof ActionError) {
            const details = error.details;
            if (details && typeof details === 'object' && 'reason' in details && (details.reason === 'duplicateName' || details.reason === 'sqliteCreation')) {
                return settle('failed', undefined, details.reason);
            }
        }
        if (status === 403 || status === 401) return settle('failed', undefined, 'access');
        if (!submitted || status === 400 || status === 409) return settle('failed', undefined, 'invalid');
        return settle('unknown', undefined, 'unknown');
    }
    return settle('success', result);
}

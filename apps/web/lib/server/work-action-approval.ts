import { createHash } from 'node:crypto';
import type { UIMessage } from 'ai';
import { ActionError, type ActionContext, type ActionId } from '@dory/actions';
import { studioDriver, studioSource, type StudioSource } from '@dory/drivers/studio';
import { newEntityId } from '@dory/shared/id';
import type { StudioActionResult, WorkActionApproval, WorkActionResult } from '@dory/shared/types/work-write';
import { decrypt, encrypt } from '@dory/shared/utils/crypto';
import { z } from 'zod';
import type { WebActionServices } from '@/lib/actions/server/types';
import { workStudios } from './apps/work-studio';
import type { WriteContext } from './work-write-access';

// Do not put credentials into a human review card, even if storage is encrypted.
// For credential-bearing changes, direct the user to the existing settings form.
function reviewable(value: unknown, depth = 0): boolean {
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

function inputFingerprint(input: unknown) {
    const canonical = JSON.stringify(input, (_key, value: unknown) =>
        value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value,
    );
    return createHash('sha256').update(canonical).digest('hex');
}

// Project just the display fields. Older requests used different version constraints.
const studioTarget = z.object({
    connectionId: studioSource.shape.id,
    driver: studioDriver,
    table: z.string().min(1),
    operation: z.enum(['insert', 'update', 'delete']),
});

function studioSummary(input: unknown, sources: StudioSource[]): StudioActionResult | undefined {
    const parsed = studioTarget.safeParse(input);
    if (!parsed.success) return;
    const { connectionId, driver, table, operation } = parsed.data;
    const source = sources.find(item => item.id === connectionId && item.type === driver);
    if (source) return { kind: 'studio', connectionId, name: source.name, table, operation };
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
    if (!grant || !session || session.mode !== grant.mode || session.revision !== grant.revision || session.requestId !== requestId)
        throw new Error('Work write permission unavailable or changed.');
    if (actionId === 'query.studioChange' && grant.mode !== 'ask') throw new Error('Studio changes require manual approval.');
    const automatic = grant.mode === 'full';
    const payload = JSON.stringify({ id, actionId, input, writeRevision: grant.revision });
    if (payload.length > 256000) throw new Error('The action is too large to review.');
    const fingerprint = inputFingerprint(input);
    let result: StudioActionResult | undefined;
    if (actionId === 'query.studioChange') {
        result = studioSummary(input, await workStudios(db, owner));
        if (!result) throw new Error('Studio source unavailable.');
    }
    const encryptedInput = await encrypt(payload);
    ctx.signal?.throwIfAborted();
    // Reserve automatic work as running so polling can never expose a second, manual approval.
    const row = { ...owner, id, workId, requestId, actionId, encryptedInput, fingerprint, result };
    const proposal = await db.chat.actions.propose({ ...row, status: automatic ? 'running' : 'pending' });
    if (!proposal) return { status: 'duplicate', actionId, instruction: 'Already submitted in this turn. Do not repeat. Check the Work result.' };
    if (automatic) return runWorkAction({ ...owner, db, req: grant.req }, row, true);
    return { status: 'pending', id, actionId, instruction: 'Waiting for the user to approve the action in Work. Nothing has executed. End this turn.' };
}

function visibleResult(row: { result: WorkActionResult | null; updatedAt: Date }) {
    const { result } = row;
    if (result?.kind === 'studio' && result.verification?.status === 'checking' && Date.now() - row.updatedAt.getTime() > 60000)
        return { ...result, verification: { status: 'inconclusive' as const } };
    return result;
}

// Reconcile only the approvals referenced by this turn's permitted history.
// The earlier tool response was pending. Never replay the action to refresh it.
export async function withStudioOutcomes(ctx: WriteContext, messages: UIMessage[], connectionIds: string[]) {
    const proposals = messages.map(message =>
        message.role !== 'assistant'
            ? []
            : message.parts.flatMap(part => {
                  if (part.type !== 'tool-dory_write' && !(part.type === 'dynamic-tool' && part.toolName === 'dory_write')) return [];
                  if (!('output' in part)) return [];
                  const proposal = z.object({ id: z.string().max(160), status: z.literal('pending'), actionId: z.literal('query.studioChange') }).safeParse(part.output);
                  return proposal.success ? [proposal.data.id] : [];
              }),
    );
    const ids = [...new Set(proposals.flat())].slice(-100);
    if (!ids.length) return messages;
    const rows = await ctx.db.chat.actions.studioOutcomes(ctx, ids);
    const saved = new Map(rows.map(row => [row.id, visibleResult(row)]));
    return messages.map((message, index) => {
        const results = proposals[index].flatMap(id => {
            const item = saved.get(id);
            if (item?.kind !== 'studio' || !connectionIds.includes(item.connectionId)) return [];
            return [{ id, operation: item.operation, affected: item.affected, verification: item.verification?.status }];
        });
        if (!results.length) return message;
        return {
            ...message,
            parts: [...message.parts, { type: 'text' as const, text: 'Subsequent approval results. These writes completed. Do not repeat them. ' + JSON.stringify(results) }],
        };
    });
}

export async function workActionStatus(ctx: WriteContext, sources: StudioSource[] = []): Promise<WorkActionApproval[]> {
    const rows = await ctx.db.chat.actions.list(ctx);
    const legacy = await legacyStudioResults(ctx, rows, sources);
    const session = rows.some(row => row.status === 'pending') ? await ctx.db.chat.writes.session(ctx) : undefined;
    return Promise.all(
        rows.map(async row => {
            const { id, requestId, actionId, status } = row;
            if (status === 'pending') {
                const input = await readInput(row)
                    .then(payload => (session?.mode === 'ask' && payload.writeRevision === session.revision ? payload.input : null))
                    .catch(() => null);
                if (!input) return { id, requestId, actionId, status: 'expired' as const, reason: 'invalid' as const };
                return { id, requestId, actionId, status, input };
            }
            const result = visibleResult(row) ?? legacy.get(id);
            return { id, requestId, actionId, status, result, reason: row.reason ?? undefined };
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

async function runWorkAction(
    ctx: WriteContext,
    row: { id: string; actionId: string; workId: string; requestId: string; encryptedInput: string | null; result?: WorkActionResult | null },
    automatic: boolean,
) {
    const { id, actionId } = row;
    const settle = async (status: 'success' | 'unknown' | 'failed', result?: WorkActionResult, reason?: WorkActionApproval['reason']) => {
        await ctx.db.chat.actions.settle(ctx, id, status, result, reason);
        return { id, actionId, status, result, reason, ...(status === 'success' ? {} : { instruction: 'Do not retry. Check the Work result.' }) };
    };
    let result: WorkActionResult | undefined;
    let check: (() => Promise<NonNullable<StudioActionResult['verification']>>) | undefined;
    let submitted = false;
    try {
        const { webActionRegistry } = await import('@/lib/actions/server/registry');
        const action = webActionRegistry.list().find(a => a.id === row.actionId);
        if (!action) throw new Error('Action unavailable.');
        const { input, writeRevision } = await readInput(row);
        if (action.id === 'query.studioChange') {
            result = row.result?.kind === 'studio' ? row.result : studioSummary(input, await workStudios(ctx.db, ctx));
            if (!result) throw new Error('Missing Studio summary.');
        }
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
        } else if (result?.kind === 'studio') {
            const { affected } = z.object({ affected: z.int().nonnegative() }).parse(data);
            result = { ...result, affected, verification: { status: 'checking' } };
            check = async () => {
                const { verifyStudioWrite } = await import('./work-studio-verification');
                return verifyStudioWrite(ctx, row.requestId, writeRevision, input, affected);
            };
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
    // Settle first. Neither model nor verification errors can change the write outcome.
    const saved = await settle('success', result);
    if (!check || result?.kind !== 'studio') return saved;
    const verification = await check().catch(() => ({ status: 'inconclusive' as const }));
    const final = { ...result, verification };
    await ctx.db.chat.actions.finishStudioVerification(ctx, id, final);
    return { ...saved, result: final };
}

import { createHash } from 'node:crypto';
import { ActionError, type ActionContext } from '@dory/actions';
import { isPluginConnection } from '@getdory/app-protocol';
import { decrypt, encrypt } from '@dory/shared/utils/crypto';
import type { ProposalReview, ProposalResponse, ProposalPreview, KnowledgeProposal } from '@dory/shared/types/knowledge-proposal';
import { z } from 'zod';
import { draftSchema, safeBusinessText, shareableSql } from '@/lib/server/knowledge-proposal';
import { proposalAccess, taskContext } from '@/lib/server/knowledge-writeback-access';
import { wakeProposals } from '@/lib/server/knowledge-proposal-worker';
import { defineWebAction } from '../../define-web-action';
import { allowedSources } from '../../source-access';
import { readKnowledge, readData, writeWork, writeKnowledge } from '../../policies';
import type { WebActionServices } from '../../types';

type Context = ActionContext<WebActionServices>;
const id = z.string().trim().min(1).max(512);
const request = z.object({ chatId: id, messageId: id, handoffId: id });
const review = z.object({
    id,
    knowledgeModelId: id,
    sourceId: id.optional(),
    fileName: z
        .string()
        .trim()
        .min(1)
        .max(240)
        .regex(/^[^/\\\0]+\.(?:md|markdown)$/i)
        .refine(safeBusinessText),
    contentText: z.string().trim().min(1).max(60000).refine(safeBusinessText),
    includeSql: z.boolean(),
});
const receipt = z.object({ knowledgeModelId: id, sourceId: id, revision: z.int().positive() });
const response = z.object({
    status: z.enum(['waiting', 'queued', 'running', 'skipped', 'failed', 'ready']),
    error: z.string().nullish(),
    canWrite: z.boolean(),
    proposals: z.array(
        z.object({
            id,
            status: z.enum(['pending', 'saved', 'dismissed']),
            payload: draftSchema,
            targets: z.array(z.object({ id, name: z.string() })),
            receipt: receipt.optional(),
            canIncludeSql: z.boolean(),
            connectionId: id,
            connectionName: z.string(),
            canCreate: z.boolean(),
        }),
    ),
});
const preview = z.object({
    token: z.string(),
    expectedRevision: z.int().positive().nullable(),
    sql: z.string().nullable(),
    previousText: z.string().nullable(),
    duplicateId: id.nullable(),
    candidates: z.array(
        z.object({
            id,
            fileName: z.string(),
            revision: z.int().positive().nullable(),
            editable: z.boolean(),
            relation: z.enum(['duplicate', 'complement', 'conflict', 'alternative', 'related']),
            excerpt: z.string(),
        }),
    ),
});
const read = {
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    actors: ['user'],
    permissions: [...readData, ...readKnowledge, ...writeWork],
    scopes: ['knowledge:read'],
} satisfies Partial<Parameters<typeof defineWebAction>[0]>;
const command = { ...read, kind: 'command' as const, risk: 'write' as const, requiresConfirmation: false };
const owner = (ctx: Context) => ({ organizationId: ctx.organizationId, userId: ctx.userId });
function unavailable(): never {
    throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Knowledge proposal unavailable.', { status: 403 });
}
function changed(): never {
    throw new ActionError('ACTION_INPUT_INVALID', 'Review the latest version of the knowledge document.', { status: 409 });
}
async function load(ctx: Context, input: z.infer<typeof request>) {
    const db = ctx.services.db;
    const user = owner(ctx);
    const store = db.knowledge.writeback;
    const [task, handoff] = await Promise.all([
        store.getTask({ ...user, chatId: input.chatId, messageId: input.messageId }),
        store.getHandoff({ ...user, id: input.handoffId, chatId: input.chatId }),
    ]);
    if (!task || !handoff || task.id !== input.handoffId || handoff.messageId !== input.messageId) unavailable();
    const targets = await proposalAccess(db, user, { ...ctx.access, ...user }, handoff, task.context, allowedSources(ctx));
    return { task, handoff, targets };
}
async function loadProposal(ctx: Context, id: string) {
    const entry = await ctx.services.db.knowledge.writeback.getProposal({ ...owner(ctx), id });
    if (!entry?.handoff.messageId || entry.status === 'dismissed') unavailable();
    const data = await load(ctx, { chatId: entry.handoff.chatId, messageId: entry.handoff.messageId, handoffId: entry.handoffId });
    const item = data.handoff.evidence.items[entry.payload.itemIndex];
    if (!item) unavailable();
    return { ...data, entry, item };
}
function canIncludeSql(result: { connectionId: string; sql: string }) {
    // Plugin results also require frozen table versions. Never save a live pointer as a snapshot.
    return !isPluginConnection(result.connectionId) && shareableSql(result.sql);
}
async function getProposal(ctx: Context, input: z.infer<typeof request>): Promise<ProposalResponse> {
    const { task, targets, handoff } = await load(ctx, input);
    const canWrite = !!ctx.access.permissions.knowledge?.write;
    const canCreate = canWrite && !handoff.projectId && taskContext.parse(task.context).scope.knowledgeMode === 'auto' && !allowedSources(ctx);
    const connections = await ctx.services.db.connections.list(ctx.organizationId);
    const proposals: KnowledgeProposal[] = [];
    for (const proposal of task.proposals) {
        if (proposal.status === 'dismissed') continue;
        const item = handoff.evidence.items[proposal.payload.itemIndex];
        if (!item) continue;
        const connectionId = item.result.connectionId;
        const models = targets.get(connectionId) ?? [];
        const link =
            proposal.knowledgeModelId && proposal.sourceId && proposal.sourceVersion && models.some(m => m.id === proposal.knowledgeModelId)
                ? { knowledgeModelId: proposal.knowledgeModelId, sourceId: proposal.sourceId, revision: proposal.sourceVersion }
                : undefined;
        if (proposal.status === 'saved' && !link) continue;
        proposals.push({
            id: proposal.id,
            status: proposal.status,
            payload: draftSchema.parse(proposal.payload),
            receipt: link,
            targets: canWrite ? models.map(m => ({ id: m.id, name: m.name })) : [],
            canIncludeSql: canIncludeSql(item.result),
            connectionId,
            connectionName: connections.find(c => c.connection.id === connectionId)?.connection.name ?? connectionId,
            canCreate,
        });
    }
    return { status: task.status, error: task.error, canWrite, proposals };
}

async function destination(ctx: Context, input: ProposalReview) {
    const { entry, targets, item } = await loadProposal(ctx, input.id);
    const { result } = item;
    const model = targets.get(result.connectionId)?.find(m => m.id === input.knowledgeModelId);
    const source = model?.dataSources.find(s => s.connectionId === result.connectionId);
    if (!source || !ctx.access.permissions.knowledge?.write || (input.includeSql && !canIncludeSql(result))) unavailable();
    if (isPluginConnection(result.connectionId)) {
        const { resolveSnapshotSource } = await import('@/lib/server/apps/snapshot-source');
        if ((await resolveSnapshotSource(ctx, result.connectionId)).id !== result.connectionId) unavailable();
    }
    return { entry, result, dialect: source.engine };
}

function digest(ctx: Context, input: ProposalReview, revision: number | null, sql: string | null) {
    return createHash('sha256')
        .update(
            JSON.stringify([
                'proposal-v1',
                ctx.organizationId,
                ctx.userId,
                input.id,
                input.knowledgeModelId,
                input.sourceId,
                input.fileName,
                input.contentText,
                input.includeSql,
                revision,
                sql,
            ]),
        )
        .digest('hex');
}
const same = (a: string, b: string) => a.trim().replace(/\s+/g, ' ') === b.trim().replace(/\s+/g, ' ');
async function previewProposal(ctx: Context, input: ProposalReview): Promise<ProposalPreview> {
    const { entry, result } = await destination(ctx, input);
    if (entry.status !== 'pending') changed();
    const repo = ctx.services.db.knowledge;
    const scope = { organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId };
    const hits = await repo.searchKnowledgeSources({
        ...scope,
        connectionId: result.connectionId,
        query: [input.fileName, input.contentText, ...entry.payload.fields].join(' ').slice(0, 480),
        limit: 6,
    });
    const comparisons = entry.payload.comparisons?.filter(c => c.knowledgeModelId === input.knowledgeModelId) ?? [];
    const ids = new Set([...(input.sourceId ? [input.sourceId] : []), ...hits.map(h => h.id), ...comparisons.map(c => c.sourceId)]);
    const candidates: ProposalPreview['candidates'] = [];
    let expectedRevision: number | null = null,
        previousText: string | null = null,
        duplicateId: string | null = null;
    for (const sourceId of ids) {
        const doc = await repo.getKnowledgeSource({ ...scope, id: sourceId }).catch(() => null);
        if (!doc || doc.systemRole || (doc.connectionId && doc.connectionId !== result.connectionId)) continue;
        const editable =
            !!doc.currentRevision &&
            doc.connectionId === result.connectionId &&
            !doc.connectorId &&
            doc.format === 'markdown' &&
            doc.contentText.length <= 48000 &&
            safeBusinessText(doc.contentText);
        const match = comparisons.find(c => c.sourceId === sourceId && c.revision === doc.currentRevision && doc.contentText.includes(c.quote));
        const exact = same(doc.contentText, input.contentText);
        if (exact && sourceId !== input.sourceId) duplicateId = sourceId;
        const unchanged = input.contentText.includes(entry.payload.definition);
        candidates.push({
            id: doc.id,
            fileName: doc.fileName,
            revision: doc.currentRevision,
            editable,
            relation: exact ? 'duplicate' : unchanged && match ? match.relation : 'related',
            excerpt: match?.quote ?? hits.find(h => h.id === sourceId)?.excerpt.slice(0, 500) ?? doc.contentText.slice(0, 300),
        });
        if (input.sourceId === doc.id) {
            if (!editable || input.fileName !== doc.fileName) changed();
            expectedRevision = doc.currentRevision;
            previousText = doc.contentText;
        }
    }
    if (input.sourceId && !expectedRevision) changed();
    const sql = input.includeSql ? result.sql : null;
    return { sql, expectedRevision, previousText, candidates, duplicateId, token: duplicateId ? '' : await encrypt(digest(ctx, input, expectedRevision, sql)) };
}

export const knowledgeProposalActions = [
    defineWebAction({ ...read, id: 'knowledge.getProposal', inputSchema: request, outputSchema: response, handler: getProposal }),
    defineWebAction({
        ...command,
        id: 'knowledge.retryProposal',
        inputSchema: request,
        outputSchema: z.object({ queued: z.boolean() }),
        handler: async (ctx, input) => {
            await load(ctx, input);
            const queued = await ctx.services.db.knowledge.writeback.retry({ ...owner(ctx), chatId: input.chatId, messageId: input.messageId });
            if (queued) wakeProposals(ctx.services.db, input.handoffId, ctx.services.req);
            return { queued };
        },
    }),
    defineWebAction({
        ...command,
        id: 'knowledge.dismissProposal',
        inputSchema: z.object({ id }),
        outputSchema: z.object({ dismissed: z.boolean() }),
        handler: async (ctx, input) => {
            await loadProposal(ctx, input.id);
            return { dismissed: await ctx.services.db.knowledge.writeback.dismiss({ ...owner(ctx), id: input.id }) };
        },
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.previewProposal',
        permissions: [...read.permissions, ...writeKnowledge],
        inputSchema: review,
        outputSchema: preview,
        handler: previewProposal,
    }),
    defineWebAction({
        ...command,
        id: 'knowledge.confirmProposal',
        permissions: [...read.permissions, ...writeKnowledge],
        scopes: ['knowledge:write'],
        inputSchema: review.extend({ expectedRevision: z.int().positive().nullable(), token: z.string().min(1).max(2048), requestId: id }),
        outputSchema: receipt,
        handler: async (ctx, input) => {
            const { result, dialect } = await destination(ctx, input);
            const sql = input.includeSql ? result.sql : null;
            if ((await decrypt(input.token).catch(() => null)) !== digest(ctx, input, input.expectedRevision, sql)) changed();
            const version = await ctx.services.db.knowledge.writeback.confirm({
                ...owner(ctx),
                id: input.id,
                knowledgeModelId: input.knowledgeModelId,
                sourceId: input.sourceId,
                expectedRevision: input.expectedRevision,
                requestId: input.requestId,
                fileName: input.fileName,
                contentText: input.contentText,
                connectionId: result.connectionId,
                sqlExample: sql ? { connectionId: result.connectionId, database: result.database, sql, dialect } : null,
            });
            return { knowledgeModelId: version.knowledgeModelId, sourceId: version.sourceId, revision: version.revision };
        },
    }),
];

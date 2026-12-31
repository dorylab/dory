import { createHash } from 'node:crypto';
import { ActionError, type ActionContext } from '@dory/actions';
import type { Candidate } from '@dory/shared/types/knowledge-candidate';
import type { MergeSelection } from '@dory/shared/types/knowledge-candidate-merge';
import { decrypt, encrypt } from '@dory/shared/utils/crypto';
import { z } from 'zod';
import { memoryFeatures } from '@/lib/server/knowledge-memory/features';
import { documentChange, suggestDocumentMerge } from '@/lib/server/knowledge-memory/merge';
import { defineWebAction } from '../../define-web-action';
import { readConnection, readData, readKnowledge, writeKnowledge } from '../../policies';
import { allowedSources } from '../../source-access';
import type { WebActionServices } from '../../types';
import { requireCandidate } from './candidates';
import { objectId as id } from './object-target';

type Context = ActionContext<WebActionServices>;
const owner = (ctx: Context) => ({ organizationId: ctx.organizationId, userId: ctx.userId });
const revision = z.int().positive();
const candidateRef = z.strictObject({ id, revision });
const selection = candidateRef.extend({ knowledgeModelId: id, sourceId: id.nullable(), fileName: z.string().trim().max(240) });
const confirm = selection.extend({
    token: z.string().min(1).max(2048),
    requestId: id,
    expectedRevision: revision.nullable(),
    contentText: z
        .string()
        .max(120000)
        .refine(text => !!text.trim() && !text.includes('\0')),
});
const read = {
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    actors: ['user'],
    permissions: [...readConnection, ...readData, ...readKnowledge, ...writeKnowledge],
    scopes: ['knowledge:read'],
    audit: { allowInputFields: [] },
} satisfies Partial<Parameters<typeof defineWebAction>[0]>;

function unavailable(): never {
    throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Document unavailable.', { status: 403 });
}

function changed(): never {
    throw new ActionError('ACTION_INPUT_INVALID', 'Review the latest document and experience.', { status: 409 });
}

async function targets(ctx: Context, input: z.infer<typeof candidateRef>, modelId?: string, replay = false) {
    if (!memoryFeatures.merge) unavailable();
    const candidate = await requireCandidate(ctx, input.id);
    const { connectionId, sourceKeys } = candidate;
    if (candidate.kind === 'preference' || !connectionId || !candidate.target || !ctx.access.permissions.knowledge?.write) unavailable();
    if (sourceKeys.some(key => (key.startsWith('sql:') ? !ctx.access.permissions.sql?.read : !ctx.access.permissions.work?.read))) unavailable();
    const retry = replay && candidate.status === 'documented' && candidate.revision === input.revision + 1;
    if (!retry && (candidate.status !== 'pending' || candidate.revision !== input.revision)) changed();
    // Revalidate the original source separately from the explicitly selected publication target.
    const knowledge = ctx.services.db.knowledge;
    const allowed = allowedSources(ctx);
    const models = await knowledge.listModels({ organizationId: ctx.organizationId, connectionId, knowledgeModelId: modelId, forAnalysis: true });
    const eligible = models.filter(m => m.dataSources.some(s => s.connectionId === connectionId) && m.dataSources.every(s => !allowed || allowed.includes(s.connectionId)));
    const options = await knowledge.writeback.candidateTargets(owner(ctx), candidate, eligible);
    return { candidate, options, allowed };
}

async function currentDocument(ctx: Context, candidate: Candidate, selection: MergeSelection) {
    const { knowledgeModelId, sourceId, fileName } = selection;
    const repo = ctx.services.db.knowledge;
    if (candidate.kind === 'object') {
        if (!candidate.target || fileName) changed();
        const value = await repo.objects.read({ ...owner(ctx), target: candidate.target, knowledgeModelId, includeTeam: true });
        if ((value.document?.sourceId ?? null) !== sourceId) changed();
        return { previousText: value.document?.contentText ?? '', expectedRevision: value.document?.revision ?? null };
    }
    if (!/^[^/\\\0]+\.(md|markdown)$/iu.test(fileName) || /^rules\.md$/iu.test(fileName)) changed();
    if (!sourceId) return { previousText: '', expectedRevision: null };
    const doc = await repo.getKnowledgeSource({ organizationId: ctx.organizationId, knowledgeModelId, id: sourceId });
    if (doc.connectorId || doc.systemRole || doc.format !== 'markdown' || (doc.connectionId && doc.connectionId !== candidate.connectionId)) unavailable();
    if (doc.fileName !== fileName || !doc.currentRevision) changed();
    return { previousText: doc.contentText, expectedRevision: doc.currentRevision };
}

// The user edits the merged Markdown after preview. Bind the destination and both
// immutable revisions, then validate and persist the final text in the same transaction.
function digest(ctx: Context, selection: MergeSelection, expectedRevision: number | null) {
    const { id, revision, knowledgeModelId, sourceId, fileName } = selection;
    return createHash('sha256')
        .update(JSON.stringify(['candidate-v1', ctx.organizationId, ctx.userId, id, revision, knowledgeModelId, sourceId, fileName, expectedRevision]))
        .digest('hex');
}

export const candidateMergeActions = [
    defineWebAction({
        ...read,
        id: 'knowledge.candidateTargets',
        inputSchema: candidateRef,
        outputSchema: z.array(z.object({ id, name: z.string(), sharedEntry: z.boolean(), documents: z.array(z.object({ id, fileName: z.string(), path: z.string() })) })),
        handler: async (ctx, input) => (await targets(ctx, input)).options,
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.previewCandidateMerge',
        inputSchema: selection,
        outputSchema: z.object({
            previousText: z.string(),
            expectedRevision: revision.nullable(),
            contentText: z.string(),
            sharedEntry: z.boolean(),
            manual: z.boolean(),
            conflict: z.boolean(),
            token: z.string(),
        }),
        handler: async (ctx, input) => {
            const { candidate, options } = await targets(ctx, input, input.knowledgeModelId);
            const target = options.find(item => item.id === input.knowledgeModelId);
            if (!target || (input.sourceId && !target.documents.some(doc => doc.id === input.sourceId && doc.fileName === input.fileName))) unavailable();
            const current = await currentDocument(ctx, candidate, input);
            const merged = await suggestDocumentMerge(current.previousText, candidate.text, async prompt => {
                const { runLLMJson } = await import('@/lib/copilot/action/server/llm-json');
                return runLLMJson({
                    schema: documentChange,
                    prompt,
                    maxOutputTokens: 2000,
                    maxRetries: 0,
                    context: { ...owner(ctx), req: ctx.services.req, feature: 'knowledge_candidate_merge', privateContext: true },
                });
            });
            ctx.signal?.throwIfAborted();
            const sharedEntry = target.sharedEntry;
            const token = await encrypt(JSON.stringify({ digest: digest(ctx, input, current.expectedRevision), sharedEntry }));
            return { ...current, ...merged, token, sharedEntry };
        },
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.confirmCandidateMerge',
        kind: 'command',
        risk: 'write',
        scopes: ['knowledge:write'],
        requiresConfirmation: false,
        inputSchema: confirm,
        outputSchema: z.object({ knowledgeModelId: id, sourceId: id, revision }),
        handler: async (ctx, input) => {
            const { token, ...value } = input;
            const { options, allowed } = await targets(ctx, value, value.knowledgeModelId, true);
            if (!options.some(item => item.id === value.knowledgeModelId)) unavailable();
            const proof = await decrypt(token)
                .then(raw => z.object({ digest: z.string(), sharedEntry: z.boolean() }).parse(JSON.parse(raw)))
                .catch(() => null);
            if (!proof || proof.digest !== digest(ctx, value, value.expectedRevision)) changed();
            return ctx.services.db.knowledge.writeback.confirmCandidateDocument({ ...owner(ctx), ...value, sharedEntry: proof.sharedEntry, allowedConnectionIds: allowed });
        },
    }),
] as const;

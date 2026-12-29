import { decrypt } from '@dory/shared/utils/crypto';
import { z } from 'zod';
import { safeBusinessText } from '@/lib/server/knowledge-proposal';
import { assertSchemaIdentity } from '@/lib/server/knowledge-metadata';
import { draftDigest, generateDocumentDraft } from '@/lib/server/knowledge-document-generation';
import { defineWebAction } from '../../define-web-action';
import { readData, readKnowledge, writeKnowledge } from '../../policies';

const id = z.string().min(1).max(512);
const scope = z.object({ knowledgeModelId: id, connectionId: id });
const ids = z.array(id).max(10);
export const evidence = z.object({
    database: z.string().max(1024),
    tables: z
        .array(
            z.object({
                name: z.string().min(1).max(1024),
                digest: z.string().regex(/^[a-f0-9]{64}$/),
                schema: z
                    .object({
                        access: z.string().length(64),
                        origin: z.enum(['declared', 'sampled', 'unknown']),
                        coverage: z.enum(['complete', 'partial']),
                        columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean().optional() })).min(1),
                    })
                    .optional(),
            }),
        )
        .min(1)
        .max(20),
    references: z.array(z.object({ kind: z.enum(['query', 'document']), id })).max(20),
});
const topic = z.object({
    name: z.string().trim().min(1).max(240),
    documents: z
        .array(
            z.object({
                fileName: z.string().trim().min(1).max(240),
                contentText: z.string().min(1).max(2_000_000),
                proof: z.string().min(1).max(512),
                evidence,
                definition: z.string().trim().max(4000).refine(safeBusinessText).optional(),
            }),
        )
        .min(1)
        .max(60),
});
export const documentGenerationInputSchema = scope.extend({
    database: z.string().max(1024).default(''),
    tables: z.array(z.string().min(1).max(1024)).min(1).max(20),
    prompt: z.string().max(4000),
    documentIds: ids,
    queryIds: ids,
    locale: z.enum(['zh', 'en', 'ja', 'es']),
});
const generate = defineWebAction({
    id: 'knowledge.generateDocumentDraft',
    domain: 'knowledge',
    kind: 'query',
    risk: 'low',
    actors: ['user'],
    permissions: [...readData, ...readKnowledge],
    scopes: ['knowledge:read', 'schema:read', 'analysis:run'],
    inputSchema: documentGenerationInputSchema,
    outputSchema: z.object({ topics: z.array(topic), failedTables: z.array(z.string()) }),
    handler: async (ctx, input) => {
        return generateDocumentDraft(
            { db: ctx.services.db, organizationId: ctx.organizationId, userId: ctx.userId, req: ctx.services.req, actionRunId: ctx.actionRunId, requestId: ctx.requestId },
            input,
        );
    },
});
const create = defineWebAction({
    id: 'knowledge.createDocumentBatch',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    actors: ['user'],
    permissions: [...readData, ...writeKnowledge],
    scopes: ['knowledge:write', 'schema:read'],
    inputSchema: scope.extend({
        batchId: z.string().uuid(),
        taskId: z.string().uuid().optional(),
        folderId: id.nullable(),
        elapsedMs: z.number().int().nonnegative().max(2147483647),
        topics: z.array(topic).min(1).max(20),
    }),
    outputSchema: z.object({ documents: z.array(z.object({ id, folderId: id })) }),
    handler: async (ctx, input) => {
        if (input.taskId) {
            const task = await ctx.services.db.knowledge.documentGeneration.get({ id: input.taskId, organizationId: ctx.organizationId, userId: ctx.userId });
            if (task.knowledgeModelId !== input.knowledgeModelId || task.input.connectionId !== input.connectionId || !task.draft)
                throw new Error('Invalid document generation task.');
            const proofs = new Set(task.draft.topics.flatMap(topic => topic.documents.map(doc => doc.proof)));
            if (input.topics.some(topic => topic.documents.some(doc => !proofs.has(doc.proof)))) throw new Error('Invalid document preview.');
        }
        for (const topic of input.topics) {
            for (const doc of topic.documents) {
                if ((await decrypt(doc.proof)) !== draftDigest(ctx, input.knowledgeModelId, input.connectionId, doc)) throw new Error('Invalid document preview.');
            }
        }
        const tables = input.topics.flatMap(t => t.documents.flatMap(doc => doc.evidence.tables));
        await assertSchemaIdentity(
            ctx.services.db,
            { knowledgeModelId: input.knowledgeModelId, connectionId: input.connectionId, organizationId: ctx.organizationId, userId: ctx.userId },
            tables,
            true,
            ctx.signal,
        );
        const topics = input.topics.map(topic => ({
            ...topic,
            documents: topic.documents.map(({ definition, contentText, ...doc }) => ({
                ...doc,
                contentText: definition ? contentText + '\n\n' + definition : contentText,
            })),
        }));
        return { documents: await ctx.services.db.knowledge.createDocumentBatch({ ...input, topics, organizationId: ctx.organizationId, createdBy: ctx.userId }) };
    },
});
export const documentGenerationActions = [generate, create];

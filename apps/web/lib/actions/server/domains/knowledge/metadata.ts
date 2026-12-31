import type { ActionContext } from '@dory/actions';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { z } from 'zod';

import { knowledgePlugins } from '@/lib/server/apps/work-agent';
import { allowsKnowledgeModel, resolveKnowledgeAccess } from '@/lib/server/knowledge-access';
import { denyKnowledgeSource, openKnowledgeCatalog, schemaAccess } from '@/lib/server/knowledge-metadata';
import { safeBusinessText } from '@/lib/server/knowledge-proposal';
import { inspectKnowledgeSchema, knowledgeInspection, schemaPreview } from '@/lib/server/knowledge-schema-checks';
import { refreshMaintenance } from '@/lib/server/maintenance';
import { analysisScopeSchema } from '@/lib/work-documents/schema';

import { defineWebAction } from '../../define-web-action';
import { readArtifact, readConnection, readData, readKnowledge, writeKnowledge } from '../../policies';
import { allowedSources } from '../../source-access';
import type { WebActionServices } from '../../types';
import { dictionaryObjects, missingObjectKeys, objectTargetSchema } from './object-target';

const id = z.string().min(1).max(512);
const binding = z.object({ knowledgeModelId: id, connectionId: id });
type Ctx = ActionContext<WebActionServices>;
const owner = (ctx: Ctx) => ({ organizationId: ctx.organizationId, userId: ctx.userId });
const access = (ctx: Ctx) => ({ ...ctx.access, ...owner(ctx) });
const read = {
    domain: 'knowledge' as const,
    actors: ['user'] as ['user'],
    kind: 'query' as const,
    risk: 'read' as const,
    permissions: [...readConnection, ...readData, ...readKnowledge],
    scopes: ['knowledge:read', 'schema:read'],
};
const write = {
    ...read,
    kind: 'command' as const,
    risk: 'write' as const,
    requiresConfirmation: false,
    permissions: [...read.permissions, ...writeKnowledge],
    scopes: ['knowledge:write', 'schema:read'],
};
const preview = binding.extend({ sourceId: id });
const inspection = z.object({
    missingObjectKeys: z.array(z.string()).optional(),
    connectionId: id,
    daily: z.boolean(),
    checkedAt: z.string().nullable(),
    state: z.enum(['checking', 'partial', 'ready', 'unavailable', 'paused']),
    changes: z.array(
        z.object({
            sourceId: id.nullable(),
            fileName: z.string().nullable(),
            fields: z.array(
                z.object({
                    database: z.string(),
                    table: z.string(),
                    field: z.string(),
                    kind: z.enum(['added', 'removed', 'changed', 'unknown']),
                    before: z.string().optional(),
                    after: z.string().optional(),
                }),
            ),
        }),
    ),
});

const artifactInput = z.object({ artifactId: id, connectionId: id });
const resultPermissions = [...write.permissions, ...readArtifact, { resource: 'work' as const, action: 'read' }];
async function resultTargets(ctx: Ctx, { artifactId, connectionId }: z.infer<typeof artifactInput>) {
    const db = ctx.services.db;
    const actor = owner(ctx);
    const allowed = allowedSources(ctx);
    if (allowed && !allowed.includes(connectionId)) denyKnowledgeSource();
    const artifact = await db.artifacts.get({ ...actor, allowedIds: allowed, artifactId });
    const source = artifact.resultSet?.pluginSource;
    if (
        !artifact.workId ||
        !source ||
        artifact.connectionId !== connectionId ||
        artifact.resultSet?.status !== 'success' ||
        artifact.status !== 'ready' ||
        artifact.type !== 'result_set' ||
        artifact.sourceResultSetId !== artifact.resultSet.id ||
        (artifact.expiresAt && artifact.expiresAt <= new Date())
    )
        denyKnowledgeSource();
    const work = await db.works.getById({ ...actor, workId: artifact.workId });
    const chatId = work?.metadata?.chatId;
    if (!work || work.archivedAt || work.metadata?.source !== 'internal_chat' || typeof chatId !== 'string') denyKnowledgeSource();
    const session = await db.chat.readSession({ ...actor, sessionId: chatId });
    if (!session || session.archivedAt || session.type !== 'global') denyKnowledgeSource();
    const scopes = [work.metadata?.analysisScope, session.metadata?.analysisScope].map(candidate => {
        const selection = analysisScopeSchema.safeParse(candidate);
        if (!selection.success || selection.data.connectionMode === 'none' || !selection.data.connectionIds.includes(connectionId)) denyKnowledgeSource();
        return resolveKnowledgeAccess(selection.data, allowed);
    });
    if (session.projectId) {
        const project = await db.workProjects.get({ ...actor, projectId: session.projectId });
        if (!project.connectionIds.includes(connectionId)) denyKnowledgeSource();
        scopes.push(resolveKnowledgeAccess({ knowledgeMode: 'manual', knowledgeModelIds: project.knowledgeModelIds }, allowed));
    }
    const live = (await knowledgePlugins(db, access(ctx), ctx.signal)).find(item => item.id === connectionId);
    if (live?.appId !== source.appId || live.driverId !== source.driverId) denyKnowledgeSource();
    const models = await db.knowledge.listModels({ organizationId: actor.organizationId, connectionId, forAnalysis: true });
    return {
        models: models
            .filter(
                m =>
                    m.dataSources.some(s => s.connectionId === connectionId) &&
                    m.dataSources.every(s => !allowed || allowed.includes(s.connectionId)) &&
                    scopes.every(s => allowsKnowledgeModel(s, m.id)),
            )
            .map(({ id, name }) => ({ id, name })),
    };
}

export const knowledgeMetadataActions = [
    defineWebAction({
        ...read,
        id: 'knowledge.resultTargets',
        permissions: resultPermissions,
        inputSchema: artifactInput,
        outputSchema: z.object({ models: z.array(z.object({ id, name: z.string() })) }),
        handler: resultTargets,
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.listPlugins',
        inputSchema: z.object({}),
        outputSchema: z.object({ plugins: z.array(z.object({ id, name: z.string(), driverId: z.string() })) }),
        handler: async ctx => {
            const allowed = allowedSources(ctx);
            const sources = await knowledgePlugins(ctx.services.db, access(ctx), ctx.signal);
            return { plugins: sources.filter(s => !allowed || allowed.includes(s.id)).map(({ id, name, driverId }) => ({ id, name, driverId })) };
        },
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.metadata',
        inputSchema: binding.extend({ database: z.string().max(1024).optional(), includeObjects: z.boolean().optional() }),
        outputSchema: z.object({
            databases: z.array(z.object({ value: z.string(), label: z.string() })),
            tables: z.array(z.object({ name: z.string(), target: objectTargetSchema.optional() })),
            schemas: z.array(z.string()).optional(),
        }),
        handler: async (ctx, input) => {
            const scope = { ...owner(ctx), ...input };
            const catalog = await openKnowledgeCatalog(ctx.services.db, scope, { write: false, access: access(ctx), signal: ctx.signal });
            if (input.database === undefined) return { databases: await catalog.databases(), tables: [] };
            if (input.includeObjects) return { databases: [], ...(await dictionaryObjects(catalog, input.connectionId, input.database)) };
            const { names } = await catalog.tables(input.database);
            return { databases: [], tables: names.map(name => ({ name })) };
        },
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.inspectSchema',
        inputSchema: binding.extend({ manual: z.boolean().optional() }),
        outputSchema: inspection,
        handler: async (ctx, input) => {
            const scope = { ...owner(ctx), ...input };
            await schemaAccess(ctx.services.db, scope, true, access(ctx));
            await inspectKnowledgeSchema(ctx.services.db, scope, input.manual ? 'manual' : 'auto', ctx.signal);
            const result = await knowledgeInspection(ctx.services.db, scope);
            if (!input.manual) return result;
            const entries = await ctx.services.db.knowledge.objects.list(scope);
            if (!entries.length) return { ...result, missingObjectKeys: [] };
            const catalog = await openKnowledgeCatalog(ctx.services.db, scope, { write: false, access: access(ctx), signal: ctx.signal });
            const missing = await missingObjectKeys(
                catalog,
                input.connectionId,
                entries.map(item => item.target),
            ).catch(() => undefined);
            return { ...result, missingObjectKeys: missing };
        },
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.scheduleSchema',
        inputSchema: binding.extend({ daily: z.boolean() }),
        outputSchema: z.object({ daily: z.boolean() }),
        handler: async (ctx, input) => {
            const scope = { ...owner(ctx), ...input };
            await schemaAccess(ctx.services.db, scope, true, access(ctx));
            await ctx.services.db.knowledge.schemaChecks.configure(scope, input.daily ? ctx.userId : null);
            refreshMaintenance('knowledge');
            return { daily: input.daily };
        },
    }),
    defineWebAction({
        ...read,
        id: 'knowledge.previewSchema',
        permissions: write.permissions,
        inputSchema: preview,
        outputSchema: z.object({ checkedAt: z.string(), expectedRevision: z.int(), contentText: z.string() }),
        handler: async (ctx, input) => {
            const proposed = await schemaPreview(ctx.services.db, { ...owner(ctx), ...input }, input.sourceId);
            return { checkedAt: proposed.checkedAt.toISOString(), expectedRevision: proposed.expectedRevision, contentText: proposed.contentText };
        },
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.applySchema',
        inputSchema: preview.extend({ expectedRevision: z.int().positive(), checkedAt: z.iso.datetime(), contentText: z.string().trim().min(1).max(2_000_000) }),
        outputSchema: z.object({ revision: z.int().positive() }),
        handler: async (ctx, input) => {
            const scope = { ...owner(ctx), ...input };
            const proposed = await schemaPreview(ctx.services.db, scope, input.sourceId);
            if (input.checkedAt !== proposed.checkedAt.toISOString() || input.expectedRevision !== proposed.expectedRevision)
                throw new DatabaseError('Review the latest version.', 409);
            const revision = await ctx.services.db.knowledge.schemaChecks.apply(scope, {
                ...proposed,
                userId: ctx.userId,
                contentText: input.contentText,
                sourceId: input.sourceId,
            });
            return { revision };
        },
    }),
    defineWebAction({
        ...write,
        id: 'knowledge.saveResultDefinition',
        permissions: resultPermissions,
        inputSchema: artifactInput.extend({
            knowledgeModelId: id,
            fileName: z
                .string()
                .trim()
                .max(240)
                .regex(/^[^/\\\0]+\.(md|markdown)$/i)
                .refine(safeBusinessText),
            contentText: z.string().trim().min(1).max(100_000).refine(safeBusinessText),
        }),
        outputSchema: z.object({ id }),
        handler: async (ctx, input) => {
            const db = ctx.services.db;
            const actor = owner(ctx);
            const { connectionId, knowledgeModelId } = input;
            const { models } = await resultTargets(ctx, input);
            if (!models.some(m => m.id === knowledgeModelId)) denyKnowledgeSource();
            await schemaAccess(db, { ...actor, connectionId, knowledgeModelId }, true);
            const document = await db.knowledge.createKnowledgeSource({
                organizationId: actor.organizationId,
                createdBy: actor.userId,
                connectionId,
                knowledgeModelId,
                fileName: input.fileName,
                contentText: input.contentText,
            });
            return { id: document.id };
        },
    }),
];

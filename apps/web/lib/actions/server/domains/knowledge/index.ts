import type { ActionContext } from '@dory/actions';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { z } from 'zod';

import { knowledgeSourceAgentAssetRef } from '@/lib/server/agent-assets';
import { createGitHubInstallationUrl, githubAppConfigured, signGitHubConnectorState } from '@/lib/server/github-app';
import { gitHubCatalogue, listGitHubDirectories, listGitHubRepositories, validateGitHubSelection } from '@/lib/server/github-connector';
import { connectorAccess, desktopBrokerStatus, desktopInstallationUrl, desktopReconnectRepository, desktopReconnectTarget, pickerAccess } from '@/lib/server/github-desktop';
import { actorConnectionIds, allowsKnowledge, resolveKnowledgeAccess } from '@/lib/server/knowledge-access';
import { getKnowledgeConnectorSyncRunner } from '@/lib/server/knowledge-connector-sync';
import { denyKnowledgeSource, openSourceCatalog } from '@/lib/server/knowledge-metadata';
import { inspectKnowledgeSchema } from '@/lib/server/knowledge-schema-checks';
import { assertLinearAdmin, assertLinearAvailable } from '@/lib/server/linear-credentials';
import { refreshMaintenance } from '@/lib/server/maintenance';
import { assertNotionAdmin } from '@/lib/server/notion-credentials';

import { defineWebAction } from '../../define-web-action';
import { readKnowledge, writeKnowledge } from '../../policies';
import { allowedSources } from '../../source-access';
import type { WebActionServices } from '../../types';
import { documentGenerationActions } from './document-generation';
import { documentGenerationTaskActions } from './document-generation-tasks';
import { folderConnectorActions } from './folder-connectors';
import { assertGitHubSession, githubSessionInput, reconnectGitHubConnectorAction } from './github-session';
import { knowledgeHistoryActions } from './history';
import { linearKnowledgeActions } from './linear';
import { memoryActions } from './memory';
import { candidateActions } from './candidates';
import { candidateMergeActions } from './candidate-merge';
import { memoryLearningActions } from './memory-learning';
import { knowledgeMetadataActions } from './metadata';
import { notionKnowledgeActions, notionSelectionFields } from './notion';
import { objectTargetSchema, validateObjectBatch } from './object-target';
import { objectActions } from './objects';
import { knowledgeProposalActions } from './proposals';
import {
    knowledgeConnectorSchema,
    knowledgeModelOutputSchema,
    knowledgeSourceRelationTypeSchema,
    knowledgeSourceSchema,
    knowledgeSourceSummarySchema,
    knowledgeVerifiedQuerySchema,
    snapshotQueryContextSchema,
    syncEntrySchema,
    syncSelectionSchema,
} from './shared';
import { unifiedQueryActions } from './unified-queries';

const modelIdInput = z.object({ knowledgeModelId: z.string().min(1) });
const readActors = ['user', 'agent', 'mcp', 'automation'] as const;
const workspaceUiReadActors = ['user', 'automation'] as const;

function knowledgeAccess(ctx: ActionContext<WebActionServices>) {
    return ctx.services.knowledgeAccess ?? resolveKnowledgeAccess({}, actorConnectionIds(ctx.actor.metadata));
}

async function assertKnowledgeDetail(ctx: ActionContext<WebActionServices>, modelId: string, sourceConnectionId: string | null) {
    if (ctx.actor.type === 'user') return;
    const access = knowledgeAccess(ctx);
    const ids = sourceConnectionId
        ? [sourceConnectionId]
        : (await ctx.services.db.knowledge.getModel({ organizationId: ctx.organizationId, knowledgeModelId: modelId })).dataSources.map(source => source.connectionId);
    if (!allowsKnowledge(access, modelId, ids)) throw new Error('Knowledge asset unavailable.');
}

export const knowledgeListAction = defineWebAction({
    id: 'knowledge.list',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: z.object({ query: z.string().max(160).optional(), connectionId: z.string().optional() }),
    outputSchema: z.object({ models: z.array(knowledgeModelOutputSchema) }),
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: [...workspaceUiReadActors],
    handler: async (ctx, input) => {
        const allowed = allowedSources(ctx);
        const models = await ctx.services.db.knowledge.listModels({ organizationId: ctx.organizationId, ...input });
        return { models: allowed ? models.filter(m => m.dataSources.length && m.dataSources.every(s => allowed.includes(s.connectionId))) : models };
    },
});

export const knowledgeGetAction = defineWebAction({
    id: 'knowledge.get',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: modelIdInput,
    outputSchema: knowledgeModelOutputSchema,
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: [...workspaceUiReadActors],
    handler: (ctx, input) => ctx.services.db.knowledge.getModel({ organizationId: ctx.organizationId, ...input }),
});

async function inspectBindings<T extends { id: string; dataSources: { connectionId: string }[] }>(ctx: ActionContext<WebActionServices>, result: Promise<T>) {
    const model = await result;
    const {
        organizationId,
        userId,
        services: { db },
    } = ctx;
    // An unavailable source must not block binding it or reading existing Markdown.
    const inspect = async () => {
        for (const { connectionId } of model.dataSources) {
            await inspectKnowledgeSchema(db, { organizationId, userId, knowledgeModelId: model.id, connectionId }, 'auto').catch(() => {});
        }
    };
    if (ctx.services.defer) ctx.services.defer(inspect);
    else void inspect();
    return model;
}

async function validateInitialObject(ctx: ActionContext<WebActionServices>, target: z.infer<typeof objectTargetSchema> | undefined, connectionIds: string[]) {
    if (!target) return {};
    if (!ctx.services.req || ctx.runtime === 'headless' || ctx.actor.type !== 'user' || ctx.actor.id !== ctx.userId || !connectionIds.includes(target.connectionId))
        denyKnowledgeSource();
    const access = { ...ctx.access, organizationId: ctx.organizationId, userId: ctx.userId };
    const catalog = await openSourceCatalog(ctx.services.db, access, target.connectionId, ctx.signal);
    await validateObjectBatch(catalog, target.connectionId, [target]);
    return { initialObject: { userId: ctx.userId, target } };
}

export const knowledgeCreateAction = defineWebAction({
    id: 'knowledge.create',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: z.object({
        name: z.string().trim().min(1).max(160),
        description: z.string().max(4000).optional(),
        connectionIds: z.array(z.string().min(1)).min(1).max(50),
        target: objectTargetSchema.optional(),
    }),
    outputSchema: knowledgeModelOutputSchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, { target, ...input }) => {
        const initial = await validateInitialObject(ctx, target, input.connectionIds);
        return inspectBindings(ctx, ctx.services.db.knowledge.createModel({ organizationId: ctx.organizationId, ...input, ...initial }));
    },
});

export const knowledgeUpdateAction = defineWebAction({
    id: 'knowledge.update',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({
        name: z.string().trim().min(1).max(160).optional(),
        description: z.string().max(4000).nullable().optional(),
        businessContextMd: z.string().max(100_000).optional(),
    }),
    outputSchema: knowledgeModelOutputSchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: (ctx, input) => ctx.services.db.knowledge.updateModel({ organizationId: ctx.organizationId, ...input }),
});

export const knowledgeDeleteAction = defineWebAction({
    id: 'knowledge.delete',
    domain: 'knowledge',
    kind: 'command',
    risk: 'destructive',
    inputSchema: modelIdInput,
    outputSchema: z.object({ id: z.string() }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        await ctx.services.db.knowledge.deleteModel({ organizationId: ctx.organizationId, ...input });
        refreshMaintenance('knowledge');
        return { id: input.knowledgeModelId };
    },
});

export const knowledgeAddDataSourceAction = defineWebAction({
    id: 'knowledge.addDataSource',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({ connectionId: z.string().min(1), target: objectTargetSchema.optional() }),
    outputSchema: knowledgeModelOutputSchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, { target, ...input }) => {
        const initial = await validateInitialObject(ctx, target, [input.connectionId]);
        return inspectBindings(ctx, ctx.services.db.knowledge.addDataSource({ organizationId: ctx.organizationId, ...input, ...initial }));
    },
});

export const knowledgeRemoveDataSourceAction = defineWebAction({
    id: 'knowledge.removeDataSource',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({ connectionId: z.string().min(1) }),
    outputSchema: knowledgeModelOutputSchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: (ctx, input) => ctx.services.db.knowledge.removeDataSource({ organizationId: ctx.organizationId, ...input }),
});

export const knowledgeReplaceDataSourcesAction = defineWebAction({
    id: 'knowledge.replaceDataSources',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({ connectionIds: z.array(z.string().min(1)).min(1).max(50) }),
    outputSchema: knowledgeModelOutputSchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: (ctx, input) => inspectBindings(ctx, ctx.services.db.knowledge.replaceDataSources({ organizationId: ctx.organizationId, ...input })),
});

const folderId = z.string().min(1).nullable();
const entryId = z.string().min(1);
const entryName = z.string().trim().min(1).max(240);
const entryKind = z.enum(['folder', 'document']);

const directoryRead = {
    domain: 'knowledge' as const,
    kind: 'query' as const,
    risk: 'read' as const,
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: [...workspaceUiReadActors],
};
const knowledgeNavigation = defineWebAction({
    ...directoryRead,
    id: 'knowledge.navigation',
    inputSchema: z.object({}),
    outputSchema: z.object({
        models: z.array(z.object({ id: entryId, name: z.string(), hasGuide: z.boolean() })),
        canWrite: z.boolean(),
        canManageLinear: z.boolean(),
        canManageNotion: z.boolean(),
        userId: z.string(),
    }),
    handler: async ctx => {
        const allowed = allowedSources(ctx);
        const [navigation, models] = await Promise.all([
            ctx.services.db.knowledge.directory.models(ctx.organizationId),
            allowed ? ctx.services.db.knowledge.listModels({ organizationId: ctx.organizationId }) : null,
        ]);
        const visible =
            allowed && models
                ? new Set(models.filter(model => model.dataSources.length && model.dataSources.every(source => allowed.includes(source.connectionId))).map(model => model.id))
                : null;
        return {
            models: visible ? navigation.filter(model => visible.has(model.id)) : navigation,
            canWrite: Boolean(ctx.access.permissions.knowledge?.organize),
            canManageLinear: ctx.access.permissions.knowledge.manage,
            canManageNotion: ctx.actor.type === 'user' && ctx.access.permissions.knowledge.manage,
            userId: ctx.userId,
        };
    },
});
const knowledgeQueryEntries = defineWebAction({
    ...directoryRead,
    id: 'knowledge.queryEntries',
    inputSchema: modelIdInput,
    outputSchema: z.object({ entries: z.array(z.object({ id: entryId, title: z.string(), question: z.string() })) }),
    handler: async (ctx, input) => ({ entries: await ctx.services.db.knowledge.directory.queryEntries({ organizationId: ctx.organizationId, ...input }) }),
});
const knowledgeSearchDirectory = defineWebAction({
    ...directoryRead,
    id: 'knowledge.searchDirectory',
    inputSchema: z.object({
        query: z.string().trim().min(1).max(240),
        offset: z.number().int().min(0).default(0),
        limit: z.number().int().min(1).max(100).default(30),
        includeRules: z.boolean().default(false),
        queryFolderName: z.string().trim().min(1).max(120).default('Verified Queries'),
        guideName: z.string().trim().min(1).max(120).default('User guide'),
    }),
    outputSchema: z.object({
        items: z.array(
            z.object({ modelId: entryId, id: z.string(), kind: z.enum(['model', 'folder', 'document', 'source', 'query']), name: z.string(), path: z.array(z.string()) }),
        ),
        total: z.number(),
    }),
    handler: (ctx, input) => ctx.services.db.knowledge.directory.search(ctx.organizationId, input),
});

const knowledgeListDirectoryAction = defineWebAction({
    id: 'knowledge.listDirectory',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: modelIdInput,
    outputSchema: z.object({
        canWrite: z.boolean(),
        folders: z.array(z.object({ id: entryId, name: z.string(), parentId: folderId })),
        connectors: z.array(
            z.object({
                id: entryId,
                provider: z.enum(['github', 'linear', 'local', 'drive', 'notion']),
                status: z.string(),
                repositoryFullName: z.string().nullable(),
                rootPath: z.string(),
                displayName: z.string().nullable(),
                syncedFolders: z.array(z.object({ id: z.string(), parent: z.string(), name: z.string() })).nullable(),
                linearWorkspaceName: z.string().nullable(),
            }),
        ),
    }),
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: [...workspaceUiReadActors],
    handler: async (ctx, input) => ({
        ...(await ctx.services.db.knowledge.directory.list({ organizationId: ctx.organizationId, ...input })),
        canWrite: Boolean(ctx.access.permissions.knowledge?.organize),
    }),
});

const knowledgeChangeDirectoryAction = defineWebAction({
    id: 'knowledge.changeDirectory',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({
        change: z.discriminatedUnion('operation', [
            z.object({ operation: z.literal('create'), parentId: folderId, name: entryName }),
            z.object({ operation: z.literal('rename'), id: entryId, kind: entryKind, name: entryName }),
            z.object({ operation: z.literal('move'), id: entryId, kind: entryKind, parentId: folderId }),
            z.object({ operation: z.literal('delete'), id: entryId, kind: z.literal('folder') }),
        ]),
    }),
    outputSchema: z.object({ id: entryId }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: (ctx, input) =>
        ctx.services.db.knowledge.directory.change(
            { organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId },
            input.change,
            Boolean(ctx.access.permissions.knowledge?.organize),
        ),
});

export const knowledgeListKnowledgeSourcesAction = defineWebAction({
    id: 'knowledge.listKnowledgeSources',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: modelIdInput,
    outputSchema: z.object({ sources: z.array(knowledgeSourceSummarySchema) }),
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: [...workspaceUiReadActors],
    handler: async (ctx, input) => ({ sources: await ctx.services.db.knowledge.listKnowledgeSources({ organizationId: ctx.organizationId, ...input }) }),
});

export const knowledgeGetKnowledgeSourceAction = defineWebAction({
    id: 'knowledge.getKnowledgeSource',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: modelIdInput.extend({ id: z.string().min(1), viewed: z.boolean().optional() }),
    outputSchema: knowledgeSourceSchema,
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: [...readActors],
    mcp: {
        name: 'get_knowledge_source',
        title: 'Get knowledge source',
        description: 'Read the full contents of one selected knowledge source by ID.',
    },
    handler: async (ctx, input) => {
        const source = await ctx.services.db.knowledge.getKnowledgeSource({ organizationId: ctx.organizationId, ...input });
        await assertKnowledgeDetail(ctx, input.knowledgeModelId, source.connectionId);
        if (input.viewed && source.generationBatchId && source.createdBy !== ctx.userId && ctx.actor.type === 'user')
            await ctx.services.db.knowledge.recordDocumentUse(input.knowledgeModelId, ctx.userId, [input.id]);
        return source;
    },
});

export const knowledgeCreateKnowledgeSourceAction = defineWebAction({
    id: 'knowledge.createKnowledgeSource',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({
        fileName: z.string().min(1).max(240),
        contentText: z.string().max(10_000_000),
        folderId: folderId.optional(),
        connectionId: z.string().nullable().optional(),
    }),
    outputSchema: knowledgeSourceSchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: (ctx, input) => ctx.services.db.knowledge.createKnowledgeSource({ organizationId: ctx.organizationId, createdBy: ctx.userId, ...input }),
});

export const knowledgeUpdateKnowledgeSourceAction = defineWebAction({
    id: 'knowledge.updateKnowledgeSource',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({
        id: z.string().min(1),
        expectedRevision: z.number().int().positive().optional(),
        contentText: z.string().max(10_000_000),
        folderId: folderId.optional(),
        connectionId: z.string().nullable().optional(),
    }),
    outputSchema: knowledgeSourceSchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: (ctx, input) => ctx.services.db.knowledge.updateKnowledgeSource({ organizationId: ctx.organizationId, ...input, updatedBy: ctx.userId }),
});

export const knowledgeDeleteKnowledgeSourceAction = defineWebAction({
    id: 'knowledge.deleteKnowledgeSource',
    domain: 'knowledge',
    kind: 'command',
    risk: 'destructive',
    inputSchema: modelIdInput.extend({ id: z.string().min(1) }),
    outputSchema: z.object({ id: z.string() }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        await ctx.services.db.knowledge.deleteKnowledgeSource({ organizationId: ctx.organizationId, ...input });
        return { id: input.id };
    },
});

export const knowledgeListVerifiedQueriesAction = defineWebAction({
    id: 'knowledge.listVerifiedQueries',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: modelIdInput.extend({ query: z.string().max(160).optional(), connectionId: z.string().optional() }),
    outputSchema: z.object({ queries: z.array(knowledgeVerifiedQuerySchema) }),
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: [...workspaceUiReadActors],
    handler: async (ctx, input) => ({ queries: await ctx.services.db.knowledge.listVerifiedQueries({ organizationId: ctx.organizationId, ...input }) }),
});

export const knowledgeGetVerifiedQueryAction = defineWebAction({
    id: 'knowledge.getVerifiedQuery',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: modelIdInput.extend({ id: z.string().min(1) }),
    outputSchema: knowledgeVerifiedQuerySchema,
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: [...readActors],
    mcp: {
        name: 'get_knowledge_verified_query',
        title: 'Get verified query',
        description: 'Read one selected verified query, including its reviewed SQL.',
    },
    handler: async (ctx, input) => {
        const query = await ctx.services.db.knowledge.getVerifiedQuery({ organizationId: ctx.organizationId, ...input });
        await assertKnowledgeDetail(ctx, input.knowledgeModelId, query.sourceConnectionId);
        return query;
    },
});

export const knowledgeCreateVerifiedQueryAction = defineWebAction({
    id: 'knowledge.createVerifiedQuery',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({
        sourceConnectionId: z.string().min(1),
        context: snapshotQueryContextSchema.optional(),
        title: z.string().min(1).max(240),
        question: z.string().min(1).max(4000),
        sql: z.string().min(1).max(100_000),
        description: z.string().max(4000).optional(),
        knowledgeSourceIds: z.array(z.string()).max(100).optional(),
        sourceType: z.string().max(80).optional(),
        sourceId: z.string().max(240).optional(),
    }),
    outputSchema: knowledgeVerifiedQuerySchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: (ctx, input) => ctx.services.db.knowledge.createVerifiedQuery({ organizationId: ctx.organizationId, createdBy: ctx.userId, ...input }),
});

export const knowledgeUpdateVerifiedQueryAction = defineWebAction({
    id: 'knowledge.updateVerifiedQuery',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({
        revision: z.number().int().positive().optional(),
        id: z.string().min(1),
        title: z.string().min(1).max(240),
        question: z.string().min(1).max(4000).optional(),
        sql: z.string().min(1).max(100_000),
        description: z.string().max(4000).nullable().optional(),
        knowledgeSourceIds: z.array(z.string()).max(100).optional(),
    }),
    outputSchema: knowledgeVerifiedQuerySchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: (ctx, input) => ctx.services.db.knowledge.updateVerifiedQuery({ organizationId: ctx.organizationId, updatedBy: ctx.userId, ...input }),
});

export const knowledgeListQuerySourcesAction = defineWebAction({
    id: 'knowledge.listQuerySources',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: modelIdInput.extend({ queryId: z.string().min(1) }),
    outputSchema: z.array(z.object({ sourceId: z.string(), relationType: knowledgeSourceRelationTypeSchema })),
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: ['user'],
    handler: (ctx, input) => ctx.services.db.knowledge.listQuerySources({ organizationId: ctx.organizationId, ...input }),
});

export const knowledgeReplaceQuerySourcesAction = defineWebAction({
    id: 'knowledge.replaceQuerySources',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({
        queryId: z.string().min(1),
        sourceIds: z.array(z.string()).max(100),
    }),
    outputSchema: z.object({ ok: z.literal(true) }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        await ctx.services.db.knowledge.replaceQuerySources({ organizationId: ctx.organizationId, createdBy: ctx.userId, ...input });
        return { ok: true as const };
    },
});

export const knowledgeDeleteVerifiedQueryAction = defineWebAction({
    id: 'knowledge.deleteVerifiedQuery',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: modelIdInput.extend({ id: z.string().min(1) }),
    outputSchema: z.object({ id: z.string() }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        await ctx.services.db.knowledge.deleteVerifiedQuery({ organizationId: ctx.organizationId, ...input });
        return { id: input.id };
    },
});

export const knowledgeSearchKnowledgeAction = defineWebAction({
    id: 'knowledge.searchKnowledge',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: z.object({ connectionId: z.string().min(1), query: z.string().min(1).max(240) }),
    outputSchema: z.object({
        models: z.array(
            z.object({
                knowledgeModelId: z.string(),
                knowledgeModelName: z.string(),
                rulesRef: z.string().nullable(),
                businessContext: z.string(),
                knowledgeSources: z.array(
                    z.object({
                        id: z.string(),
                        fileName: z.string(),
                        format: z.enum(['markdown', 'yaml', 'text']),
                        connectionId: z.string().nullable(),
                        sourceUrl: z.string().nullable(),
                    }),
                ),
            }),
        ),
    }),
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: ['agent', 'mcp'],
    mcp: {
        name: 'search_knowledge',
        title: 'Search knowledge',
        description: 'Search knowledge candidates. Results are summaries; explicitly read a selected asset before using it.',
    },
    handler: async (ctx, input) => {
        const models = await ctx.services.db.knowledge.listModels({ organizationId: ctx.organizationId, connectionId: input.connectionId });
        const results = await Promise.all(
            models
                .filter(model => allowsKnowledge(knowledgeAccess(ctx), model.id, [input.connectionId]))
                .map(async model => ({
                    knowledgeModelId: model.id,
                    knowledgeModelName: model.name,
                    rulesRef: model.analysisRulesSourceId ? knowledgeSourceAgentAssetRef(model.id, model.analysisRulesSourceId) : null,
                    businessContext: model.businessContextMd.slice(0, 500),
                    knowledgeSources: (
                        await ctx.services.db.knowledge.searchKnowledgeSources({
                            organizationId: ctx.organizationId,
                            knowledgeModelId: model.id,
                            connectionId: input.connectionId,
                            query: input.query,
                        })
                    ).map(({ id, fileName, format, connectionId, sourceUrl }) => ({ id, fileName, format, connectionId, sourceUrl })),
                })),
        );
        return { models: results.filter(model => model.businessContext || model.knowledgeSources.length) };
    },
});

export const knowledgeSearchVerifiedQueriesAction = defineWebAction({
    id: 'knowledge.searchVerifiedQueries',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: z.object({ connectionId: z.string().min(1), query: z.string().max(240).optional() }),
    outputSchema: z.object({
        queries: z.array(
            z.object({
                id: z.string(),
                knowledgeModelId: z.string(),
                knowledgeModelName: z.string(),
                rulesRef: z.string().nullable(),
                sourceConnectionId: z.string(),
                title: z.string(),
                question: z.string(),
                description: z.string().nullable(),
            }),
        ),
    }),
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: ['agent', 'mcp'],
    mcp: {
        name: 'search_knowledge_verified_queries',
        title: 'Search verified queries',
        description: 'Search verified query summaries. Explicitly read a selected query before using its SQL.',
    },
    handler: async (ctx, input) => {
        const models = await ctx.services.db.knowledge.listModels({ organizationId: ctx.organizationId, connectionId: input.connectionId });
        const groups = await Promise.all(
            models
                .filter(model => allowsKnowledge(knowledgeAccess(ctx), model.id, [input.connectionId]))
                .map(async model =>
                    (
                        await ctx.services.db.knowledge.listVerifiedQueries({
                            organizationId: ctx.organizationId,
                            knowledgeModelId: model.id,
                            connectionId: input.connectionId,
                            query: input.query,
                        })
                    ).map(query => ({
                        id: query.id,
                        knowledgeModelId: query.knowledgeModelId,
                        knowledgeModelName: model.name,
                        rulesRef: model.analysisRulesSourceId ? knowledgeSourceAgentAssetRef(model.id, model.analysisRulesSourceId) : null,
                        sourceConnectionId: query.sourceConnectionId,
                        title: query.title,
                        question: query.question,
                        description: query.description,
                    })),
                ),
        );
        return { queries: groups.flat().slice(0, 20) };
    },
});

export const knowledgeGetGitHubConnectorSetupAction = defineWebAction({
    id: 'knowledge.getGitHubConnectorSetup',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: modelIdInput.extend({ desktopReconnect: z.object({ connectorId: z.string().min(1), revision: z.number().int().nonnegative() }).optional() }),
    outputSchema: z.object({
        configured: z.boolean(),
        manualOnly: z.boolean(),
        externalBrowser: z.boolean().optional(),
        installUrl: z.string().url().nullable(),
        reason: z.enum(['not_configured', 'unreachable']).optional(),
    }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        await ctx.services.db.knowledge.getModel({ organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId });
        const scope = { organizationId: ctx.organizationId, userId: ctx.userId, ...input };
        if (input.desktopReconnect) {
            if (githubAppConfigured() || !ctx.access.permissions.knowledge.manage) throw new Error('GitHub connector unavailable.');
            await desktopReconnectTarget(ctx.services.db, scope);
        }
        if (isDesktopRuntime() && !githubAppConfigured()) {
            const status = await desktopBrokerStatus();
            if (status !== 'available') return { configured: false, manualOnly: true, installUrl: null, reason: status };
            return {
                configured: true,
                manualOnly: true,
                externalBrowser: true,
                installUrl: desktopInstallationUrl(scope, ctx.services.req?.headers.get('referer')),
            };
        }
        if (!githubAppConfigured()) return { configured: false, manualOnly: isDesktopRuntime(), installUrl: null };
        const referer = ctx.services.req?.headers.get('referer');
        const returnPath = referer ? new URL(referer).pathname : '/';
        const state = signGitHubConnectorState({ organizationId: ctx.organizationId, knowledgeModelId: input.knowledgeModelId, userId: ctx.userId, returnPath });
        return { configured: true, manualOnly: isDesktopRuntime(), installUrl: createGitHubInstallationUrl(state) };
    },
});

export const knowledgeListGitHubRepositoriesAction = defineWebAction({
    id: 'knowledge.listGitHubRepositories',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: githubSessionInput,
    outputSchema: z.object({
        repositories: z.array(z.object({ id: z.string(), fullName: z.string(), defaultBranch: z.string(), private: z.boolean() })),
        reconnect: z.boolean().optional(),
    }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        const state = assertGitHubSession(ctx, input, 'list');
        if (state.desktopReconnect) {
            const { repository } = await desktopReconnectRepository(ctx.services.db, state);
            return { repositories: [repository], reconnect: true };
        }
        const options = await pickerAccess(ctx.services.db, state);
        return { repositories: await listGitHubRepositories(input.installationId, options) };
    },
});

export const knowledgeListGitHubDirectoriesAction = defineWebAction({
    id: 'knowledge.listGitHubDirectories',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: githubSessionInput.extend({ repositoryId: z.string().min(1) }),
    outputSchema: z.object({ directories: z.array(z.string()) }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        const state = assertGitHubSession(ctx, input);
        const options = await pickerAccess(ctx.services.db, state);
        const repository = (await listGitHubRepositories(input.installationId, options)).find(item => item.id === input.repositoryId);
        if (!repository) throw new Error('The selected repository is not available to this GitHub App installation.');
        return { directories: await listGitHubDirectories(input.installationId, repository.fullName, repository.defaultBranch, options) };
    },
});

const githubEditInput = modelIdInput.extend({ connectorId: z.string().min(1) });

async function existingGitHub(ctx: ActionContext<WebActionServices>, input: z.infer<typeof githubEditInput>) {
    const c = await ctx.services.db.knowledge.getConnector({ organizationId: ctx.organizationId, connectorId: input.connectorId });
    if (c.knowledgeModelId !== input.knowledgeModelId || c.provider !== 'github' || !c.installationId || !c.repositoryFullName || !c.defaultBranch)
        throw new Error('GitHub connector unavailable.');
    return {
        entries: await gitHubCatalogue(c.installationId, c.repositoryFullName, c.defaultBranch, c.rootPath, await connectorAccess(ctx.services.db, c)),
        previous: c.syncSelection,
    };
}

const githubCatalogueAction = defineWebAction({
    id: 'knowledge.listGitHubEntries',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    inputSchema: z.union([githubEditInput, githubSessionInput.extend({ repositoryId: z.string().min(1) })]),
    outputSchema: z.object({ entries: z.array(syncEntrySchema) }),
    handler: async (ctx, input) => {
        if ('connectorId' in input) return { entries: (await existingGitHub(ctx, input)).entries };
        const state = assertGitHubSession(ctx, input);
        const options = await pickerAccess(ctx.services.db, state);
        const repo = (await listGitHubRepositories(input.installationId, options)).find(r => r.id === input.repositoryId);
        if (!repo) throw new Error('GitHub repository unavailable.');
        return { entries: await gitHubCatalogue(input.installationId, repo.fullName, repo.defaultBranch, '', options) };
    },
});

const editGitHubSelectionAction = defineWebAction({
    id: 'knowledge.editGitHubSelection',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    inputSchema: githubEditInput.extend({ revision: z.number().int().nonnegative(), syncSelection: syncSelectionSchema }),
    outputSchema: z.object({ id: z.string() }),
    handler: async (ctx, input) => {
        const { entries, previous } = await existingGitHub(ctx, input);
        const syncSelection = validateGitHubSelection(entries, input.syncSelection, previous);
        const result = await ctx.services.db.knowledge.editGitHubSelection({ requestedBy: ctx.userId, ...input, organizationId: ctx.organizationId, syncSelection });
        getKnowledgeConnectorSyncRunner(ctx.services.db).wake(ctx.services.defer);
        return result;
    },
});

export const knowledgeCreateGitHubConnectorAction = defineWebAction({
    id: 'knowledge.createGitHubConnector',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: githubSessionInput.extend({ repositoryId: z.string().min(1), rootPath: z.string().max(2000), syncSelection: syncSelectionSchema.optional() }),
    outputSchema: knowledgeConnectorSchema,
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        const state = assertGitHubSession(ctx, input);
        const options = await pickerAccess(ctx.services.db, state);
        const repository = (await listGitHubRepositories(input.installationId, options)).find(item => item.id === input.repositoryId);
        if (!repository) throw new Error('The selected repository is not available to this GitHub App installation.');
        const rootPath = input.rootPath.replace(/^\/+|\/+$/g, '');
        const entries = await gitHubCatalogue(input.installationId, repository.fullName, repository.defaultBranch, rootPath, options);
        const syncSelection = input.syncSelection && validateGitHubSelection(entries, input.syncSelection);
        const connector = await ctx.services.db.knowledge.createConnector({
            organizationId: ctx.organizationId,
            knowledgeModelId: input.knowledgeModelId,
            installationId: input.installationId,
            desktopGrantId: state.desktopGrantId,
            repositoryId: repository.id,
            repositoryFullName: repository.fullName,
            defaultBranch: repository.defaultBranch,
            rootPath,
            syncSelection,
            createdBy: ctx.userId,
        });
        getKnowledgeConnectorSyncRunner(ctx.services.db).wake(ctx.services.defer);
        return knowledgeConnectorSchema.parse(connector);
    },
});

export const knowledgeListConnectorsAction = defineWebAction({
    id: 'knowledge.listConnectors',
    domain: 'knowledge',
    kind: 'query',
    risk: 'read',
    inputSchema: modelIdInput,
    outputSchema: z.object({ connectors: z.array(knowledgeConnectorSchema), canWrite: z.boolean(), canManageLinear: z.boolean(), canManageNotion: z.boolean() }),
    permissions: readKnowledge,
    scopes: ['knowledge:read'],
    actors: [...readActors],
    handler: async (ctx, input) => {
        const connectors = await ctx.services.db.knowledge.listConnectors({ organizationId: ctx.organizationId, ...input });
        if (githubAppConfigured()) getKnowledgeConnectorSyncRunner(ctx.services.db).wake(ctx.services.defer);
        const canManageNotion = ctx.actor.type === 'user' && ctx.access.permissions.knowledge.manage;
        return {
            connectors: connectors.map(connector => {
                if (connector.provider === 'notion') {
                    return knowledgeConnectorSchema.parse({ ...connector, ...notionSelectionFields(connector, canManageNotion) });
                }
                if (connector.provider === 'github' && isDesktopRuntime() && !githubAppConfigured()) {
                    const canReconnect = ctx.actor.type === 'user' && ctx.access.permissions.knowledge.manage && connector.createdBy === ctx.userId;
                    return knowledgeConnectorSchema.parse({ ...connector, canReconnect });
                }
                if (connector.provider !== 'drive') return knowledgeConnectorSchema.parse(connector);
                const writer = ctx.actor.type === 'user' && Boolean(ctx.access.permissions.knowledge?.organize);
                const canEditScope = writer && connector.driveAuthorizedBy === ctx.userId;
                const canReconnect = writer && (connector.driveAuthorizedBy ?? connector.createdBy) === ctx.userId;
                return knowledgeConnectorSchema.parse({ ...connector, canEditScope, canReconnect, syncSelection: canEditScope ? connector.syncSelection : null });
            }),
            canWrite: Boolean(ctx.access.permissions.knowledge?.organize),
            canManageLinear: ctx.access.permissions.knowledge.manage,
            canManageNotion,
        };
    },
});

export const knowledgeSyncConnectorAction = defineWebAction({
    id: 'knowledge.syncConnector',
    domain: 'knowledge',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: z.object({ connectorId: z.string().min(1) }),
    outputSchema: z.object({ queued: z.boolean() }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        const connector = await ctx.services.db.knowledge.getConnector({ organizationId: ctx.organizationId, ...input });
        if (connector.provider === 'linear') {
            assertLinearAdmin(ctx);
            assertLinearAvailable();
        }
        if (connector.provider === 'notion') assertNotionAdmin(ctx);
        if (connector.provider === 'local') throw new Error('Select the local directory on this device to sync.');
        if (connector.status === 'disabled') throw new Error('Reconnect the knowledge connector before syncing.');
        await ctx.services.db.knowledge.queueConnectorSync({ connectorId: connector.id, requestedBy: ctx.userId });
        getKnowledgeConnectorSyncRunner(ctx.services.db).wake(ctx.services.defer);
        return { queued: true };
    },
});

export const knowledgeDeleteConnectorAction = defineWebAction({
    id: 'knowledge.deleteConnector',
    domain: 'knowledge',
    kind: 'command',
    risk: 'destructive',
    inputSchema: z.object({ connectorId: z.string().min(1) }),
    outputSchema: z.object({ id: z.string() }),
    permissions: writeKnowledge,
    scopes: ['knowledge:write'],
    actors: ['user'],
    handler: async (ctx, input) => {
        const connector = await ctx.services.db.knowledge.getConnector({ organizationId: ctx.organizationId, ...input });
        if (connector.provider === 'linear') assertLinearAdmin(ctx);
        if (connector.provider === 'notion') assertNotionAdmin(ctx);
        await ctx.services.db.knowledge.deleteConnector({ organizationId: ctx.organizationId, ...input });
        refreshMaintenance('knowledge');
        return { id: input.connectorId };
    },
});

export const knowledgeActions = [
    ...unifiedQueryActions,
    ...documentGenerationActions,
    ...knowledgeMetadataActions,
    ...knowledgeProposalActions,
    ...documentGenerationTaskActions,
    ...linearKnowledgeActions,
    ...notionKnowledgeActions,
    ...folderConnectorActions,
    githubCatalogueAction,
    reconnectGitHubConnectorAction,
    editGitHubSelectionAction,
    knowledgeListAction,
    knowledgeGetAction,
    knowledgeCreateAction,
    knowledgeUpdateAction,
    knowledgeDeleteAction,
    knowledgeAddDataSourceAction,
    knowledgeRemoveDataSourceAction,
    knowledgeReplaceDataSourcesAction,
    knowledgeListDirectoryAction,
    knowledgeNavigation,
    knowledgeQueryEntries,
    knowledgeSearchDirectory,
    knowledgeChangeDirectoryAction,
    ...memoryActions,
    ...candidateActions,
    ...candidateMergeActions,
    ...objectActions,
    ...memoryLearningActions,
    ...knowledgeHistoryActions,
    knowledgeListKnowledgeSourcesAction,
    knowledgeGetKnowledgeSourceAction,
    knowledgeCreateKnowledgeSourceAction,
    knowledgeUpdateKnowledgeSourceAction,
    knowledgeDeleteKnowledgeSourceAction,
    knowledgeListVerifiedQueriesAction,
    knowledgeGetVerifiedQueryAction,
    knowledgeCreateVerifiedQueryAction,
    knowledgeUpdateVerifiedQueryAction,
    knowledgeDeleteVerifiedQueryAction,
    knowledgeListQuerySourcesAction,
    knowledgeReplaceQuerySourcesAction,
    knowledgeSearchKnowledgeAction,
    knowledgeSearchVerifiedQueriesAction,
    knowledgeGetGitHubConnectorSetupAction,
    knowledgeListGitHubRepositoriesAction,
    knowledgeListGitHubDirectoriesAction,
    knowledgeCreateGitHubConnectorAction,
    knowledgeListConnectorsAction,
    knowledgeSyncConnectorAction,
    knowledgeDeleteConnectorAction,
];

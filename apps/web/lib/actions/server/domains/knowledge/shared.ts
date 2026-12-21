import { z } from 'zod';

export const knowledgeDataSourceSchema = z.object({ connectionId: z.string(), name: z.string(), type: z.string(), engine: z.string() });
export const knowledgeSourceSummarySchema = z.object({
    currentRevision: z.number().int().positive().nullish(),
    systemRole: z.literal('analysis_rules').nullable(),
    id: z.string(),
    organizationId: z.string(),
    knowledgeModelId: z.string(),
    connectionId: z.string().nullable(),
    folderId: z.string().nullable(),
    projectId: z.string().nullable(),
    projectName: z.string().nullable(),
    fileName: z.string(),
    format: z.enum(['markdown', 'yaml', 'text']),
    byteSize: z.number().int().nonnegative(),
    createdBy: z.string().nullable(),
    createdAt: z.union([z.date(), z.string()]),
    updatedAt: z.union([z.date(), z.string()]),
    connectorId: z.string().nullable(),
    connectorProvider: z.enum(['github', 'linear', 'local', 'drive', 'notion']).nullable(),
    sourceUrl: z.string().nullable(),
    remotePath: z.string().nullable(),
    remoteTitle: z.string().nullish(),
    folderTrail: z.array(z.object({ id: z.string(), name: z.string() })).nullish(),
});
export const knowledgeSourceSchema = knowledgeSourceSummarySchema.extend({ contentText: z.string(), remoteRevision: z.string().nullable() });
export const knowledgeModelOutputSchema = z.object({
    id: z.string(),
    organizationId: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    businessContextMd: z.string(),
    dataSources: z.array(knowledgeDataSourceSchema),
    verifiedQueryCount: z.number().int().nonnegative(),
    knowledgeSourceCount: z.number().int().nonnegative(),
    createdAt: z.union([z.date(), z.string()]),
    updatedAt: z.union([z.date(), z.string()]),
});

export const knowledgeSourceRelationTypeSchema = z.enum(['provided', 'generated']);
export const snapshotQueryContextSchema = z.object({
    snapshotSources: z
        .array(z.object({ table: z.string().min(1).max(512), version: z.int().positive() }))
        .min(1)
        .max(4),
});
export const knowledgeVerifiedQuerySchema = z.object({
    context: snapshotQueryContextSchema.nullish(),
    savedQueryId: z.string(),
    revision: z.number(),
    id: z.string(),
    knowledgeModelId: z.string(),
    sourceConnectionId: z.string(),
    title: z.string(),
    question: z.string(),
    sql: z.string(),
    description: z.string().nullable(),
    sourceType: z.string(),
    sourceId: z.string().nullable(),
    createdBy: z.string().nullable(),
    updatedBy: z.string().nullable(),
    updatedByName: z.string().nullable(),
    createdAt: z.union([z.date(), z.string()]),
    updatedAt: z.union([z.date(), z.string()]),
});

const nodeId = z.string().max(4000);
export const syncRuleSchema = z.object({ id: nodeId, kind: z.enum(['folder', 'file']), include: z.boolean(), ancestors: z.array(nodeId).max(256) });
export const syncSelectionSchema = z
    .array(syncRuleSchema)
    .min(1)
    .max(5000)
    .refine(
        rules =>
            rules.some(rule => rule.include) &&
            new Set(rules.map(rule => rule.id)).size === rules.length &&
            rules.every(rule =>
                rule.id === ''
                    ? rule.kind === 'folder' && rule.ancestors.length === 0
                    : rule.ancestors[0] === '' && !rule.ancestors.includes(rule.id) && new Set(rule.ancestors).size === rule.ancestors.length,
            ),
        'Invalid sync selection.',
    );
export const syncEntrySchema = z.object({ id: z.string(), name: z.string(), kind: z.enum(['folder', 'file']) });
const knowledgeConnectorCommonSchema = z.object({
    id: z.string(),
    organizationId: z.string(),
    knowledgeModelId: z.string(),
    status: z.enum(['pending', 'syncing', 'ready', 'error', 'disabled']),
    configRevision: z.number(),
    syncSelection: z.array(syncRuleSchema).nullable(),
    lastCommitSha: z.string().nullable(),
    lastSyncedAt: z.union([z.date(), z.string()]).nullable(),
    lastError: z.string().nullable(),
    createdBy: z.string().nullable(),
    createdAt: z.union([z.date(), z.string()]),
    updatedAt: z.union([z.date(), z.string()]),
});

export const knowledgeConnectorSchema = z.discriminatedUnion('provider', [
    knowledgeConnectorCommonSchema.extend({
        provider: z.literal('drive'),
        displayName: z.string(),
        driveFolderId: z.string(),
        canEditScope: z.boolean().optional(),
        canReconnect: z.boolean().optional(),
    }),
    knowledgeConnectorCommonSchema.extend({
        provider: z.literal('notion'),
        displayName: z.string(),
        notionPageCount: z.number().int().nonnegative(),
        notionCredentialId: z.string().optional(),
        notionPageIds: z.array(z.string()).optional(),
    }),
    knowledgeConnectorCommonSchema.extend({ provider: z.literal('local'), displayName: z.string(), configRevision: z.number() }),
    knowledgeConnectorCommonSchema.extend({
        provider: z.literal('github'),
        canReconnect: z.boolean().optional(),
        installationId: z.string(),
        repositoryId: z.string(),
        repositoryFullName: z.string(),
        defaultBranch: z.string(),
        rootPath: z.string(),
    }),
    knowledgeConnectorCommonSchema.extend({
        provider: z.literal('linear'),
        credentialId: z.string().nullable(),
        linearWorkspaceId: z.string(),
        linearWorkspaceName: z.string(),
        projectIds: z.array(z.string()),
        projectNames: z.array(z.string()).optional(),
    }),
]);

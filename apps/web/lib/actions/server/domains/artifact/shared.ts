import { workspaceChartFields } from '@/lib/charts/schema';
import { z } from 'zod';

export const artifactTypeSchema = z.enum(['result_set', 'chart', 'file']);
export const artifactChartStateSchema = z.object(workspaceChartFields);

const dateSchema = z.union([z.date(), z.string()]);
const artifactWorkspaceTargetSchema = z.discriminatedUnion('mode', [
    z.object({
        mode: z.literal('agent'),
        workId: z.string().min(1),
        connectionId: z.string().min(1),
        tabId: z.string().min(1),
        sessionId: z.string().min(1),
        setIndex: z.number().int().nonnegative(),
        sql: z.string().nullable(),
    }),
    z.object({
        mode: z.literal('sql'),
        workId: z.null(),
        connectionId: z.string().min(1),
        tabId: z.string().min(1),
        sessionId: z.string().min(1),
        setIndex: z.number().int().nonnegative(),
        sql: z.string().nullable(),
    }),
]);
const artifactSummarySchema = z.object({
    id: z.string(),
    type: artifactTypeSchema,
    title: z.string(),
    namingSource: z.enum(['default', 'rule', 'pending', 'ai', 'manual']).optional(),
    namingRequestId: z.string().nullable().optional(),
    status: z.string(),
    resourceId: z.string(),
    parentArtifactId: z.string().nullable(),
    sourceResultSetId: z.string().nullable(),
    connectionId: z.string().nullable(),
    connectionName: z.string().nullable(),
    workId: z.string().nullable(),
    agentRunId: z.string().nullable(),
    runTitle: z.string().nullable(),
    comparisonId: z.string().nullable(),
    comparisonName: z.string().nullable(),
    sourceType: z.string().nullable(),
    createdByActorType: z.string(),
    createdByActorId: z.string().nullable(),
    createdByName: z.string().nullable(),
    rowCount: z.number().nullable(),
    byteSize: z.number().nullable(),
    fileName: z.string().nullable(),
    fileFormat: z.enum(['csv', 'parquet']).nullable(),
    createdAt: dateSchema,
    updatedAt: dateSchema,
    expiresAt: dateSchema.nullable(),
    pinnedAt: dateSchema.nullable(),
    pinnedByActorId: z.string().nullable(),
    retentionDays: z.number().int().positive().nullable(),
    usedByCount: z.number().int().nonnegative(),
});

export const artifactListOutputSchema = z.object({ rows: z.array(artifactSummarySchema), total: z.number().int().nonnegative() });
export const artifactDetailOutputSchema = artifactSummarySchema.extend({
    chartState: artifactChartStateSchema.nullable(),
    resultSet: z
        .object({
            attachmentSource: z
                .object({
                    chatId: z.string(),
                    userId: z.string(),
                    files: z.array(z.object({ attachmentId: z.string(), filename: z.string(), sha256: z.string(), table: z.string(), sheet: z.string().optional() })),
                })
                .nullable()
                .optional(),
            id: z.string(),
            columns: z.array(z.unknown()),
            dataAvailability: z.string(),
            status: z.string().optional(),
            limited: z.boolean().optional(),
            pluginSource: z
                .object({
                    appId: z.string(),
                    driverId: z.string(),
                    method: z.string(),
                    scope: z.enum(['complete', 'partial', 'topK']),
                    replayable: z.boolean(),
                    version: z.union([z.string(), z.number()]).optional(),
                    topK: z.number().optional(),
                    approximate: z.boolean().optional(),
                    metric: z.string().optional(),
                })
                .nullish(),
            sql: z.string().nullable(),
            previewRowCount: z.number().int().nonnegative(),
        })
        .nullable(),
    workspaceTarget: artifactWorkspaceTargetSchema.nullable(),
    downloadUrl: z.string().nullable(),
    usedBy: z.array(z.object({ findingId: z.string(), workId: z.string(), title: z.string() })),
});

export const artifactMutationOutputSchema = z.object({ id: z.string(), title: z.string() });

import { z } from 'zod';

export const migrationEndpointSchema = z
    .object({
        connectionId: z.string().min(1),
        identityId: z.string().min(1).nullable().optional(),
        database: z.string().min(1).optional(),
    })
    .strict();

export const migrationExecuteInputSchema = z
    .object({
        source: migrationEndpointSchema,
        target: migrationEndpointSchema,
        scope: z.enum(['instance', 'database', 'table']),
        databases: z.array(z.string().min(1)).max(100).optional(),
        tables: z.array(z.string().min(1)).max(500).optional(),
        includeSchema: z.boolean().default(true),
        includeData: z.boolean().default(true),
        dropExisting: z.boolean().default(false),
        batchSize: z.number().int().min(1).max(10000).default(1000),
    })
    .strict()
    .refine(input => input.scope === 'instance' || Boolean(input.source.database), {
        message: 'Source database is required for database and table scope',
    })
    .refine(input => input.scope !== 'table' || Boolean(input.tables?.length), {
        message: 'At least one table is required for table scope',
    });

export const migrationResultSchema = z
    .object({
        success: z.boolean(),
        scope: z.enum(['instance', 'database', 'table']),
        databasesProcessed: z.number().int().nonnegative(),
        tablesProcessed: z.number().int().nonnegative(),
        tablesSucceeded: z.number().int().nonnegative(),
        tablesFailed: z.number().int().nonnegative(),
        rowsMigrated: z.number().int().nonnegative(),
        tableResults: z.array(
            z
                .object({
                    sourceDatabase: z.string(),
                    targetDatabase: z.string(),
                    table: z.string(),
                    status: z.enum(['success', 'failed']),
                    rowsMigrated: z.number().int().nonnegative(),
                    error: z.string().nullable(),
                })
                .strict(),
        ),
        durationMs: z.number().int().nonnegative(),
        error: z.string().nullable(),
    })
    .strict();

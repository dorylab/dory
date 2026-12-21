import { defineWebAction } from '../../define-web-action';
import { readConnection } from '../../policies';
import { executeMigration } from '@/lib/migration/service';

import { migrationExecuteInputSchema, migrationResultSchema } from './shared';

export const migrationExecuteAction = defineWebAction({
    id: 'migration.execute',
    domain: 'migration',
    kind: 'command',
    risk: 'write',
    inputSchema: migrationExecuteInputSchema,
    outputSchema: migrationResultSchema,
    permissions: readConnection,
    scopes: ['query:write'],
    actors: ['user'],
    requiresConfirmation: false,
    audit: {
        sourceByActor: {
            user: 'user_database_migration',
        },
        allowInputFields: ['source', 'target', 'scope', 'databases', 'tables', 'includeSchema', 'includeData', 'dropExisting', 'batchSize'],
        inputSummary: input => ({
            sourceConnectionId: input.source.connectionId,
            targetConnectionId: input.target.connectionId,
            scope: input.scope,
            databases: input.databases ?? [],
            tableCount: input.tables?.length ?? 0,
            includeSchema: input.includeSchema,
            includeData: input.includeData,
            dropExisting: input.dropExisting,
        }),
        outputSummary: output => ({
            success: output.success,
            databasesProcessed: output.databasesProcessed,
            tablesProcessed: output.tablesProcessed,
            tablesSucceeded: output.tablesSucceeded,
            tablesFailed: output.tablesFailed,
            rowsMigrated: output.rowsMigrated,
        }),
    },
    handler: async (ctx, input) => executeMigration(ctx.userId, ctx.organizationId, input),
});

import { ActionError } from '@dory/actions';
import { compileWorkWrites, executeWorkStep, workWriteInput } from '@dory/drivers/work-writes';
import { newEntityId } from '@dory/shared/id';
import { ensureConnectionPoolForUser } from '@/lib/connection/utils';
import { runWithSqlAudit } from '@/lib/server/sql-audit';
import { verifiedWriteDatabases } from '@/lib/connection/work-write-target';
import { defineWebAction } from '../../define-web-action';
import { readConnection, readData, writeWork } from '../../policies';
import { unknownOutputSchema } from '../../schemas';
import { allowedSources } from '../../source-access';

export const queryChangeAction = defineWebAction({
    id: 'query.change',
    domain: 'query',
    kind: 'command',
    risk: 'write',
    actors: ['agent', 'mcp'],
    permissions: [...readConnection, ...readData, ...writeWork, { resource: 'sql', action: 'read' }, { resource: 'sql', action: 'write' }],
    scopes: ['query:write', 'connections:read'],
    requiresConfirmation: true,
    inputSchema: workWriteInput.describe(
        'Apply a single ordered batch of structured database changes to one existing writable database. No raw SQL. Earlier steps may remain committed if a step fails.',
    ),
    outputSchema: unknownOutputSchema,
    handler: async (ctx, input) => {
        // A bound bridge must never fall through to client-approved, standalone execution.
        if (ctx.services.agentTurn || ctx.actor.type !== 'mcp') {
            if (!ctx.services.workWrite) throw new ActionError('ACTION_FORBIDDEN', 'No database write authorization for this turn.');
            return ctx.services.workWrite(input);
        }
        const { connectionId, database } = input;
        const allowed = allowedSources(ctx, 'write');
        const policy = await ctx.services.db.chat.writes.policy(ctx.organizationId);
        if (!policy.writable || (allowed && !allowed.includes(connectionId)))
            throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'AI database writes are disabled for this target.');
        const { entry, identity } = await ensureConnectionPoolForUser(ctx.userId, ctx.organizationId, connectionId);
        const driver = entry.instance;
        const { databases, snapshot } = await verifiedWriteDatabases(driver, connectionId, [database]);
        if (!databases.includes(database) || identity.enabled === false || identity.status === 'disabled') {
            throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'No verified writable database for this identity.');
        }
        const statements = await compileWorkWrites(driver, input);
        const steps = [];
        for (const [index, step] of statements.entries()) {
            const current = await ctx.services.db.chat.writes.policy(ctx.organizationId);
            if (current.revision !== policy.revision || !current.writable || ctx.signal?.aborted) {
                return { status: 'stopped', steps, instruction: 'Access changed. Check earlier changes before continuing.' };
            }
            const queryId = newEntityId();
            try {
                const result = await runWithSqlAudit(
                    {
                        organizationId: ctx.organizationId,
                        userId: ctx.userId,
                        connectionId,
                        identityId: snapshot.identityId,
                        source: 'mcp_sql_runner',
                        databaseName: database,
                        queryId,
                        extraJson: { workWriteBatchId: ctx.actionRunId, statementIndex: index },
                    },
                    () => executeWorkStep(driver, database, step, queryId),
                );
                steps.push({ kind: step.kind, table: step.table, ...result });
            } catch {
                return { status: 'unverified', steps, failedIndex: index, instruction: 'Do not retry. Verify the target and prior changes.' };
            }
        }
        return { status: 'success', steps };
    },
});

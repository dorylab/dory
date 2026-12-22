import { ActionError } from '@dory/actions';
import { MYSQL_EXPLAIN_COLUMNS, MYSQL_EXPLAIN_TABLE_MAX_BYTES, MYSQL_EXPLAIN_TABLE_MAX_ROWS, QueryPlanError, QUERY_PLAN_KINDS } from '@dory/drivers/types';
import { z } from 'zod';

import { ensureConnectionPoolForUser } from '@/lib/connection/utils';
import { ExplainInputError, prepareMySqlExplain } from '@/lib/server/mysql-explain-safety';

import { defineWebAction } from '../../define-web-action';
import { readConnection, readData } from '../../policies';

const inputSchema = z
    .object({
        connectionId: z.string().min(1).max(200),
        identityId: z.string().min(1).max(200).optional(),
        database: z.string().min(1).max(64).optional(),
        sql: z.string().min(1).max(16_384),
        cursor: z.number().int().nonnegative().max(16_384).optional(),
        format: z.enum(['json', 'traditional']).optional(),
    })
    .strict()
    .refine(input => input.cursor === undefined || input.cursor <= input.sql.length);
const jsonOutputSchema = z.object({
    rawJson: z.string().max(256 * 1024),
    truncated: z.boolean(),
    nodes: z
        .array(
            z.object({
                id: z.string(),
                parentId: z.string().nullable(),
                kind: z.enum(QUERY_PLAN_KINDS),
                operation: z.string(),
                table: z.string().optional(),
                access: z.string().optional(),
                index: z.string().optional(),
                possibleIndexes: z.array(z.string()).optional(),
                rowsExamined: z.number().optional(),
                rowsProduced: z.number().optional(),
                filtered: z.number().optional(),
                cost: z.number().optional(),
                temporary: z.boolean().optional(),
                filesort: z.boolean().optional(),
            }),
        )
        .max(300),
});
const tableOutputSchema = z.strictObject({
    rows: z.array(z.array(z.union([z.string().max(MYSQL_EXPLAIN_TABLE_MAX_BYTES), z.number(), z.null()])).length(MYSQL_EXPLAIN_COLUMNS.length)).max(MYSQL_EXPLAIN_TABLE_MAX_ROWS),
    truncated: z.boolean(),
});
const outputSchema = z.union([jsonOutputSchema, tableOutputSchema]);

const active = new Set<string>();
function failed(reason: string, status = 400) {
    return new ActionError(status === 400 ? 'ACTION_INPUT_INVALID' : 'ACTION_EXECUTION_FAILED', 'Unable to generate the execution plan.', { status, details: { reason } });
}

export const queryExplainAction = defineWebAction({
    id: 'query.explain',
    domain: 'query',
    kind: 'query',
    risk: 'read',
    inputSchema,
    outputSchema,
    permissions: [...readConnection, ...readData, { resource: 'sql', action: 'read' }],
    scopes: ['query:read'],
    actors: ['user'],
    desktopAuth: 'local-workspace',
    audit: {
        sourceByActor: { user: 'user_sql_explain' },
        inputSummary: raw => {
            const parsed = inputSchema.safeParse(raw);
            if (!parsed.success) return null;
            const { connectionId, identityId, database, sql, format = 'json' } = parsed.data;
            return { connectionId, identityId, database, format, sqlLength: sql.length };
        },
        outputSummary: result =>
            'rows' in result ? { rowCount: result.rows.length, truncated: result.truncated } : { nodeCount: result.nodes.length, truncated: result.truncated },
    },
    handler: async (ctx, input) => {
        const key = JSON.stringify([ctx.organizationId, ctx.userId]);
        if (active.has(key) || active.size >= 4) throw failed('Busy', 429);
        active.add(key);
        const signal = ctx.services.req?.signal ?? new AbortController().signal;
        try {
            signal.throwIfAborted();
            const planned = prepareMySqlExplain(input.sql, input.cursor);
            const record = await ctx.services.db.connections.getById(ctx.organizationId, input.connectionId);
            if (record?.connection.type !== 'mysql') throw failed('UnsupportedServer');
            const enabled = record.identities.filter(identity => identity.enabled !== false && identity.status !== 'disabled');
            const identity = input.identityId ? enabled.find(item => item.id === input.identityId) : (enabled.find(item => item.isDefault) ?? enabled[0]);
            if (!identity?.id) throw failed('IdentityUnavailable');
            const { entry, identity: resolved } = await ensureConnectionPoolForUser(ctx.userId, ctx.organizationId, input.connectionId, identity.id);
            if (resolved.id !== identity.id || resolved.enabled === false || resolved.status === 'disabled') throw failed('IdentityUnavailable');
            const capability = entry.instance.capabilities.queryPlan;
            if (!capability) throw failed('UnsupportedServer');
            const request = { ...planned, database: input.database, signal };
            return await (input.format === 'traditional' ? capability.explainTable(request) : capability.explain(request));
        } catch (error) {
            if (signal.aborted) throw failed('Canceled', 499);
            if (error instanceof ActionError) throw error;
            if (error instanceof ExplainInputError || error instanceof QueryPlanError) throw failed(error.reason, error.reason === 'Timeout' ? 408 : 400);
            throw failed('Failed');
        } finally {
            active.delete(key);
        }
    },
});

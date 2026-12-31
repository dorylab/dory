import type { ActionContext } from '@dory/actions';
import type { SqlHandoffHistoryEntry, SqlHandoffPreview, SqlHandoffRun } from '@dory/shared/types/sql-handoff';
import { buildResultSetPreview } from '@dory/resultset';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { z } from 'zod';
import { runReadonlySqlOperation } from '@/lib/ai/tools/dory-tool-operations';
import { memoryFeatures } from '@/lib/server/knowledge-memory/features';
import { detectSqlCorrection, suggestSqlCorrection } from '@/lib/server/knowledge-memory/sql-correction';
import { editTabId, getSqlHandoff, listSqlHandoffHistory, originalForEdit, prepareSqlHandoff, prepareSqlHandoffSchema } from '@/lib/server/sql-handoff';
import { defineWebAction } from '../../define-web-action';
import { actionOperationContext } from '../../operation-context';
import { readArtifact, readConnection, writeWork } from '../../policies';
import { allowedSources } from '../../source-access';
import type { WebActionServices } from '../../types';

type Context = ActionContext<WebActionServices>;
const user = (ctx: Context) => ({ organizationId: ctx.organizationId, userId: ctx.userId });
const id = z.string().min(1).max(512);
const common = {
    domain: 'work',
    actors: ['user'],
    scopes: ['query:read'],
    permissions: [...readConnection, ...readArtifact, ...writeWork, { resource: 'sql', action: 'read' }],
    audit: { allowInputFields: ['workId', 'chatId'] },
} satisfies Pick<Parameters<typeof defineWebAction>[0], 'domain' | 'actors' | 'scopes' | 'permissions' | 'audit'>;

function checkAccess(ctx: Context, connectionId: string, report: boolean) {
    const allowed = allowedSources(ctx);
    if ((report && !ctx.access.permissions.report?.read) || (allowed && !allowed.includes(connectionId))) throw new DatabaseError('SQL_HANDOFF_FORBIDDEN', 403);
}
const statement = z
    .object({ setIndex: z.number().int(), sessionId: id, sqlText: z.string(), limited: z.boolean(), rowCount: z.number(), status: z.literal('success') })
    .passthrough();

async function suggestCorrection(ctx: Context, source: Awaited<ReturnType<typeof originalForEdit>>, sql: string) {
    if (
        !memoryFeatures.sql ||
        source.scope.knowledgeMode === 'none' ||
        !ctx.services.req ||
        ctx.runtime === 'headless' ||
        ctx.actor.type !== 'user' ||
        ctx.actor.id !== ctx.userId ||
        !ctx.access.isMember ||
        !ctx.access.permissions.data?.read
    )
        return null;
    const { connectionId, database } = source.pointer;
    const db = ctx.services.db;
    const dialect = (await db.connections.getById(ctx.organizationId, connectionId))?.connection.type;
    if (!dialect) return null;
    const correction = await detectSqlCorrection({ connectionId, database, dialect }, source.pointer.sql, sql);
    const allowed = ctx.access.permissions.knowledge?.read ? allowedSources(ctx) : [];
    return correction && source.sourceMessageId ? suggestSqlCorrection(db, user(ctx), correction, ctx.locale, source.scope, allowed, 'handoff:' + source.sourceMessageId) : null;
}
const run = defineWebAction({
    ...common,
    id: 'work.runHandoffSql',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: z.object({
        workId: id,
        chatId: id,
        sourceMessageId: id.optional(),
        sourceArtifactId: id,
        sql: z.string().trim().min(1).max(100000),
        partialSelection: z.boolean().optional(),
    }),
    outputSchema: z.custom<SqlHandoffRun>(),
    handler: async (ctx, input) => {
        const source = await originalForEdit(ctx.services.db, user(ctx), input);
        const { connectionId, database } = source.pointer;
        checkAccess(ctx, connectionId, false);
        // Use exactly the original source, never a currently focused connection in a different tab.
        const output = await runReadonlySqlOperation(actionOperationContext(ctx, 'user_sql_console'), {
            connectionId,
            database,
            sql: input.sql,
            limit: 1000,
            source: 'user',
        });
        const queryResultSets = z.array(statement).min(1).parse(output.queryResultSets);
        const tabId = editTabId(source.pointer);
        const saved = await ctx.services.db.works.saveSqlSnapshot(input.workId, { ...output, session: { ...output.session, tabId }, queryResultSets });
        // The private candidate has a separate store. Never append it to the result snapshot.
        const memorySuggestion =
            queryResultSets.length === 1 && !input.partialSelection && !ctx.signal?.aborted
                ? await suggestCorrection(ctx, source, queryResultSets[0].sqlText).catch(() => null)
                : null;
        return {
            memorySuggestion,
            original: source.pointer,
            sourceMessageId: source.sourceMessageId!,
            results: queryResultSets.map((set, index) => {
                // Match the saved artifact's size cap and JSON conversion (e.g. bigint counts).
                const preview = buildResultSetPreview({ columns: [], rows: output.results[index], rowCount: set.rowCount });
                return {
                    pointer: {
                        tabId,
                        connectionId,
                        database,
                        sessionId: set.sessionId,
                        setIndex: set.setIndex,
                        resultSetId: saved[index].resultSetId,
                        sql: set.sqlText,
                        rowCount: set.rowCount,
                    },
                    limited: set.limited || preview.truncated,
                    preview: preview.rows.slice(0, 10),
                };
            }),
        };
    },
});
const prepare = defineWebAction({
    ...common,
    id: 'work.prepareSqlHandoff',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: prepareSqlHandoffSchema,
    outputSchema: z.custom<SqlHandoffPreview>(),
    handler: async (ctx, input) => {
        for (const item of input.items) checkAccess(ctx, item.result.connectionId, input.source === 'report');
        return prepareSqlHandoff(ctx.services.db, user(ctx), input);
    },
});
const get = defineWebAction({
    ...common,
    id: 'work.getSqlHandoff',
    kind: 'query',
    risk: 'read',
    inputSchema: z.object({ chatId: id, handoffId: id }),
    outputSchema: z.custom<SqlHandoffPreview>(),
    handler: async (ctx, input) => {
        const preview = await getSqlHandoff(ctx.services.db, user(ctx), input.handoffId, input.chatId);
        for (const item of preview.evidence.items) checkAccess(ctx, item.result.connectionId, preview.evidence.source === 'report');
        return preview;
    },
});
const history = defineWebAction({
    ...common,
    id: 'work.listSqlHandoffHistory',
    kind: 'query',
    risk: 'read',
    permissions: [...readConnection, ...readArtifact, { resource: 'work', action: 'read' }, { resource: 'sql', action: 'read' }],
    inputSchema: z.object({ chatId: id, messageIds: z.array(id).min(1).max(50) }).strict(),
    outputSchema: z.array(z.custom<SqlHandoffHistoryEntry>()),
    handler: (ctx, input) => listSqlHandoffHistory(ctx.services.db, user(ctx), input, ctx.access, allowedSources(ctx)),
});
export const sqlHandoffActions = [run, prepare, get, history];

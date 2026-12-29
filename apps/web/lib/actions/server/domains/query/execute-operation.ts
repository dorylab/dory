import { resolveConnectionId } from '../../operation-context';
import { allowedSources } from '../../source-access';
import { randomUUID } from 'node:crypto';
import { ActionError, type ActionContext } from '@dory/actions';
import { serializableColumns, type DataStream } from '@dory/data-plane';
import type { BaseConnection } from '@dory/drivers/core';
import type { DriverType } from '@dory/drivers/types';
import { newEntityId } from '@dory/shared/id';
import type { QuerySource } from '@dory/shared/types/audit';
import { enforceSelectLimit, type SelectLimitDialect } from '@dory/shared/utils/enforce-select-limit';
import { buildSqlFallbackName } from '@dory/shared/utils/sql-name';

import { ensureConnectionPoolForUser } from '@/lib/connection/utils';
import { logDeniedSqlAudit, runWithSqlAudit } from '@/lib/server/sql-audit';
import { createSqlNamer } from '@/lib/server/sql-naming';
import { getReadonlySqlStatements } from '@/lib/server/mcp/sql-safety';
import { getProductionReadonlySqlStatements, isProductionEnvironment, productionWriteError, PRODUCTION_WRITE_BLOCKED_REASON } from '@/lib/server/production-guard';
import { splitSqlStatements } from '@/lib/server/sql-splitter';

import type { WebActionServices } from '../../types';

export const MAX_ACTION_STATEMENTS = 100;
const DEFAULT_RESULT_PREVIEW_ROWS = 1_000;
const LEADING_COMMENTS_REGEX = /^\s*(?:(?:--[^\n]*\n)|(?:#[^\n]*\n)|(?:\/\*[\s\S]*?\*\/\s*))*/;

type PersistableResultSet = Record<string, unknown> & {
    sessionId: string;
    setIndex: number;
    sqlText: string;
    status: 'success' | 'error' | string;
};

export type QueryExecuteInput = {
    connectionId?: string | null;
    identityId?: string | null;
    database?: string | null;
    schema?: string | null;
    sql: string;
    stopOnError?: boolean | null;
    sessionId?: string | null;
    tabId?: string | null;
    workId?: string | null;
    agentRunId?: string | null;
    source?: string | null;
    refId?: string | null;
    limit?: number | null;
};

export type QueryExecutePayload = {
    session: Record<string, unknown>;
    queryResultSets: Array<Record<string, unknown>>;
    results: unknown[][];
    meta: Record<string, unknown>;
};

export type QueryExecutionStreamEvent =
    | { type: 'session-started'; payload: QueryExecutePayload }
    | { type: 'result-started'; payload: QueryExecutePayload }
    | {
          type: 'result-progress';
          payload: {
              sessionId: string;
              setIndex: number;
              rowsWritten: number;
              previewRowCount: number;
              elapsedMs: number;
          };
      }
    | { type: 'result-completed'; payload: QueryExecutePayload }
    | { type: 'session-finished'; payload: QueryExecutePayload };

type QueryExecutionEventSink = (event: QueryExecutionStreamEvent) => Promise<void> | void;
function preciseDateNow(): Date {
    return new Date(performance.timeOrigin + performance.now());
}

export function parseSqlOp(s: string): string {
    const first = s.trim().split(/\s+/)[0]?.toUpperCase() || 'SQL';
    if (['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE'].includes(first)) return first;
    if (['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'RENAME'].includes(first)) return 'DDL';
    if (['BEGIN', 'START', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'].includes(first)) return 'TXN';
    return first;
}

function errorField(error: unknown, field: string): unknown {
    return error && typeof error === 'object' && field in error ? (error as Record<string, unknown>)[field] : undefined;
}

function errorMessage(error: unknown) {
    const message = errorField(error, 'message');
    return String(typeof message === 'string' && message ? message : error);
}

function getAffectedRows(rows: unknown) {
    if (!Array.isArray(rows) && rows && typeof rows === 'object' && 'affectedRows' in rows) {
        const affectedRows = (rows as { affectedRows?: unknown }).affectedRows;
        return typeof affectedRows === 'number' ? affectedRows : null;
    }
    return null;
}

function isStreamableResultStatement(sql: string) {
    return /^\s*(select|with|from|show|describe|explain|pragma)\b/i.test(sql);
}

function getSelectLimitDialect(driverType: DriverType): SelectLimitDialect {
    if (driverType === 'sqlserver' || driverType === 'oracle') return driverType;
    return 'default';
}

function applyLimitToStatement(statement: string, limit: number | null | undefined, dialect: SelectLimitDialect) {
    if (!limit || !Number.isFinite(limit) || limit <= 0) return statement;
    const normalizedLimit = Math.floor(limit);

    const match = statement.match(LEADING_COMMENTS_REGEX);
    const prefix = match?.[0] ?? '';
    const body = statement.slice(prefix.length);
    const trimmedBody = body.trim();
    if (!trimmedBody) return statement;

    const limited = enforceSelectLimit(trimmedBody, normalizedLimit, dialect);
    return limited === trimmedBody ? statement : `${prefix}${limited}`;
}

function supportsStreamingResultSets(connection: BaseConnection) {
    return Boolean(connection.capabilities.dataReader);
}

function toResultSetColumns(stream: DataStream) {
    return serializableColumns(stream.schema).map(column => ({
        name: column.name,
        displayName: column.displayName,
        databaseType: column.databaseType ?? column.type,
        logicalType: column.logicalType ?? ('unknown' as const),
        nullable: column.nullable,
    }));
}

function instrumentDataStream(
    stream: DataStream,
    options: {
        signal?: AbortSignal;
        onEvent?: QueryExecutionEventSink;
        sessionId: string;
        setIndex: number;
        startedAt: number;
    },
): DataStream {
    return {
        schema: stream.schema,
        metadata: stream.metadata,
        rowCount: stream.rowCount,
        batches: () => {
            const batches = stream.batches();
            return (async function* () {
                let observedRows = 0;
                let lastProgressAt = 0;
                for await (const batch of batches) {
                    if (options.signal?.aborted) {
                        throw Object.assign(new Error('Query canceled'), { name: 'AbortError', code: 'ABORT_ERR' });
                    }
                    observedRows += batch.numRows;
                    const now = performance.now();
                    if (observedRows > 0 && now - lastProgressAt > 500) {
                        lastProgressAt = now;
                        await options.onEvent?.({
                            type: 'result-progress',
                            payload: {
                                sessionId: options.sessionId,
                                setIndex: options.setIndex,
                                rowsWritten: observedRows,
                                previewRowCount: Math.min(observedRows, DEFAULT_RESULT_PREVIEW_ROWS),
                                elapsedMs: Math.max(0, Math.round(now - options.startedAt)),
                            },
                        });
                    }
                    yield batch;
                }
            })();
        },
        close: () => stream.close(),
    };
}

function buildPayload(input: {
    sessionId: string;
    userId: string;
    tabId?: string | null;
    connectionId: string;
    database?: string | null;
    sqlText: string;
    status: 'running' | 'success' | 'error';
    errorMessage?: string | null;
    startedAt: number;
    finishedAt?: number | null;
    durationMs?: number | null;
    resultSetCount: number;
    stopOnError: boolean;
    source?: string | null;
    queryResultSets: Array<Record<string, unknown>>;
    results: unknown[][];
    plannedResultSets: Array<{ setIndex: number; sqlText: string }>;
    refId: string;
}) {
    return {
        session: {
            sessionId: input.sessionId,
            userId: input.userId,
            tabId: input.tabId ?? null,
            connectionId: input.connectionId,
            database: input.database ?? null,
            sqlText: input.sqlText,
            status: input.status,
            errorMessage: input.errorMessage ?? null,
            startedAt: input.startedAt,
            finishedAt: input.finishedAt ?? null,
            durationMs: input.durationMs ?? null,
            resultSetCount: input.resultSetCount,
            stopOnError: input.stopOnError,
            source: input.source ?? null,
        },
        queryResultSets: input.queryResultSets,
        results: input.results,
        meta: {
            refId: input.refId,
            durationMs: input.durationMs ?? 0,
            totalSets: input.plannedResultSets.length,
            plannedResultSets: input.plannedResultSets,
            stopOnError: input.stopOnError,
            resultStorage: 'artifact',
            previewRows: DEFAULT_RESULT_PREVIEW_ROWS,
        },
    };
}

function queryAuditSource(ctx: ActionContext<WebActionServices>, source?: string | null): QuerySource {
    if (isQuerySource(ctx.auditSource)) return ctx.auditSource;
    if (ctx.actor.type === 'mcp') return 'mcp_sql_runner';
    if (ctx.actor.type === 'automation') return source === 'ai' ? 'automation_ai_sql' : 'automation_sql';
    if (ctx.actor.type === 'agent') return 'ai_sql_runner';
    return 'user_sql_console';
}

function isQuerySource(value?: string | null): value is QuerySource {
    return (
        value === 'console' ||
        value === 'chatbot' ||
        value === 'api' ||
        value === 'task' ||
        value === 'user_sql_console' ||
        value === 'user_table_preview' ||
        value === 'dory_schema_metadata' ||
        value === 'dory_monitoring' ||
        value === 'ai_sql_runner' ||
        value === 'ai_table_preview' ||
        value === 'ai_schema_metadata' ||
        value === 'ai_analysis' ||
        value === 'automation_sql' ||
        value === 'automation_ai_sql' ||
        value === 'automation_schema_metadata' ||
        value === 'mcp_sql_runner' ||
        value === 'mcp_table_preview' ||
        value === 'mcp_schema_metadata' ||
        value === 'mcp_monitoring' ||
        value === 'mcp_analysis'
    );
}

async function executeOne(
    connection: BaseConnection,
    statement: string,
    context: { database?: string | null; schema?: string | null; locale?: string | null },
    options?: { queryId?: string; statementIndex?: number },
) {
    const startedAt = preciseDateNow();
    const perfStart = performance.now();

    try {
        const result = await connection.queryWithContext(statement, {
            database: context.database ?? undefined,
            schema: context.schema ?? undefined,
            queryId: options?.queryId,
            statementIndex: options?.statementIndex,
        });
        const rows = result.rows ?? [];
        const finishedAt = preciseDateNow();
        const durationMs = performance.now() - perfStart;
        const isArrayRows = Array.isArray(rows);
        const affectedRows = getAffectedRows(rows);
        const rowCount = result.rowCount ?? (isArrayRows ? rows.length : affectedRows != null ? 1 : 0);

        return {
            ok: true as const,
            resultRows: isArrayRows ? rows : affectedRows != null ? [{ ok: true, affectedRows }] : [],
            qrs: {
                sqlText: statement,
                sqlOp: parseSqlOp(statement),
                title: buildSqlFallbackName(statement, context.locale),
                namingSource: 'rule',
                columns: result.columns ?? null,
                rowCount,
                limited: result.limited ?? false,
                limit: result.limit ?? null,
                affectedRows,
                status: 'success' as const,
                errorMessage: null,
                errorCode: null,
                errorSqlState: null,
                errorMeta: null,
                warnings: null,
                startedAt,
                finishedAt,
                durationMs: Math.round(durationMs),
            },
        };
    } catch (err: unknown) {
        const finishedAt = preciseDateNow();
        const durationMs = performance.now() - perfStart;
        const message = errorMessage(err);
        return {
            ok: false as const,
            resultRows: [{ error: message, code: errorField(err, 'code'), sql: statement }],
            qrs: {
                sqlText: statement,
                sqlOp: parseSqlOp(statement),
                title: buildSqlFallbackName(statement, context.locale),
                namingSource: 'rule',
                columns: null,
                rowCount: 0,
                affectedRows: null,
                status: 'error' as const,
                errorMessage: message,
                errorCode: errorField(err, 'code') ?? null,
                errorSqlState: errorField(err, 'sqlState') ?? errorField(err, 'sqlstate') ?? null,
                errorMeta: err
                    ? {
                          errno: errorField(err, 'errno') ?? null,
                          name: errorField(err, 'name') ?? null,
                      }
                    : null,
                warnings: null,
                startedAt,
                finishedAt,
                durationMs: Math.round(durationMs),
            },
        };
    }
}

async function executeOneStream(
    connection: BaseConnection,
    statement: string,
    context: { database?: string | null; schema?: string | null; locale?: string | null },
    options?: { queryId?: string; statementIndex?: number; signal?: AbortSignal },
) {
    const startedAt = preciseDateNow();
    const perfStart = performance.now();

    try {
        const result = await connection.readQuery(
            {
                sql: statement,
                context: {
                    database: context.database ?? undefined,
                    schema: context.schema ?? undefined,
                    queryId: options?.queryId,
                    statementIndex: options?.statementIndex,
                },
            },
            { signal: options?.signal },
        );
        const finishedAt = preciseDateNow();
        const durationMs = performance.now() - perfStart;

        return {
            ok: true as const,
            resultStream: result,
            qrs: {
                sqlText: statement,
                sqlOp: parseSqlOp(statement),
                title: buildSqlFallbackName(statement, context.locale),
                namingSource: 'rule',
                columns: toResultSetColumns(result),
                rowCount: result.rowCount ?? null,
                limited: Boolean(result.metadata.limited),
                limit: typeof result.metadata.limit === 'number' ? result.metadata.limit : null,
                affectedRows: null,
                status: 'success' as const,
                errorMessage: null,
                errorCode: null,
                errorSqlState: null,
                errorMeta: null,
                warnings: null,
                startedAt,
                finishedAt,
                durationMs: Math.round(durationMs),
            },
        };
    } catch (err: unknown) {
        const finishedAt = preciseDateNow();
        const durationMs = performance.now() - perfStart;
        const message = errorMessage(err);
        return {
            ok: false as const,
            resultRows: [{ error: message, code: errorField(err, 'code'), sql: statement }],
            qrs: {
                sqlText: statement,
                sqlOp: parseSqlOp(statement),
                title: buildSqlFallbackName(statement, context.locale),
                namingSource: 'rule',
                columns: null,
                rowCount: 0,
                affectedRows: null,
                status: 'error' as const,
                errorMessage: message,
                errorCode: errorField(err, 'code') ?? null,
                errorSqlState: errorField(err, 'sqlState') ?? errorField(err, 'sqlstate') ?? null,
                errorMeta: err
                    ? {
                          errno: errorField(err, 'errno') ?? null,
                          name: errorField(err, 'name') ?? null,
                      }
                    : null,
                warnings: null,
                startedAt,
                finishedAt,
                durationMs: Math.round(durationMs),
            },
        };
    }
}

export async function executeSqlAction(ctx: ActionContext<WebActionServices>, input: QueryExecuteInput) {
    return runSqlExecution(ctx, input);
}

export async function executeSqlActionStream(ctx: ActionContext<WebActionServices>, input: QueryExecuteInput, options: { signal?: AbortSignal; onEvent: QueryExecutionEventSink }) {
    return runSqlExecution(ctx, input, options);
}

async function runSqlExecution(
    ctx: ActionContext<WebActionServices>,
    input: QueryExecuteInput,
    options?: {
        signal?: AbortSignal;
        onEvent?: QueryExecutionEventSink;
    },
) {
    const connectionId = resolveConnectionId(ctx, input);

    const namer = createSqlNamer(ctx, input.database);
    const stopOnError = input.stopOnError ?? false;
    const sessionId = input.sessionId || randomUUID();
    const auditSource = queryAuditSource(ctx, input.source);
    const refId = input.refId || randomUUID();
    const [{ entry }, connectionRecord] = await Promise.all([
        ensureConnectionPoolForUser(ctx.userId, ctx.organizationId, connectionId, input.identityId ?? null),
        ctx.services.db.connections.getById(ctx.organizationId, connectionId),
    ]);
    const sourceConnectionType = entry.instance.config.type;
    const limitDialect = getSelectLimitDialect(sourceConnectionType);
    if (!ctx.access.permissions.sql?.write && !ctx.access.permissions.sql?.read) throw new Error('SQL execution denied.');
    const production = isProductionEnvironment(connectionRecord?.connection.environment);
    const writable = allowedSources(ctx, 'write');
    const canWrite = !production && ctx.access.permissions.sql.write && (!writable || writable.includes(connectionId));
    if (!canWrite && !ctx.access.permissions.sql.read) throw new Error('SQL execution denied.');
    let originalStatements: string[];
    let productionBlocked = false;
    if (production) {
        try {
            originalStatements = await getProductionReadonlySqlStatements(input.sql, sourceConnectionType);
        } catch (error) {
            if (!(error instanceof ActionError && (error.details as { reason?: string } | undefined)?.reason === PRODUCTION_WRITE_BLOCKED_REASON)) {
                throw error;
            }
            // Surface the guard as an error result set so the console shows a clear
            // production read-only alert instead of an empty "no results" pane.
            productionBlocked = true;
            originalStatements = (await splitSqlStatements(input.sql, sourceConnectionType)).filter(statement => !!statement.trim());
        }
    } else if (canWrite) {
        originalStatements = (await splitSqlStatements(input.sql, sourceConnectionType)).filter(statement => !!statement.trim());
    } else {
        originalStatements = await getReadonlySqlStatements(input.sql, sourceConnectionType);
    }
    const statements = originalStatements.map(statement => applyLimitToStatement(statement, input.limit, limitDialect));

    if (!statements.length) {
        const now = Math.round(performance.timeOrigin + performance.now());
        return {
            session: {
                sessionId,
                userId: ctx.userId,
                tabId: input.tabId ?? null,
                connectionId,
                database: input.database ?? null,
                sqlText: input.sql,
                status: 'success',
                errorMessage: null,
                startedAt: now,
                finishedAt: now,
                durationMs: 0,
                resultSetCount: 0,
                stopOnError,
                source: input.source ?? null,
            },
            queryResultSets: [],
            results: [],
            meta: {
                refId,
                durationMs: 0,
                totalSets: 0,
                plannedResultSets: [],
                stopOnError,
            },
        };
    }

    if (statements.length > MAX_ACTION_STATEMENTS) {
        throw new Error(`Too many statements (${statements.length}). Maximum is ${MAX_ACTION_STATEMENTS}.`);
    }

    const sourceDatabaseName = input.database ?? entry.instance.config.database ?? null;
    await namer.tab(input.tabId, connectionId, input.workId);

    return runWithSqlAudit(
        {
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            source: auditSource,
            connectionId,
            identityId: input.identityId ?? null,
            databaseName: input.database ?? null,
            tabId: input.tabId ?? null,
            queryId: sessionId,
            extraJson: {
                actionId: 'query.execute',
                actorType: ctx.actor.type,
                statementCount: statements.length,
                actionRunId: ctx.actionRunId ?? null,
                requestId: ctx.requestId ?? null,
            },
        },
        async () => {
            const sessT0 = performance.now();
            const overallStartedAt = Math.round(performance.timeOrigin + sessT0);
            const queryResultSets: Array<Record<string, unknown>> = [];
            const results: unknown[][] = [];
            const plannedResultSets = statements.map((sqlText, setIndex) => ({
                setIndex,
                sqlText,
            }));
            let hitError = false;
            let firstErrorMsg: string | null = null;
            await options?.onEvent?.({
                type: 'session-started',
                payload: buildPayload({
                    sessionId,
                    userId: ctx.userId,
                    tabId: input.tabId ?? null,
                    connectionId,
                    database: input.database ?? null,
                    sqlText: input.sql,
                    status: 'running',
                    startedAt: overallStartedAt,
                    resultSetCount: 0,
                    stopOnError,
                    source: input.source ?? null,
                    queryResultSets: [],
                    results: [],
                    plannedResultSets,
                    refId,
                }),
            });

            for (let i = 0; i < statements.length; i += 1) {
                if (options?.signal?.aborted) {
                    throw Object.assign(new Error('Query canceled'), { name: 'AbortError', code: 'ABORT_ERR' });
                }

                const statement = statements[i]!;
                const useStreaming = supportsStreamingResultSets(entry.instance) && isStreamableResultStatement(statement);

                await options?.onEvent?.({
                    type: 'result-started',
                    payload: buildPayload({
                        sessionId,
                        userId: ctx.userId,
                        tabId: input.tabId ?? null,
                        connectionId,
                        database: input.database ?? null,
                        sqlText: input.sql,
                        status: 'running',
                        startedAt: overallStartedAt,
                        resultSetCount: queryResultSets.length,
                        stopOnError,
                        source: input.source ?? null,
                        queryResultSets: queryResultSets.slice(),
                        results: results.slice(),
                        plannedResultSets,
                        refId,
                    }),
                });

                const execOne = productionBlocked
                    ? await (async () => {
                          await logDeniedSqlAudit(
                              {
                                  organizationId: ctx.organizationId,
                                  userId: ctx.userId,
                                  source: auditSource,
                                  connectionId,
                                  identityId: input.identityId ?? null,
                                  databaseName: input.database ?? null,
                                  extraJson: {
                                      actionId: 'query.execute',
                                      reason: PRODUCTION_WRITE_BLOCKED_REASON,
                                      actorType: ctx.actor.type,
                                  },
                              },
                              {
                                  sqlText: statement,
                                  databaseName: input.database ?? null,
                                  queryId: sessionId,
                                  errorMessage: 'Production connection is read-only.',
                              },
                          ).catch(() => {});
                          const message = productionWriteError().message;
                          return {
                              ok: false as const,
                              resultRows: [{ error: message, code: PRODUCTION_WRITE_BLOCKED_REASON, sql: statement }],
                              qrs: {
                                  sqlText: statement,
                                  sqlOp: parseSqlOp(statement),
                                  title: buildSqlFallbackName(statement, ctx.locale),
                                  namingSource: 'rule',
                                  columns: null,
                                  rowCount: 0,
                                  affectedRows: null,
                                  status: 'error' as const,
                                  errorMessage: message,
                                  errorCode: PRODUCTION_WRITE_BLOCKED_REASON,
                                  errorSqlState: null,
                                  errorMeta: null,
                                  warnings: null,
                                  startedAt: preciseDateNow(),
                                  finishedAt: preciseDateNow(),
                                  durationMs: 0,
                              },
                          };
                      })()
                    : useStreaming
                      ? await executeOneStream(
                            entry.instance,
                            statement,
                            { database: input.database, schema: input.schema, locale: ctx.locale },
                            { queryId: sessionId, statementIndex: i, signal: options?.signal },
                        )
                      : await executeOne(
                            entry.instance,
                            statement,
                            { database: input.database, schema: input.schema, locale: ctx.locale },
                            { queryId: sessionId, statementIndex: i },
                        );
                let qrs: Record<string, unknown> = {
                    sessionId,
                    setIndex: i,
                    ...execOne.qrs,
                };
                const publishResult = async (resultSet: Record<string, unknown>, resultRows: unknown[]) => {
                    const existingIndex = queryResultSets.findIndex(item => item.setIndex === i);
                    if (existingIndex >= 0) {
                        queryResultSets[existingIndex] = resultSet;
                        results[existingIndex] = resultRows;
                    } else {
                        queryResultSets.push(resultSet);
                        results.push(resultRows);
                    }

                    await options?.onEvent?.({
                        type: 'result-completed',
                        payload: buildPayload({
                            sessionId,
                            userId: ctx.userId,
                            tabId: input.tabId ?? null,
                            connectionId,
                            database: input.database ?? null,
                            sqlText: input.sql,
                            status: 'running',
                            startedAt: overallStartedAt,
                            resultSetCount: queryResultSets.length,
                            stopOnError,
                            source: input.source ?? null,
                            queryResultSets: queryResultSets.slice(),
                            results: results.slice(),
                            plannedResultSets,
                            refId,
                        }),
                    });
                };
                const publishPersistedResult = async (
                    persistedResult: Awaited<ReturnType<typeof ctx.services.db.resultSets.persistQueryResultSet>>,
                    resultStatus: 'running' | 'success' | 'error' | 'canceled',
                    markStreamFinished: boolean,
                ) => {
                    qrs = {
                        ...qrs,
                        status: resultStatus,
                        resultSetId: persistedResult.resultSetId,
                        dataAvailability: persistedResult.dataAvailability,
                        byteSize: persistedResult.byteSize,
                        artifactStore: persistedResult.artifactStore,
                        storageFormat: persistedResult.storageFormat,
                        sourceConnectionType: persistedResult.sourceConnectionType,
                        sourceDatabaseName: persistedResult.sourceDatabaseName,
                        createdAt: persistedResult.createdAt,
                        expiresAt: persistedResult.expiresAt,
                        previewRowCount: persistedResult.previewRowCount,
                        rowCount: persistedResult.rowCount,
                        columns: persistedResult.schema,
                        warnings: persistedResult.warning ? [persistedResult.warning] : qrs.warnings,
                    };
                    if (stream && markStreamFinished) {
                        const finishedAt = preciseDateNow();
                        const startedAt = qrs.startedAt instanceof Date ? qrs.startedAt : null;
                        qrs = {
                            ...qrs,
                            finishedAt,
                            durationMs: startedAt ? Math.max(0, Math.round(finishedAt.getTime() - startedAt.getTime())) : qrs.durationMs,
                            limited: typeof stream.metadata.limit === 'number' ? persistedResult.rowCount >= stream.metadata.limit : qrs.limited,
                        };
                    }

                    if (resultStatus === 'success') {
                        const naming = await namer.queue(
                            { type: 'artifact', id: `artifact_${persistedResult.resultSetId}`, organizationId: ctx.organizationId },
                            statement,
                            originalStatements[i],
                        );
                        if (naming) qrs = { ...qrs, ...naming };
                    }
                    await publishResult(qrs, persistedResult.previewRows);
                };

                if (!execOne.ok) {
                    await ctx.services.db.resultSets.persistQueryError({
                        organizationId: ctx.organizationId,
                        userId: ctx.userId,
                        connectionId,
                        tabId: input.tabId ?? null,
                        sessionId,
                        sessionSqlText: input.sql,
                        source: input.source ?? null,
                        resultSet: qrs as PersistableResultSet,
                    });
                    await publishResult(qrs, execOne.resultRows);

                    hitError = true;
                    if (!firstErrorMsg) firstErrorMsg = typeof qrs.errorMessage === 'string' ? qrs.errorMessage : null;
                    if (stopOnError) break;
                    continue;
                }

                const stream = (execOne as { resultStream?: DataStream }).resultStream;
                let dataStreamForPersist = stream;
                const streamResultSetId = stream ? `rs_${newEntityId()}` : null;
                const streamQueryRunId = stream ? `qr_${newEntityId()}` : null;
                if (stream && options?.onEvent) {
                    dataStreamForPersist = instrumentDataStream(stream, {
                        signal: options.signal,
                        onEvent: options.onEvent,
                        sessionId,
                        setIndex: i,
                        startedAt: sessT0,
                    });
                }
                let persisted: Awaited<ReturnType<typeof ctx.services.db.resultSets.persistQueryResultSet>>;
                if (stream) {
                    try {
                        persisted = await ctx.services.db.resultSets.persistQueryResultSetStream(
                            {
                                organizationId: ctx.organizationId,
                                userId: ctx.userId,
                                connectionId,
                                sourceConnectionType,
                                sourceDatabaseName,
                                tabId: input.tabId ?? null,
                                workId: input.workId ?? null,
                                agentRunId: input.agentRunId ?? null,
                                sessionId,
                                database: input.database ?? null,
                                sessionSqlText: input.sql,
                                source: input.source ?? null,
                                resultSet: qrs as PersistableResultSet,
                                dataStream: dataStreamForPersist ?? stream,
                                resultSetId: streamResultSetId,
                                queryRunId: streamQueryRunId,
                                previewRows: DEFAULT_RESULT_PREVIEW_ROWS,
                            },
                            {
                                onPreviewPersisted: previewPersisted => publishPersistedResult(previewPersisted, 'running', false),
                            },
                        );
                    } finally {
                        await stream.close?.();
                    }
                } else {
                    persisted = await ctx.services.db.resultSets.persistQueryResultSet({
                        organizationId: ctx.organizationId,
                        userId: ctx.userId,
                        connectionId,
                        sourceConnectionType,
                        sourceDatabaseName,
                        tabId: input.tabId ?? null,
                        workId: input.workId ?? null,
                        agentRunId: input.agentRunId ?? null,
                        sessionId,
                        database: input.database ?? null,
                        sessionSqlText: input.sql,
                        source: input.source ?? null,
                        resultSet: qrs as PersistableResultSet,
                        rows: (execOne as { resultRows: unknown[] }).resultRows,
                        previewRows: DEFAULT_RESULT_PREVIEW_ROWS,
                    });
                }

                await publishPersistedResult(persisted, 'success', Boolean(stream));
            }

            const sessT1 = performance.now();
            const overallDuration = Math.max(0, Math.round(sessT1 - sessT0));
            const overallFinishedAt = Math.max(overallStartedAt, Math.round(performance.timeOrigin + sessT1));
            const status: 'success' | 'error' = hitError ? 'error' : 'success';

            const payload = buildPayload({
                sessionId,
                userId: ctx.userId,
                tabId: input.tabId ?? null,
                connectionId,
                database: input.database ?? null,
                sqlText: input.sql,
                status,
                errorMessage: hitError ? firstErrorMsg : null,
                startedAt: overallStartedAt,
                finishedAt: overallFinishedAt,
                durationMs: overallDuration,
                resultSetCount: queryResultSets.length,
                stopOnError,
                source: input.source ?? null,
                queryResultSets,
                results,
                plannedResultSets,
                refId,
            });
            await options?.onEvent?.({ type: 'session-finished', payload });
            return payload;
        },
    );
}

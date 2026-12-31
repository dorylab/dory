// studio/lib/database/pg/impl/audit/query.ts
import { and, desc, eq, exists, gte, inArray, ilike, isNull, lte, ne, notExists, sql, SQLWrapper } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { MemoryScope } from '@dory/shared/types/knowledge-memory';
import { queryAudit } from '../../schemas/audit';
import { connections } from '../../schemas/connections';
import { queryRuns, resultSets } from '../../schemas/result-sets';
import { getClient } from '../../client';
import type { AuditItem, AuditSearchParams, AuditSearchResult, OverviewFilters, OverviewResponse, QuerySource, QueryStatus } from '@dory/shared/types/audit';
import type { PostgresDBClient } from '@dory/shared';

// Cursor: order by created_at DESC, id DESC
type Cursor = { created_at_ms: number; id: string };
const enc = (c: Cursor) => Buffer.from(`${c.created_at_ms}|${c.id}`).toString('base64');
const dec = (raw?: string | null): Cursor | null => {
    if (!raw) return null;
    try {
        const [ts, id] = Buffer.from(raw, 'base64').toString('utf8').split('|');
        const n = Number(ts);
        if (!Number.isFinite(n)) return null;
        return { created_at_ms: n, id };
    } catch {
        return null;
    }
};

const msToDate = (ms?: number) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms) : undefined);

function parseConnectionOptions(raw: unknown): Record<string, unknown> {
    if (!raw) return {};
    if (typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    }
    return {};
}

function parsePort(value: unknown) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim() !== '') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
}

function parseHostUrl(rawHost: string) {
    try {
        return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(rawHost) ? rawHost : `http://${rawHost}`);
    } catch {
        return null;
    }
}

function getConnectionEndpoint(input: { type?: string | null; host?: string | null; port?: number | null; httpPort?: number | null; options?: unknown }) {
    const rawHost = input.host?.trim();
    if (!rawHost && !input.port && !input.httpPort) return null;

    if (input.type === 'clickhouse') {
        const options = parseConnectionOptions(input.options);
        const parsedUrl = rawHost ? parseHostUrl(rawHost) : null;
        const ssl =
            typeof options.ssl === 'boolean'
                ? options.ssl
                : typeof options.useSSL === 'boolean'
                  ? options.useSSL
                  : typeof options.protocol === 'string'
                    ? options.protocol.toLowerCase().startsWith('https')
                    : parsedUrl?.protocol === 'https:';
        const protocol = ssl ? 'https' : 'http';
        const host = parsedUrl?.hostname || rawHost;
        const port =
            parsePort(input.httpPort) ??
            parsePort(options.httpPort) ??
            (parsedUrl?.port ? Number(parsedUrl.port) : undefined) ??
            (input.port && input.port !== 9000 ? input.port : undefined) ??
            (ssl ? 8443 : 8123);

        if (host && port) return `${protocol}://${host}:${port}`;
        if (host) return `${protocol}://${host}`;
        return `:${port}`;
    }

    if (rawHost && input.port) return `${rawHost}:${input.port}`;
    if (rawHost) return rawHost;
    return `:${input.port ?? input.httpPort}`;
}

export class PgAuditQueryRepository {
    async search(params: AuditSearchParams): Promise<AuditSearchResult> {
        const db = (await getClient()) as PostgresDBClient;
        const limit = Math.min(Math.max(Number(params.limit ?? 50), 1), 200);
        const parsedOffset = Number(params.offset ?? 0);
        const offset = Number.isFinite(parsedOffset) ? Math.max(Math.floor(parsedOffset), 0) : 0;

        const where: SQLWrapper[] = [eq(queryAudit.organizationId, params.organizationId)];

        // Time range (createdAt: timestamp -> Date)
        if (params.from) {
            const d = msToDate(Date.parse(params.from));
            if (d) where.push(gte(queryAudit.createdAt, d));
        }
        if (params.to) {
            const d = msToDate(Date.parse(params.to));
            if (d) where.push(lte(queryAudit.createdAt, d));
        }

        // Multi-select filters
        if (params.sources?.length) where.push(inArray(queryAudit.source, params.sources as QuerySource[]));
        if (params.statuses?.length) where.push(inArray(queryAudit.status, params.statuses as QueryStatus[]));

        // Exact filters (ID/Name should not use like)
        if (params.userId) where.push(eq(queryAudit.userId, params.userId));
        if (params.connectionId) where.push(eq(queryAudit.connectionId, params.connectionId));
        if (params.databaseName) where.push(eq(queryAudit.databaseName, params.databaseName));

        // chatId from jsonb (extra_json->>'chatId' = ?)
        if (params.chatId) {
            where.push(sql`${queryAudit.extraJson} ->> 'chatId' = ${params.chatId}`);
        }

        // SQL snippet search (ilike with wildcards)
        if (params.q?.trim()) {
            const q = `%${params.q.trim()}%`;
            where.push(ilike(queryAudit.sqlText, q));
        }

        // Cursor: strictly less than cursor position (createdAt DESC, id DESC)
        const cursor = dec(params.cursor);
        if (cursor) {
            const cDate = new Date(cursor.created_at_ms);
            where.push(
                sql`(${queryAudit.createdAt} < ${cDate}
          OR (${queryAudit.createdAt} = ${cDate} AND ${queryAudit.id} < ${cursor.id}))`,
            );
        }

        const whereCondition = where.length ? and(...where) : undefined;
        const [totalRow] = await db
            .select({
                total: sql<number>`count(*)`,
            })
            .from(queryAudit)
            .where(whereCondition);

        const rows = await db
            .select({
                audit: queryAudit,
                resultSet: {
                    id: resultSets.id,
                    sessionId: resultSets.sessionId,
                    setIndex: resultSets.setIndex,
                    rowCount: resultSets.rowCount,
                    previewRowCount: resultSets.previewRowCount,
                    schemaJson: resultSets.schemaJson,
                    dataAvailability: resultSets.dataAvailability,
                    status: resultSets.status,
                    limited: resultSets.limited,
                    limit: resultSets.limit,
                },
                connectionType: connections.type,
                connectionHost: connections.host,
                connectionPort: connections.port,
                connectionHttpPort: connections.httpPort,
                connectionOptions: connections.options,
            })
            .from(queryAudit)
            .leftJoin(connections, and(eq(queryAudit.connectionId, connections.id), eq(queryAudit.organizationId, connections.organizationId)))
            .leftJoin(
                resultSets,
                and(
                    eq(queryAudit.organizationId, resultSets.organizationId),
                    eq(queryAudit.queryId, resultSets.sessionId),
                    sql`cast(${queryAudit.extraJson} ->> 'statementIndex' as integer) = ${resultSets.setIndex}`,
                ),
            )
            .where(whereCondition)
            .orderBy(desc(queryAudit.createdAt), desc(queryAudit.id))
            .offset(offset)
            .limit(limit + 1);

        const hasMore = rows.length > limit;
        const slice = hasMore ? rows.slice(0, limit) : rows;

        // Drizzle returns schema field names (camelCase)
        const items: AuditItem[] = slice.map(row => {
            const r = row.audit;

            return {
                id: r.id,
                created_at: r.createdAt.toISOString(),

                organizationId: r.organizationId,
                user_id: r.userId,
                query_id: r.queryId ?? null,

                source: r.source as any,
                status: r.status as any,

                duration_ms: r.durationMs ?? null,
                error_message: r.errorMessage ?? null,
                rows_read: r.rowsRead ?? null,
                bytes_read: r.bytesRead ?? null,
                rows_written: r.rowsWritten ?? null,

                connection_id: r.connectionId ?? null,
                connection_name: r.connectionName ?? null,
                connection_type: (row.connectionType as any) ?? null,
                connection_host: row.connectionHost ?? null,
                connection_port: row.connectionPort ?? null,
                connection_http_port: row.connectionHttpPort ?? null,
                connection_endpoint: getConnectionEndpoint({
                    type: row.connectionType,
                    host: row.connectionHost,
                    port: row.connectionPort,
                    httpPort: row.connectionHttpPort,
                    options: row.connectionOptions,
                }),
                identity_id: r.identityId ?? null,
                identity_name: r.identityName ?? null,
                identity_username: r.identityUsername ?? null,
                identity_role: r.identityRole ?? null,
                identity_database: r.identityDatabase ?? null,
                database_name: r.databaseName ?? null,

                sql_text: r.sqlText,
                extra_json: (r.extraJson as any) ?? null,
                result_set:
                    row.resultSet?.id && row.resultSet.sessionId && typeof row.resultSet.setIndex === 'number'
                        ? {
                              sessionId: row.resultSet.sessionId,
                              setIndex: row.resultSet.setIndex,
                              resultSetId: row.resultSet.id,
                              rowCount: row.resultSet.rowCount ?? null,
                              previewRowCount: row.resultSet.previewRowCount ?? 0,
                              columns: Array.isArray(row.resultSet.schemaJson) ? row.resultSet.schemaJson : [],
                              dataAvailability: row.resultSet.dataAvailability,
                              status: row.resultSet.status,
                              durationMs: r.durationMs ?? null,
                              limited: row.resultSet.limited ?? false,
                              limit: row.resultSet.limit ?? null,
                          }
                        : null,
            };
        });

        const last = slice[slice.length - 1]?.audit;
        const nextCursor = hasMore && last ? enc({ created_at_ms: last.createdAt.getTime(), id: last.id }) : null;

        return { items, total: Number(totalRow?.total ?? 0), nextCursor };
    }

    async overview(filters: OverviewFilters): Promise<OverviewResponse> {
        const db = (await getClient()) as PostgresDBClient;

        const fromMs = Date.parse(filters.from);
        const toMs = Date.parse(filters.to);
        const spanMs = toMs - fromMs;
        const bucketIsHour = spanMs <= 3 * 24 * 60 * 60 * 1000;

        const bucketExpr = bucketIsHour
            ? sql<string>`to_char(${queryAudit.createdAt}, 'YYYY-MM-DD HH24:00:00')`
            : sql<string>`to_char(${queryAudit.createdAt}, 'YYYY-MM-DD 00:00:00')`;

        const whereClauses: SQLWrapper[] = [eq(queryAudit.organizationId, filters.organizationId)];
        const fromDate = msToDate(fromMs);
        const toDate = msToDate(toMs);
        if (fromDate) whereClauses.push(gte(queryAudit.createdAt, fromDate));
        if (toDate) whereClauses.push(lte(queryAudit.createdAt, toDate));

        if (filters.sources?.length) whereClauses.push(inArray(queryAudit.source, filters.sources as QuerySource[]));
        if (filters.statuses?.length) whereClauses.push(inArray(queryAudit.status, filters.statuses as QueryStatus[]));

        // Keep monitor filter naming (user_id / connection_id / database_name)
        if ((filters as any).user_id) whereClauses.push(eq(queryAudit.userId, (filters as any).user_id));
        if ((filters as any).connection_id) whereClauses.push(eq(queryAudit.connectionId, (filters as any).connection_id));
        if ((filters as any).database_name) whereClauses.push(eq(queryAudit.databaseName, (filters as any).database_name));

        const where = whereClauses.length ? and(...whereClauses) : undefined;

        // KPIs
        const [kpiRow] = await db
            .select({
                total: sql<number>`COUNT(*)`,
                success: sql<number>`SUM(CASE WHEN ${queryAudit.status} = 'success' THEN 1 ELSE 0 END)`,
                error: sql<number>`SUM(CASE WHEN ${queryAudit.status} = 'error' THEN 1 ELSE 0 END)`,
                avgDuration: sql<number | null>`AVG(${queryAudit.durationMs})`,
                avgRows: sql<number | null>`AVG(${queryAudit.rowsRead})`,
                avgBytes: sql<number | null>`AVG(${queryAudit.bytesRead})`,
            })
            .from(queryAudit)
            .where(where);

        // Time series
        const tsRows = await db
            .select({
                bucket: bucketExpr.as('bucket'),
                total: sql<number>`COUNT(*)`,
                success: sql<number>`SUM(CASE WHEN ${queryAudit.status} = 'success' THEN 1 ELSE 0 END)`,
                error: sql<number>`SUM(CASE WHEN ${queryAudit.status} = 'error' THEN 1 ELSE 0 END)`,
            })
            .from(queryAudit)
            .where(where)
            .groupBy(sql`bucket`)
            .orderBy(sql`bucket`);

        // Source distribution
        const srcRows = await db
            .select({
                source: queryAudit.source,
                count: sql<number>`COUNT(*)`,
            })
            .from(queryAudit)
            .where(where)
            .groupBy(queryAudit.source)
            .orderBy(sql`COUNT(*) DESC`);

        // Top users
        const topUserRows = await db
            .select({
                user_id: queryAudit.userId,
                count: sql<number>`COUNT(*)`,
                error: sql<number>`SUM(CASE WHEN ${queryAudit.status} = 'error' THEN 1 ELSE 0 END)`,
            })
            .from(queryAudit)
            .where(where)
            .groupBy(queryAudit.userId)
            .orderBy(sql`COUNT(*) DESC`)
            .limit(10);

        // Top connections
        const topConnRows = await db
            .select({
                connection_id: queryAudit.connectionId,
                count: sql<number>`COUNT(*)`,
            })
            .from(queryAudit)
            .where(where)
            .groupBy(queryAudit.connectionId)
            .orderBy(sql`COUNT(*) DESC`)
            .limit(10);

        // Top errors
        const errWhere = whereClauses.slice();
        errWhere.push(eq(queryAudit.status, 'error'));
        const errCondition = and(...errWhere);

        const topErrRows = await db
            .select({
                message: queryAudit.errorMessage,
                count: sql<number>`COUNT(*)`,
            })
            .from(queryAudit)
            .where(errCondition)
            .groupBy(queryAudit.errorMessage)
            .orderBy(sql`COUNT(*) DESC`)
            .limit(10);

        const total = kpiRow?.total ?? 0;
        const success = kpiRow?.success ?? 0;
        const error = kpiRow?.error ?? 0;

        return {
            kpis: {
                total,
                success,
                error,
                successRate: total ? success / total : 0,
                // Kept avg for p50/p95 (can switch to percentile_cont later)
                p50DurationMs: Math.round(kpiRow?.avgDuration ?? 0),
                p95DurationMs: Math.round(kpiRow?.avgDuration ?? 0),
                avgRowsRead: kpiRow?.avgRows ?? null,
                avgBytesRead: kpiRow?.avgBytes ?? null,
            },
            timeseries: tsRows.map(r => ({
                ts: String((r as any).bucket),
                total: r.total ?? 0,
                success: r.success ?? 0,
                error: r.error ?? 0,
            })),
            bySource: srcRows.map(r => ({
                source: r.source as any,
                count: r.count ?? 0,
            })),
            topUsers: topUserRows.map(r => ({
                user_id: r.user_id ?? '',
                count: r.count ?? 0,
                error: r.error ?? 0,
            })),
            topConnection: topConnRows.map(r => ({
                connection_id: r.connection_id ?? '',
                count: r.count ?? 0,
            })),
            topErrors: topErrRows.filter(r => !!r.message).map(r => ({ message: r.message as string, count: r.count ?? 0 })),
        };
    }

    async readById(organizationId: string, id: string): Promise<AuditItem | null> {
        const db = (await getClient()) as PostgresDBClient;
        const [row] = await db
            .select({
                audit: queryAudit,
                connectionType: connections.type,
                connectionHost: connections.host,
                connectionPort: connections.port,
                connectionHttpPort: connections.httpPort,
                connectionOptions: connections.options,
            })
            .from(queryAudit)
            .leftJoin(connections, and(eq(queryAudit.connectionId, connections.id), eq(queryAudit.organizationId, connections.organizationId)))
            .where(and(eq(queryAudit.id, id), eq(queryAudit.organizationId, organizationId)))
            .limit(1);
        if (!row) return null;

        const r = row.audit;
        return {
            id: r.id,
            created_at: r.createdAt.toISOString(),

            organizationId: r.organizationId,
            user_id: r.userId,

            source: r.source as any,
            status: r.status as any,

            duration_ms: r.durationMs ?? null,
            error_message: r.errorMessage ?? null,
            rows_read: r.rowsRead ?? null,
            bytes_read: r.bytesRead ?? null,
            rows_written: r.rowsWritten ?? null,

            connection_id: r.connectionId ?? null,
            connection_name: r.connectionName ?? null,
            connection_type: (row.connectionType as any) ?? null,
            connection_host: row.connectionHost ?? null,
            connection_port: row.connectionPort ?? null,
            connection_http_port: row.connectionHttpPort ?? null,
            connection_endpoint: getConnectionEndpoint({
                type: row.connectionType,
                host: row.connectionHost,
                port: row.connectionPort,
                httpPort: row.connectionHttpPort,
                options: row.connectionOptions,
            }),
            identity_id: r.identityId ?? null,
            identity_name: r.identityName ?? null,
            identity_username: r.identityUsername ?? null,
            identity_role: r.identityRole ?? null,
            identity_database: r.identityDatabase ?? null,
            database_name: r.databaseName ?? null,

            sql_text: r.sqlText,
            extra_json: (r.extraJson as any) ?? null,
        };
    }
}

export type MemoryHistoryRow = {
    auditId?: string;
    sessionId: string;
    tabId?: string | null;
    setIndex: number;
    sql: string;
    database: string | null;
    dialect?: string | null;
    createdAt: Date;
};

export type MemoryHistoryInput = MemoryScope & {
    from?: Date;
    to: Date;
    limit: number;
    sessionId?: string;
    setIndex?: number;
    cursor?: string;
};

// This is a personal, single-connection read. Never forward client audit filters
// or return identities, credentials, result rows or arbitrary audit metadata.
export async function memoryHistory(db: Pick<PostgresDBClient, 'select'>, input: MemoryHistoryInput): Promise<{ rows: MemoryHistoryRow[]; nextCursor: string | null }> {
    const empty = { rows: [], nextCursor: null };
    const { userId, organizationId, connectionId, from, to, sessionId, setIndex } = input;
    if (!userId || !organizationId || !connectionId || input.knowledgeModelId != null || (setIndex != null && setIndex !== 0)) return empty;
    const limit = Math.min(500, Math.trunc(input.limit));
    if (!Number.isFinite(limit) || limit < 1) return empty;
    let cursor: SQLWrapper | undefined;
    if (input.cursor) {
        try {
            const pair: unknown = JSON.parse(Buffer.from(input.cursor, 'base64url').toString());
            if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !Number.isFinite(Date.parse(pair[0])) || typeof pair[1] !== 'string') return empty;
            cursor = sql`(${queryAudit.createdAt}, ${queryAudit.id}) < (${pair[0]}::timestamptz, ${pair[1]})`;
        } catch {
            return empty;
        }
    }
    const other = alias(queryAudit, 'other_statement');
    const rows = await db
        .select({
            id: queryAudit.id,
            sessionId: sql<string>`${queryAudit.queryId}`,
            tabId: queryAudit.tabId,
            sql: queryAudit.sqlText,
            database: queryAudit.databaseName,
            dialect: sql<string | null>`${queryAudit.extraJson}->>'driverType'`,
            createdAt: queryAudit.createdAt,
            // JS Date truncates microseconds. Preserve them in the pagination boundary.
            timestamp: sql<string>`${queryAudit.createdAt}::text`,
        })
        .from(queryAudit)
        .innerJoin(connections, and(eq(connections.id, queryAudit.connectionId), eq(connections.organizationId, queryAudit.organizationId), isNull(connections.deletedAt)))
        .where(
            and(
                eq(queryAudit.organizationId, organizationId),
                eq(queryAudit.userId, userId),
                eq(queryAudit.connectionId, connectionId),
                inArray(queryAudit.source, ['console', 'user_sql_console']),
                eq(queryAudit.status, 'success'),
                ne(queryAudit.queryId, ''),
                sessionId !== undefined ? eq(queryAudit.queryId, sessionId) : undefined,
                from ? gte(queryAudit.createdAt, from) : undefined,
                lte(queryAudit.createdAt, to),
                cursor,
                sql`coalesce(${queryAudit.rowsWritten}, 0) = 0 AND length(${queryAudit.sqlText}) <= 16000`,
                sql`${queryAudit.extraJson} @> '{"actionId":"query.execute","actorType":"user","statementIndex":0}'::jsonb`,
                sql`coalesce(${queryAudit.extraJson}->>'statementCount', '1') = '1'`,
                sql`${queryAudit.extraJson}->>'sqlOp' = 'SELECT'`,
                // A report tab uses the same audit source. Streaming SQL can also
                // succeed at the driver before the run is canceled or fails.
                exists(
                    db
                        .select({ id: queryRuns.id })
                        .from(queryRuns)
                        .where(
                            and(
                                eq(queryRuns.organizationId, queryAudit.organizationId),
                                eq(queryRuns.actorId, queryAudit.userId),
                                eq(queryRuns.connectionId, queryAudit.connectionId),
                                eq(queryRuns.sessionId, queryAudit.queryId),
                                eq(queryRuns.actorType, 'user'),
                                eq(queryRuns.setIndex, 0),
                                eq(queryRuns.status, 'success'),
                                isNull(queryRuns.workId),
                                isNull(queryRuns.agentRunId),
                            ),
                        ),
                ),
                // Older audit entries do not contain statementCount. Exclude the entire
                // execution if another statement was logged, even when that one failed.
                notExists(
                    db
                        .select({ id: other.id })
                        .from(other)
                        .where(
                            and(
                                eq(other.queryId, queryAudit.queryId),
                                eq(other.organizationId, queryAudit.organizationId),
                                eq(other.userId, queryAudit.userId),
                                eq(other.connectionId, queryAudit.connectionId),
                                ne(other.id, queryAudit.id),
                            ),
                        ),
                ),
            ),
        )
        .orderBy(desc(queryAudit.createdAt), desc(queryAudit.id))
        .limit(limit + 1);

    const end = rows[limit - 1];
    const nextCursor = rows.length > limit && end ? Buffer.from(JSON.stringify([end.timestamp, end.id])).toString('base64url') : null;
    return {
        rows: rows
            .slice(0, limit)
            .map(({ id, sessionId, tabId, sql, database, dialect, createdAt }) => ({ auditId: id, sessionId, tabId, setIndex: 0, sql, database, dialect, createdAt })),
        nextCursor,
    };
}

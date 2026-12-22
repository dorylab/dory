import type { Pool, RowDataPacket } from 'mysql2/promise';

import {
    MYSQL_EXPLAIN_COLUMNS,
    MYSQL_EXPLAIN_TABLE_MAX_BYTES,
    MYSQL_EXPLAIN_TABLE_MAX_ROWS,
    QueryPlanError,
    type MySqlExplainTableResult,
    type QueryPlanInput,
    type QueryPlanNode,
    type QueryPlanResult,
} from '../../../types/query-plan';
import { quoteMysqlQualifiedTable } from '../runtime';

const MAX_PLAN_BYTES = 256 * 1024;
const MAX_NODES = 300;
const operations = new Map<string, QueryPlanNode['kind']>([
    ['query_block', 'query'],
    ['table', 'table'],
    ['nested_loop', 'join'],
    ['ordering_operation', 'sort'],
    ['grouping_operation', 'group'],
    ['duplicates_removal', 'distinct'],
    ['union_result', 'union'],
    ['materialized_from_subquery', 'subquery'],
    ['select_list_subqueries', 'subquery'],
    ['attached_subqueries', 'subquery'],
    ['optimized_away_subqueries', 'subquery'],
]);
const metadata = new Set(['cost_info', 'used_columns', 'possible_keys', 'used_key_parts', 'ref', 'partitions', 'windowing_buffers']);
const systemDatabases = new Set(['mysql', 'sys', 'information_schema', 'performance_schema']);

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' ? value.slice(0, 256) : undefined;
}

function number(value: unknown): number | undefined {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value))) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

export function parseMySqlQueryPlan(raw: string): QueryPlanResult {
    if (Buffer.byteLength(raw) > MAX_PLAN_BYTES) throw new QueryPlanError('InvalidPlan');
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new QueryPlanError('InvalidPlan');
    }
    if (!record(parsed)) throw new QueryPlanError('InvalidPlan');
    const nodes: QueryPlanNode[] = [];
    let truncated = false;
    const visit = (operation: string, value: unknown, parentId: string | null, depth: number): void => {
        if (metadata.has(operation) || (!record(value) && !Array.isArray(value))) return;
        if (nodes.length >= MAX_NODES || depth > 24) {
            truncated = true;
            return;
        }
        const data = record(value) ?? {};
        const cost = record(data.cost_info);
        const id = String(nodes.length);
        nodes.push({
            id,
            parentId,
            operation: operation.slice(0, 128),
            kind: operations.get(operation) ?? 'other',
            table: text(data.table_name),
            access: text(data.access_type),
            index: text(data.key),
            possibleIndexes: Array.isArray(data.possible_keys) ? data.possible_keys.slice(0, 32).flatMap(key => (typeof key === 'string' ? [key.slice(0, 256)] : [])) : undefined,
            rowsExamined: number(data.rows_examined_per_scan),
            rowsProduced: number(data.rows_produced_per_join),
            filtered: number(data.filtered),
            cost: number(cost?.query_cost ?? cost?.sort_cost ?? cost?.prefix_cost),
            temporary: typeof data.using_temporary_table === 'boolean' ? data.using_temporary_table : undefined,
            filesort: typeof data.using_filesort === 'boolean' ? data.using_filesort : undefined,
        });
        const children = Array.isArray(value) ? value : [data];
        for (const child of children) {
            for (const [key, next] of Object.entries(record(child) ?? {})) visit(key, next, id, depth + 1);
            if (nodes.length >= MAX_NODES) break;
        }
    };
    for (const [key, value] of Object.entries(record(parsed)!)) visit(key, value, null, 0);
    return { nodes, rawJson: raw, truncated: truncated || nodes.length >= MAX_NODES };
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}

export function parseMySqlExplainTable(packets: readonly Record<string, unknown>[]): MySqlExplainTableResult {
    const rows: MySqlExplainTableResult['rows'] = [];
    let bytes = Buffer.byteLength(JSON.stringify({ rows, truncated: false }));
    for (const packet of packets.slice(0, MYSQL_EXPLAIN_TABLE_MAX_ROWS)) {
        const row = MYSQL_EXPLAIN_COLUMNS.map(column => {
            const value = packet[column];
            if (value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) return value;
            throw new QueryPlanError('InvalidPlan');
        });
        bytes += Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
        if (bytes > MYSQL_EXPLAIN_TABLE_MAX_BYTES) break;
        rows.push(row);
    }
    return { rows, truncated: rows.length < packets.length };
}

async function runMySqlExplain(pool: Pool, input: QueryPlanInput, format: 'JSON' | 'TRADITIONAL'): Promise<RowDataPacket[]> {
    const deadline = AbortSignal.timeout(8_000);
    const signal = AbortSignal.any([input.signal, deadline]);
    signal.throwIfAborted();
    const acquisition = pool.getConnection();
    const connection = await abortable(acquisition, signal).catch(error => {
        void acquisition.then(
            late => late.release(),
            () => undefined,
        );
        throw deadline.aborted ? new QueryPlanError('Timeout') : error;
    });
    let closed = false;
    const stop = () => {
        if (closed) return;
        closed = true;
        connection.destroy();
    };
    signal.addEventListener('abort', stop, { once: true });
    const query = <T extends RowDataPacket[]>(sql: string) => {
        signal.throwIfAborted();
        return abortable(connection.query<T>({ sql, timeout: 6_000 }), signal);
    };

    try {
        await abortable(connection.reset(), signal);
        const [[server]] = await query<(RowDataPacket & { version: string; vendor: string; sqlMode: string; charset: string; database: string | null })[]>(
            `SELECT VERSION() AS version, @@version_comment AS vendor, @@session.sql_mode AS sqlMode,
                    @@session.character_set_client AS charset, DATABASE() AS \`database\``,
        );
        if (!server || !/^8\.0\./.test(server.version) || !/^MySQL\b/i.test(server.vendor)) throw new QueryPlanError('UnsupportedServer');
        if (server.charset !== 'utf8mb4' || server.sqlMode.split(',').some(mode => ['ANSI_QUOTES', 'PIPES_AS_CONCAT', 'IGNORE_SPACE', 'HIGH_NOT_PRECEDENCE'].includes(mode))) {
            throw new QueryPlanError('UnsupportedMode');
        }
        await query('SET SESSION lock_wait_timeout = 5');
        await query('START TRANSACTION READ ONLY');
        for (const { table, database = server.database } of input.tables) {
            if (!database || systemDatabases.has(database.toLowerCase())) throw new QueryPlanError('UnsupportedTable');
            const check = async () => {
                signal.throwIfAborted();
                const [rows] = await abortable(
                    connection.execute<(RowDataPacket & { engine: string })[]>(
                        {
                            sql: `SELECT ENGINE AS engine FROM information_schema.TABLES
                          WHERE BINARY TABLE_SCHEMA = BINARY ? AND BINARY TABLE_NAME = BINARY ? AND TABLE_TYPE = 'BASE TABLE'`,
                            timeout: 6_000,
                        },
                        [database, table],
                    ),
                    signal,
                );
                if (rows.length !== 1 || rows[0].engine !== 'InnoDB') throw new QueryPlanError('UnsupportedTable');
            };
            await check();
            // Hold a metadata lock until EXPLAIN completes so a checked table cannot be replaced by a view.
            await query(`SELECT 1 FROM ${quoteMysqlQualifiedTable(database, table)} LIMIT 0`);
            await check();
        }
        signal.throwIfAborted();
        const [rows] = await abortable(connection.execute<RowDataPacket[]>({ sql: `EXPLAIN FORMAT=${format}\n${input.sql}`, timeout: 6_000, rowsAsArray: false }, []), signal);
        return rows;
    } catch (error) {
        if (deadline.aborted || (error && typeof error === 'object' && 'code' in error && ['PROTOCOL_SEQUENCE_TIMEOUT', 'ER_LOCK_WAIT_TIMEOUT'].includes(String(error.code)))) {
            throw new QueryPlanError('Timeout');
        }
        throw error;
    } finally {
        signal.removeEventListener('abort', stop);
        stop();
    }
}

export async function explainMySqlQuery(pool: Pool, input: QueryPlanInput): Promise<QueryPlanResult> {
    const [row] = await runMySqlExplain(pool, input, 'JSON');
    if (typeof row?.EXPLAIN !== 'string') throw new QueryPlanError('InvalidPlan');
    return parseMySqlQueryPlan(row.EXPLAIN);
}

export async function explainMySqlQueryTable(pool: Pool, input: QueryPlanInput): Promise<MySqlExplainTableResult> {
    return parseMySqlExplainTable(await runMySqlExplain(pool, input, 'TRADITIONAL'));
}

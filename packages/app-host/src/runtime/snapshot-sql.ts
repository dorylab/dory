import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { DuckDBConnection, DuckDBResultReader } from '@duckdb/node-api';
import { z } from 'zod';
import { MAX_MESSAGE, type Features, type AppFeatures } from '@getdory/app-protocol';

const identifier = z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\0]+$/);
const quote = (value: string) => '"' + value.replace(/"/g, '""') + '"';
const version = z.int().positive();
const maxRows = 1000;
const input = z.strictObject({
    tables: z
        .array(z.strictObject({ table: identifier, version: version.optional() }))
        .min(1)
        .max(4),
    limit: z.int().positive().max(maxRows).default(maxRows),
    sql: z.string().trim().min(1).max(32768),
});
const pageSchema = z.strictObject({
    version,
    columns: z
        .array(
            z.strictObject({
                name: identifier,
                type: z.enum(['VARCHAR', 'BIGINT', 'UBIGINT', 'BOOLEAN', 'DOUBLE', 'DATE', 'TIMESTAMP_MS']),
            }),
        )
        .min(1)
        .max(512),
    rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).max(512)).max(2048),
    total: z.int().nonnegative(),
});
type ReadPage = (args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
type DuckDB = typeof import('@duckdb/node-api');
const method = 'querySnapshotSql';
const pageMethod = 'snapshotSqlPage';
const maxInputRows = 200_000;
const maxInputBytes = 64 * 1024 * 1024;
let running = 0;

// Desktop installs native modules with the standalone server, outside app.asar.
// Load only the host's own dependency. Never resolve modules in a driver's directory.
function engine(): DuckDB | undefined {
    const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    try {
        const base = resources && import.meta.url.includes('app.asar/') ? join(resources, 'standalone', 'apps', 'web', 'server.js') : import.meta.url;
        return createRequire(base)('@duckdb/node-api');
    } catch {
        return undefined;
    }
}

export function snapshotFeatures(features: Features): Features {
    const enabled = features.capabilities.includes('sql.query') && features.capabilities.includes('data.scan') && features.methods.includes(pageMethod) && !!engine();
    const methods = features.methods.filter(key => key !== method && (enabled || key !== pageMethod));
    if (enabled) methods.push(method);
    return { capabilities: features.capabilities, methods };
}

// Only ordinary analytic functions, operators and window functions. Keep session
// introspection, extension functions and value generators outside the SQL surface.
const functions = new Set(
    [
        '+ - * / // % ^ ~~ ~~* !~~ !~~* abs round ceil ceiling floor trunc sqrt pow power exp ln log log2 log10 sign mod',
        'greatest least isfinite isnan ifnull nullif coalesce if',
        'avg mean count count_star countif count_if max min sum first last any_value bool_and bool_or median mode',
        'stddev_pop stddev_samp stddev variance var_pop var_samp corr covar_pop covar_samp approx_count_distinct',
        'quantile quantile_cont quantile_disc approx_quantile',
        'row_number rank dense_rank percent_rank cume_dist ntile lead lag first_value last_value nth_value',
        'length len char_length lower upper trim ltrim rtrim substr substring left right contains starts_with ends_with prefix suffix',
        'now current_date current_timestamp date_part date_trunc date_diff datediff day week month quarter year hour minute second epoch epoch_ms',
    ].flatMap(line => line.split(' ')),
);

// Validate the parsed tree before binding a user statement. Table functions (including
// dynamic SQL), attached databases and system relations do not belong to the snapshot.
async function checkStatement(connection: DuckDBConnection, sql: string, names: string[]) {
    const result = await connection.runAndReadAll('SELECT json_serialize_sql(?::VARCHAR) AS ast', [sql]);
    const parsed = JSON.parse(String(result.getRowsJson()[0][0]));
    if (parsed.error || parsed.statements?.length !== 1) throw Error('INVALID_REQUEST');
    const relations = new Set(names.map(name => name.toLowerCase()));
    function visit(value: unknown, allowed: Set<string>) {
        if (!value || typeof value !== 'object') return;
        const node = value as Record<string, unknown>;
        if (node.type === 'TABLE_FUNCTION' || node.type === 'PIVOT' || node.type === 'RECURSIVE_CTE_NODE') throw Error('INVALID_REQUEST');
        if (node.class === 'FUNCTION' || node.class === 'WINDOW') {
            if (node.catalog || (node.schema && node.schema !== 'main') || !functions.has(String(node.function_name).toLowerCase())) throw Error('INVALID_REQUEST');
        }
        if (node.type === 'BASE_TABLE' && (node.catalog_name || node.schema_name || !allowed.has(String(node.table_name).toLowerCase()))) throw Error('INVALID_REQUEST');
        const ctes = (node.cte_map as { map?: Array<{ key: string }> } | undefined)?.map;
        const scope = ctes?.length ? new Set([...allowed, ...ctes.map(cte => cte.key.toLowerCase())]) : allowed;
        for (const child of Object.values(node)) visit(child, scope);
    }
    visit(parsed.statements[0], relations);
}

// DuckDB streams in chunks. Check the output budget while converting cells so
// repeated large strings from joins do not expand into an unbounded JS array.
function boundedRows(db: DuckDB, result: DuckDBResultReader, signal: AbortSignal, limit: number) {
    if (result.columnCount > 512) throw Error('MESSAGE_TOO_LARGE');
    const convert = db.JsonDuckDBValueConverter;
    const types = result.columnTypes();
    const rows = [];
    let remaining = MAX_MESSAGE - 4096;
    for (let i = 0; i < Math.min(result.currentRowCount, limit); i++) {
        signal.throwIfAborted();
        const row = [];
        for (const [j, type] of types.entries()) {
            const cell = convert(result.value(j, i), type, convert);
            remaining -= Buffer.byteLength(JSON.stringify(cell)) + 1;
            if (remaining < 0) throw Error('MESSAGE_TOO_LARGE');
            row.push(cell);
        }
        rows.push(row);
    }
    return rows;
}

async function materialize(
    db: DuckDB,
    connection: DuckDBConnection,
    source: z.output<typeof input>['tables'][number],
    read: ReadPage,
    signal: AbortSignal,
    budget: { rows: number; bytes: number },
) {
    let offset = 0;
    let pinned = source.version;
    let first: z.output<typeof pageSchema> | undefined;
    const name = quote(source.table);
    do {
        signal.throwIfAborted();
        const page = pageSchema.parse(await read({ table: source.table, ...(pinned === undefined ? {} : { version: pinned }), offset }, signal));
        signal.throwIfAborted();
        pinned ??= page.version;
        budget.bytes -= Buffer.byteLength(JSON.stringify(page));
        if (budget.bytes < 0) throw Error('MESSAGE_TOO_LARGE');
        if (page.version !== pinned || offset + page.rows.length > page.total || (!page.rows.length && offset < page.total)) throw Error('INVALID_REQUEST');
        if (!first) {
            budget.rows -= page.total;
            if (budget.rows < 0) throw Error('MESSAGE_TOO_LARGE');
            first = page;
            await connection.run('CREATE TABLE ' + name + ' (' + page.columns.map(c => quote(c.name) + ' ' + c.type).join(', ') + ')');
        } else if (page.total !== first.total || JSON.stringify(page.columns) !== JSON.stringify(first.columns)) throw Error('INVALID_REQUEST');
        const appender = await connection.createAppender(source.table);
        try {
            for (const row of page.rows) {
                if (row.length !== page.columns.length) throw Error('INVALID_REQUEST');
                for (const [i, value] of row.entries()) {
                    const type = page.columns[i].type;
                    if (value === null) appender.appendNull();
                    else if (type === 'VARCHAR') appender.appendVarchar(String(value));
                    else if (type === 'BIGINT') appender.appendBigInt(BigInt(value));
                    else if (type === 'UBIGINT') appender.appendUBigInt(BigInt(value));
                    else if (type === 'DOUBLE') appender.appendDouble(Number(value));
                    else if (type === 'BOOLEAN') appender.appendBoolean(Boolean(value));
                    else if (type === 'DATE') appender.appendDate(db.dateValue(Math.floor(Number(value) / 86400000)));
                    else appender.appendTimestampMilliseconds(db.timestampMillisValue(BigInt(value)));
                }
                appender.endRow();
            }
        } finally {
            appender.closeSync();
        }
        offset += page.rows.length;
    } while (offset < first.total);
    return { table: source.table, version: pinned, count: offset };
}

export async function querySnapshotSql(features: AppFeatures, args: unknown, read: ReadPage, abort: AbortSignal) {
    if (
        !features.capabilities.includes('sql.query') ||
        !features.capabilities.includes('data.scan') ||
        !features.methods.includes(pageMethod) ||
        !features.methods.includes(method)
    )
        throw Error('FORBIDDEN');
    const request = input.safeParse(args);
    if (!request.success) throw Error('INVALID_REQUEST');
    const { tables, sql, limit } = request.data;
    const db = engine();
    if (!db) throw Error('DRIVER_UNAVAILABLE');
    if (running >= 2) throw Error('APP_BUSY');
    const signal = AbortSignal.any([abort, AbortSignal.timeout(30000)]);
    const start = performance.now();
    signal.throwIfAborted();
    running++;
    try {
        const instance = await db.DuckDBInstance.create(':memory:', {
            threads: '2',
            memory_limit: '128MB',
            max_temp_directory_size: '0B',
            enable_external_access: 'false',
            autoinstall_known_extensions: 'false',
            autoload_known_extensions: 'false',
        });
        try {
            const connection = await instance.connect();
            const interrupt = () => connection.interrupt();
            signal.addEventListener('abort', interrupt, { once: true });
            try {
                signal.throwIfAborted();
                await connection.run('SET lock_configuration = true');
                await checkStatement(
                    connection,
                    sql,
                    tables.map(t => t.table),
                );
                const sources = [];
                const budget = { rows: maxInputRows, bytes: maxInputBytes };
                for (const table of tables) sources.push(await materialize(db, connection, table, read, signal, budget));
                signal.throwIfAborted();
                const statements = await connection.extractStatements(sql);
                if (statements.count !== 1) throw Error('INVALID_REQUEST');
                const prepared = await statements.prepare(0);
                if (prepared.statementType !== db.StatementType.SELECT) throw Error('INVALID_REQUEST');
                signal.throwIfAborted();
                const result = await prepared.streamAndReadUntil(limit + 1);
                signal.throwIfAborted();
                const out = {
                    sources,
                    columns: result.columnNames(),
                    columnTypes: result.columnTypes().map(type => type.toString()),
                    rows: boundedRows(db, result, signal, limit),
                    more: result.currentRowCount > limit,
                    ms: Math.round(performance.now() - start),
                };
                if (Buffer.byteLength(JSON.stringify(out)) > MAX_MESSAGE - 4096) throw Error('MESSAGE_TOO_LARGE');
                return out;
            } finally {
                signal.removeEventListener('abort', interrupt);
                connection.closeSync();
            }
        } finally {
            instance.closeSync();
        }
    } catch (error) {
        if (signal.aborted) throw Error(abort.aborted ? 'CANCELLED' : 'DRIVER_TIMEOUT');
        if (error instanceof Error && ['FORBIDDEN', 'SESSION_CLOSED', 'MESSAGE_TOO_LARGE', 'DRIVER_TIMEOUT', 'CANCELLED'].includes(error.message)) throw error;
        // Never forward SQL fragments, driver errors or filenames.
        throw Error('INVALID_REQUEST');
    } finally {
        running--;
    }
}

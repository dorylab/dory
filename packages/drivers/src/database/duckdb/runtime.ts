import { duckDbResultValue } from '@dory/data-plane/duckdb';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DuckDBInstance, DuckDBInstanceCache, DuckDBTypeId, StatementType, type DuckDBConnection } from '@duckdb/node-api';

import { DEFAULT_MAX_RESULT_ROWS } from '@dory/drivers/types';
import { compileParams, QUERY_REQUEST_TIMEOUT_MS } from '@dory/drivers/core';
import type { DriverQueryParams } from '@dory/drivers/core';
import { enforceSelectLimit } from '@dory/drivers/core';
import type { BaseConfig, ConnectionSchemaMap, DriverQueryContext, DriverRowCursor, HealthInfo, QueryResult, TableColumnInfo, TablePreviewOptions } from '@dory/drivers/types';
import type { TableIndexInfo, TablePropertiesRow } from '@dory/drivers/types';
import { buildTablePreviewClauses, buildTableProjection, normalizeTablePreviewLimit, normalizeTablePreviewOffset } from '../shared/table-preview-query';

import { DuckDbDialect } from './dialect';

type DuckDbMode = 'local' | 'motherduck';

type DuckDbConnectionHandle = {
    instance: DuckDBInstance;
    connection: DuckDBConnection;
    inUse: boolean;
    mode: DuckDbMode;
    databasePath: string;
    restricted: boolean;
};

type CountRow = {
    totalRows?: number | string | bigint | null;
};

function parseOptions(config: BaseConfig): Record<string, unknown> {
    const options = config.options;
    return options && typeof options === 'object' && !Array.isArray(options) ? options : {};
}

export function isMotherDuckConfig(config: BaseConfig): boolean {
    return parseOptions(config).mode === 'motherduck';
}

function assertAbsoluteExistingPath(filePath: string | undefined, createIfMissing: boolean): string {
    const normalized = filePath?.trim();
    if (!normalized) {
        throw new Error('DuckDB path is required');
    }
    if (!path.isAbsolute(normalized)) {
        throw new Error('DuckDB path must be absolute');
    }
    if (!fs.existsSync(normalized)) {
        if (createIfMissing) {
            fs.mkdirSync(path.dirname(normalized), { recursive: true });
        } else {
            throw new Error('DuckDB file does not exist');
        }
    }
    return normalized;
}

function resolveMotherDuckDatabase(config: BaseConfig): string {
    const database = config.database?.trim();
    if (config.duckDbPolicy !== 'desktop') {
        const [name, ...query] = (database?.replace(/^md:/i, '') ?? '').split('?');
        const invalid = () => new Error('Expected a plain MotherDuck database name or a supported attach mode.');
        if ((name && !/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(name)) || query.length > 1) throw invalid();
        // Rebuild the URI from a closed set of values. Never forward tokens
        // or client-controlled security settings from saved database fields.
        const params = new URLSearchParams(query[0]);
        for (const key of params.keys()) {
            if (!['attach_mode', 'saas_mode'].includes(key) || params.getAll(key).length !== 1) throw invalid();
        }
        if (params.has('saas_mode') && params.get('saas_mode') !== 'true') throw invalid();
        const attach = params.get('attach_mode');
        if (attach !== null && attach !== 'workspace' && !(attach === 'single' && name)) throw invalid();
        return `md:${name}?saas_mode=true${attach ? '&attach_mode=' + attach : ''}`;
    }
    if (!database) {
        return 'md:';
    }
    return database.startsWith('md:') ? database : `md:${database}`;
}

function positiveLimit(raw: string | undefined, fallback: number) {
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function restrictedAccessMode(...sources: Record<string, unknown>[]) {
    let mode: string | undefined;
    for (const source of sources) {
        for (const [key, raw] of Object.entries(source)) {
            if (key.toLowerCase() !== 'access_mode') continue;
            const value = typeof raw === 'string' ? raw.toUpperCase() : '';
            if (!['READ_ONLY', 'READ_WRITE', 'AUTOMATIC'].includes(value)) throw new Error('Invalid DuckDB access mode.');
            if (mode && mode !== value) throw new Error('Conflicting DuckDB access modes.');
            mode = value;
        }
    }
    return mode;
}

function resolveDuckDbInstanceOptions(config: BaseConfig): Record<string, string> | undefined {
    const options = parseOptions(config);
    const instanceOptions =
        options.instanceOptions && typeof options.instanceOptions === 'object' && !Array.isArray(options.instanceOptions)
            ? { ...(options.instanceOptions as Record<string, string>) }
            : {};

    if (config.duckDbPolicy !== 'desktop') {
        const mode = restrictedAccessMode(instanceOptions, options);
        const base: Record<string, string> = {
            memory_limit: positiveLimit(process.env.DORY_DUCKDB_MEMORY_MB, 512) + 'MB',
            threads: String(positiveLimit(process.env.DORY_DUCKDB_THREADS, 2)),
            max_temp_directory_size: positiveLimit(process.env.DORY_DUCKDB_TEMP_MB, 1024) + 'MB',
        };
        if (mode) base.access_mode = mode;
        if (isMotherDuckConfig(config)) {
            const token = config.password?.trim();
            if (!token) throw new Error('MotherDuck token is required');
            return { ...base, motherduck_token: token, motherduck_saas_mode: 'true', allow_community_extensions: 'false' };
        }
        // Build from scratch. DuckDB accepts case-insensitive option names and
        // filesystem exceptions, so overriding a few client keys is insufficient.
        const restricted: Record<string, string> = {
            ...base,
            enable_external_access: 'false',
            autoinstall_known_extensions: 'false',
            autoload_known_extensions: 'false',
            allow_community_extensions: 'false',
            lock_configuration: 'true',
        };
        const version = instanceOptions.storage_compatibility_version;
        if (typeof version === 'string' && /^v\d+\.\d+\.\d+$/.test(version)) restricted.storage_compatibility_version = version;
        return restricted;
    }

    if (isMotherDuckConfig(config)) {
        const token = config.password?.trim();
        if (!token) {
            throw new Error('MotherDuck token is required');
        }
        instanceOptions.motherduck_token = token;
    }
    if (typeof options.access_mode === 'string' && !instanceOptions.access_mode) {
        instanceOptions.access_mode = options.access_mode;
    }

    return Object.keys(instanceOptions).length ? instanceOptions : undefined;
}

export function resolveDuckDbDatabasePath(config: BaseConfig): { mode: DuckDbMode; path: string } {
    const options = parseOptions(config);
    if (isMotherDuckConfig(config)) {
        return {
            mode: 'motherduck',
            path: resolveMotherDuckDatabase(config),
        };
    }

    return {
        mode: 'local',
        path: assertAbsoluteExistingPath(config.path, config.duckDbPolicy !== 'restricted' && options.createIfMissing === true),
    };
}

function normalizeParams(sql: string, params?: DriverQueryParams) {
    const compiled = compileParams(DuckDbDialect, sql, params);
    return {
        sql: compiled.sql,
        params: compiled.params,
    };
}

function isReadStatement(sql: string): boolean {
    return /^\s*(select|with|from|show|describe|explain|pragma)\b/i.test(sql);
}

function quoteIdentifier(identifier: string) {
    return `"${identifier.replace(/"/g, '""')}"`;
}

function quoteLiteral(value: string) {
    return `'${value.replace(/'/g, "''")}'`;
}

function buildQualifiedTable(database: string, table: string, schema = 'main') {
    return `${quoteIdentifier(database)}.${quoteIdentifier(schema)}.${quoteIdentifier(table)}`;
}

function toRows<Row>(reader: Awaited<ReturnType<DuckDBConnection['runAndReadAll']>>): Row[] {
    return reader.convertRowObjects(duckDbResultValue) as Row[];
}

function resultColumns(reader: Awaited<ReturnType<DuckDBConnection['stream'] | DuckDBConnection['runAndReadAll']>>, variants: Set<number>) {
    const types = reader.columnTypes();
    return reader.columnNames().map((name, index) => ({ name, type: variants.has(index) ? 'VARIANT' : types[index].toString() }));
}

// The Node API exposes VARIANT as INVALID and throws when reading a chunk.
// Inspect the bound schema before executing the user's query, never retry a query after execution.
async function prepareResult(connection: DuckDBConnection, sql: string, params: ReturnType<typeof normalizeParams>['params']) {
    const extracted = await connection.extractStatements(sql);
    if (extracted.count !== 1) return null;
    let statement = await extracted.prepare(0);
    const variants = new Set<number>();
    try {
        if (statement.statementType === StatementType.SELECT && Array.from({ length: statement.columnCount }, (_, i) => statement.columnTypeId(i)).includes(DuckDBTypeId.INVALID)) {
            // With untyped placeholders the prepared schema can be just one "unknown" column.
            const schema = (await connection.runAndReadAll('DESCRIBE ' + sql, params as any)).getRowsJson();
            const aliases = schema.map((_, i) => '_v' + i);
            const projection = schema.map(([name, type], i) => {
                const col = aliases[i];
                const alias = ' AS ' + quoteIdentifier(String(name));
                if (type !== 'VARIANT') return col + alias;
                variants.add(i);
                // Keep quoted string scalars distinct from numbers and transport BLOB bytes losslessly.
                return (
                    `CASE WHEN ${col} IS NULL OR variant_typeof(${col}) = 'VARIANT_NULL' THEN NULL
                    WHEN variant_typeof(${col}) = 'BLOB' THEN 'data:application/octet-stream;base64,' || to_base64(${col}::BLOB)
                    ELSE ${col}::JSON::VARCHAR END` + alias
                );
            });
            if (variants.size) {
                const body = sql.replace(/;(?:(?:\s|;)|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*$/, '');
                const projected = await connection.prepare(`SELECT ${projection.join(', ')} FROM (\n${body}\n) AS _dory(${aliases.join(', ')})`);
                statement.destroySync();
                statement = projected;
            }
        }
        if (params) statement.bind(params as any);
        return { statement, variants };
    } catch (error) {
        statement.destroySync();
        throw error;
    }
}

// Cached instances share global settings across all their connections. Never
// reuse an instance opened by a trusted file reader or a Desktop session.
const restrictedInstances = new DuckDBInstanceCache();

async function connectInstance(instance: DuckDBInstance, verifySaas: boolean) {
    if (!verifySaas) return instance.connect();
    let connection: DuckDBConnection | undefined;
    try {
        connection = await instance.connect();
        // Verify every native connection, including additional streaming and
        // schema handles. An unsupported or unreadable setting fails closed.
        const result = await connection.runAndReadAll("SELECT current_setting('motherduck_saas_mode')::BOOLEAN AS saas");
        if (result.getRowObjectsJson()[0]?.saas !== true) throw new Error('Inactive SaaS mode.');
        // DuckDB 1.5.2 reports an empty disabled_filesystems setting even
        // after LocalFileSystem is disabled. Require an actual policy denial
        // on a synthetic, nonexistent name. Empty results and IO errors fail.
        try {
            await connection.runAndReadAll('SELECT count(*) FROM read_blob(?)', ['dory-file-guard-' + randomUUID()]);
        } catch (error) {
            if (error instanceof Error && /^Permission Error: .*?(?:LocalFileSystem has been disabled|file system operations are disabled) by configuration/i.test(error.message)) {
                return connection;
            }
        }
        throw new Error('Missing local file restrictions.');
    } catch {
        connection?.closeSync();
        throw new Error('Could not verify MotherDuck SaaS mode.');
    }
}

export async function openDuckDbConnection(config: BaseConfig): Promise<DuckDbConnectionHandle> {
    const resolved = resolveDuckDbDatabasePath(config);
    const options = resolveDuckDbInstanceOptions(config);
    const restricted = config.duckDbPolicy !== 'desktop';
    const verifySaas = restricted && resolved.mode === 'motherduck';
    let instance: DuckDBInstance;
    try {
        instance =
            resolved.mode === 'motherduck'
                ? await DuckDBInstance.create(resolved.path, options)
                : await (restricted ? restrictedInstances : DuckDBInstanceCache.singleton).getOrCreateInstance(resolved.path, options);
    } catch (error) {
        // Native diagnostics can include authentication details.
        if (verifySaas) throw new Error('MotherDuck connection failed. Check the token, network and extension availability.');
        throw error;
    }

    let connection: DuckDBConnection;
    try {
        connection = await connectInstance(instance, verifySaas);
    } catch (error) {
        instance.closeSync();
        throw error;
    }

    if (restricted && options?.access_mode === 'READ_ONLY') {
        const result = await connection.runAndReadAll('SELECT readonly FROM duckdb_databases() WHERE database_name = current_database()').catch(() => null);
        if (result?.getRowObjectsJson()[0]?.readonly !== true) {
            connection.closeSync();
            instance.closeSync();
            throw new Error('Could not verify read-only DuckDB access.');
        }
    }
    return { instance, connection, inUse: false, mode: resolved.mode, databasePath: resolved.path, restricted };
}

export async function pingDuckDb(handle: DuckDbConnectionHandle): Promise<HealthInfo & { version?: string }> {
    const started = Date.now();
    const { connection, close } = await duckDbQueryConnection(handle);
    try {
        const reader = await connection.runAndReadAll('SELECT version() AS version');
        const row = reader.getRowObjectsJson()[0] as { version?: string } | undefined;
        return { ok: true, tookMs: Date.now() - started, version: row?.version };
    } finally {
        close();
    }
}

// DuckDB invalidates a streaming result on the next statement on that connection.
// Reserve synchronously, including during namespace discovery, until the cursor closes.
async function duckDbQueryConnection(handle: DuckDbConnectionHandle, context?: DriverQueryContext) {
    // Interrupt affects every statement on a connection. Abortable reads
    // always get a dedicated handle, even if the SQL Console pool is idle.
    const requested = context?.statementTimeoutMs;
    const limit = requested && requested > 0 ? Math.min(requested, QUERY_REQUEST_TIMEOUT_MS) : QUERY_REQUEST_TIMEOUT_MS;
    const timeout = handle.restricted ? AbortSignal.timeout(Math.max(1, Math.min(Math.trunc(limit), 2147483647))) : undefined;
    const signal = timeout && context?.signal ? AbortSignal.any([timeout, context.signal]) : (timeout ?? context?.signal);
    signal?.throwIfAborted();
    const pooled = !context?.signal && !handle.inUse;
    if (pooled) handle.inUse = true;
    const connect = () => connectInstance(handle.instance, handle.restricted && handle.mode === 'motherduck');
    let connection = pooled ? handle.connection : await connect();
    const interrupt = () => connection.interrupt();
    signal?.addEventListener('abort', interrupt, { once: true });
    let closed = false;
    const close = () => {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', interrupt);
        if (connection === handle.connection) handle.inUse = false;
        else connection.closeSync();
    };

    try {
        signal?.throwIfAborted();
        const configuredDatabase = context?.database?.trim();
        const database = (handle.mode === 'motherduck' ? configuredDatabase?.replace(/^md:/i, '') : configuredDatabase) || undefined;
        const schema = context?.schema?.trim();
        if (!database && !schema) return { connection, close, signal };

        const current = (await connection.runAndReadAll('SELECT current_database() AS catalog, current_schema() AS schema')).getRowObjects()[0];
        signal?.throwIfAborted();
        const currentCatalog = String(current.catalog);
        const sameCatalog = !database || database.toLowerCase() === currentCatalog.toLowerCase();
        if (sameCatalog && (!schema || schema.toLowerCase() === String(current.schema).toLowerCase())) return { connection, close, signal };

        // Never change the pooled connection's namespace.
        if (pooled) {
            connection = await connect();
            handle.inUse = false;
            signal?.throwIfAborted();
        }
        await connection.run(`USE ${quoteIdentifier(database ?? currentCatalog)}.${quoteIdentifier(schema || 'main')}`);
        signal?.throwIfAborted();
        return { connection, close, signal };
    } catch (error) {
        close();
        throw error;
    }
}

export async function executeDuckDbQuery<Row = any>(
    handle: DuckDbConnectionHandle,
    sql: string,
    params?: DriverQueryParams,
    context?: DriverQueryContext,
): Promise<QueryResult<Row>> {
    const { sql: compiledSql, params: compiledParams } = normalizeParams(sql, params);
    const limitedSql = isReadStatement(compiledSql) ? enforceSelectLimit(compiledSql, DEFAULT_MAX_RESULT_ROWS) : compiledSql;
    const started = Date.now();
    const { connection, close, signal } = await duckDbQueryConnection(handle, context);
    try {
        const plan = await prepareResult(connection, limitedSql, compiledParams);
        if (signal?.aborted) {
            plan?.statement.destroySync();
            signal.throwIfAborted();
        }
        const reader = plan ? await plan.statement.runAndReadAll().finally(() => plan.statement.destroySync()) : await connection.runAndReadAll(limitedSql, compiledParams as any);
        const rows = toRows<Row>(reader);
        return {
            rows,
            rowCount: rows.length || reader.rowsChanged || 0,
            columns: resultColumns(reader, plan?.variants ?? new Set()),
            limited: isReadStatement(compiledSql) && rows.length >= DEFAULT_MAX_RESULT_ROWS,
            limit: isReadStatement(compiledSql) ? DEFAULT_MAX_RESULT_ROWS : undefined,
            tookMs: Date.now() - started,
        };
    } finally {
        close();
    }
}

export async function executeDuckDbQueryRowStream<Row = any>(
    handle: DuckDbConnectionHandle,
    sql: string,
    params?: DriverQueryParams,
    context?: DriverQueryContext,
): Promise<DriverRowCursor<Row>> {
    const { sql: compiledSql, params: compiledParams } = normalizeParams(sql, params);
    const started = Date.now();
    const { connection, close, signal } = await duckDbQueryConnection(handle, context);
    try {
        const plan = await prepareResult(connection, compiledSql, compiledParams);
        if (signal?.aborted) {
            plan?.statement.destroySync();
            signal.throwIfAborted();
        }
        const result = plan ? await plan.statement.stream().finally(() => plan.statement.destroySync()) : await connection.stream(compiledSql, compiledParams as any);
        const rows = (async function* () {
            try {
                for await (const chunk of result.yieldConvertedRows(duckDbResultValue)) {
                    for (const row of chunk) {
                        signal?.throwIfAborted();
                        yield row as Row;
                    }
                }
            } finally {
                close();
            }
        })();
        return { rows, rowCount: null, columns: resultColumns(result, plan?.variants ?? new Set()), limited: false, tookMs: Date.now() - started, close };
    } catch (error) {
        close();
        throw error;
    }
}

export async function getDuckDbDatabases(handle: DuckDbConnectionHandle) {
    const result = await executeDuckDbQuery<{ database_name?: string; name?: string }>(handle, 'SHOW DATABASES');
    return result.rows
        .map(row => row.database_name ?? row.name)
        .filter((name): name is string => Boolean(name))
        .map(name => ({ label: name, value: name }));
}

function duckDbObjectName(schema: string, table: string) {
    return schema === 'main' ? table : `${schema}.${table}`;
}

export async function getDuckDbSchema(handle: DuckDbConnectionHandle, database?: string, schema?: string | null): Promise<ConnectionSchemaMap> {
    const { connection, close } = await duckDbQueryConnection(handle, { database });
    try {
        const reader = await connection.runAndReadAll(
            `
                SELECT table_schema, table_name, list(column_name ORDER BY ordinal_position) AS columns
                FROM information_schema.columns
                WHERE table_catalog = current_database()
                  ${schema ? 'AND table_schema = ?' : ''}
                GROUP BY table_schema, table_name
                ORDER BY table_schema, table_name
            `,
            schema ? [schema] : [],
        );
        const rows = toRows<{ table_schema: string; table_name: string; columns: string[] }>(reader);
        return Object.fromEntries(rows.map(row => [duckDbObjectName(row.table_schema, row.table_name), row.columns]));
    } finally {
        close();
    }
}

export async function getDuckDbTables(handle: DuckDbConnectionHandle, database?: string | null, tableType?: 'BASE TABLE' | 'VIEW', schema?: string | null) {
    const clauses: string[] = [];
    if (database?.trim()) {
        clauses.push(`table_catalog = ${quoteLiteral(database.trim())}`);
    }
    if (schema?.trim()) {
        clauses.push(`table_schema = ${quoteLiteral(schema.trim())}`);
    }
    if (tableType) {
        clauses.push(`table_type = ${quoteLiteral(tableType)}`);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await executeDuckDbQuery<{ table_catalog: string; table_schema: string; table_name: string; table_type: string }>(
        handle,
        `
            SELECT table_catalog, table_schema, table_name, table_type
            FROM information_schema.tables
            ${where}
            ORDER BY table_catalog, table_schema, table_name
        `,
    );

    return result.rows.map(row => ({
        name: duckDbObjectName(row.table_schema, row.table_name),
        database: row.table_catalog,
        schema: row.table_schema,
        comment: null,
        engine: row.table_type,
    }));
}

export async function getDuckDbTableColumns(handle: DuckDbConnectionHandle, database: string, table: string): Promise<TableColumnInfo[]> {
    const { schema, tableName } = parseDuckDbTableReference(table);
    const result = await executeDuckDbQuery<{
        column_name: string;
        data_type: string;
        column_default: string | null;
        is_nullable: string | null;
        is_primary_key: boolean | null;
    }>(
        handle,
        `
            SELECT
                cols.column_name,
                cols.data_type,
                cols.column_default,
                cols.is_nullable,
                EXISTS (
                    SELECT 1
                    FROM information_schema.table_constraints tc
                    JOIN information_schema.key_column_usage kcu
                      ON tc.constraint_catalog = kcu.constraint_catalog
                     AND tc.constraint_schema = kcu.constraint_schema
                     AND tc.constraint_name = kcu.constraint_name
                    WHERE tc.constraint_type = 'PRIMARY KEY'
                      AND tc.table_catalog = cols.table_catalog
                      AND tc.table_schema = cols.table_schema
                      AND tc.table_name = cols.table_name
                      AND kcu.column_name = cols.column_name
                ) AS is_primary_key
            FROM information_schema.columns cols
            WHERE cols.table_catalog = ${quoteLiteral(database)}
              AND cols.table_schema = ${quoteLiteral(schema)}
              AND cols.table_name = ${quoteLiteral(tableName)}
            ORDER BY cols.ordinal_position
        `,
    );

    return result.rows.map(row => ({
        columnName: row.column_name,
        columnType: row.data_type,
        defaultExpression: row.column_default,
        nullable: row.is_nullable?.toUpperCase() === 'YES',
        isPrimaryKey: Boolean(row.is_primary_key),
    }));
}

export async function getDuckDbTableDdl(handle: DuckDbConnectionHandle, database: string, table: string): Promise<string | null> {
    const { schema, tableName } = parseDuckDbTableReference(table);
    const result = await executeDuckDbQuery<{ sql?: string }>(
        handle,
        `SELECT sql FROM duckdb_tables() WHERE database_name = ${quoteLiteral(database)} AND schema_name = ${quoteLiteral(schema)} AND table_name = ${quoteLiteral(tableName)}`,
    );
    return result.rows[0]?.sql ?? null;
}

export async function getDuckDbTableProperties(handle: DuckDbConnectionHandle, database: string, table: string): Promise<TablePropertiesRow | null> {
    const { schema, tableName } = parseDuckDbTableReference(table);
    const countResult = await executeDuckDbQuery<{ rowCount?: number | string }>(handle, `SELECT COUNT(*) AS rowCount FROM ${buildQualifiedTable(database, tableName, schema)}`);
    const rowCount = countResult.rows[0]?.rowCount;

    return {
        engine: 'duckdb',
        primaryKey: null,
        totalRows: typeof rowCount === 'number' ? rowCount : rowCount ? Number(rowCount) : null,
        totalBytes: null,
    };
}

export async function previewDuckDbTable(
    handle: DuckDbConnectionHandle,
    database: string,
    table: string,
    limit?: number,
    offset = 0,
    options?: TablePreviewOptions,
): Promise<QueryResult<Record<string, unknown>>> {
    const { schema, tableName } = parseDuckDbTableReference(table);
    const preview = buildTablePreviewClauses({
        ...options,
        dialect: 'duckdb',
        quoteIdentifier,
    });
    const normalizedLimit = normalizeTablePreviewLimit(limit);
    const normalizedOffset = normalizeTablePreviewOffset(offset);
    const qualifiedName = buildQualifiedTable(database, tableName, schema);
    const shouldCount = options?.countMode !== 'none';
    const countResult = shouldCount ? await executeDuckDbQuery<CountRow>(handle, `SELECT COUNT(*) AS totalRows FROM ${qualifiedName}${preview.whereSql}`, preview.params) : null;
    const unfilteredCountResult =
        shouldCount && preview.whereSql.length > 0 ? await executeDuckDbQuery<CountRow>(handle, `SELECT COUNT(*) AS totalRows FROM ${qualifiedName}`) : countResult;
    const result = await executeDuckDbQuery<Record<string, unknown>>(
        handle,
        `SELECT ${buildTableProjection(options?.columns ?? [], quoteIdentifier)} FROM ${qualifiedName}${preview.whereSql}${preview.orderBySql} LIMIT ? OFFSET ?`,
        [...(preview.params as unknown[]), normalizedLimit, normalizedOffset],
    );

    return {
        ...result,
        totalRows: countResult ? Number(countResult.rows[0]?.totalRows ?? 0) : null,
        unfilteredTotalRows: unfilteredCountResult ? Number(unfilteredCountResult.rows[0]?.totalRows ?? 0) : null,
        limited: true,
        limit: normalizedLimit,
    };
}

export function buildDuckDbTableReadQuery(database: string, table: string, options: Parameters<NonNullable<import('@dory/drivers/types').GetTableInfoAPI['openRows']>>[2]) {
    const { schema, tableName } = parseDuckDbTableReference(table);
    const clauses = buildTablePreviewClauses({ ...options, dialect: 'duckdb', quoteIdentifier });
    const projection = buildTableProjection(options.columns, quoteIdentifier);
    return {
        sql: `SELECT ${projection} FROM ${buildQualifiedTable(database, tableName, schema)}${clauses.whereSql}${clauses.orderBySql}`,
        params: clauses.params,
    };
}

export async function getDuckDbTableIndexes(): Promise<TableIndexInfo[]> {
    return [];
}

export async function renameDuckDbTable(handle: DuckDbConnectionHandle, database: string, table: string, nextName: string): Promise<void> {
    const { schema, tableName } = parseDuckDbTableReference(table);
    const normalizedNextName = nextName.trim();
    if (!normalizedNextName || normalizedNextName.includes('.')) {
        throw new Error('New table name must be an unqualified table name.');
    }

    await executeDuckDbQuery(handle, `ALTER TABLE ${buildQualifiedTable(database, tableName, schema)} RENAME TO ${quoteIdentifier(normalizedNextName)}`);
}

export function closeDuckDbConnection(handle: DuckDbConnectionHandle | null): void {
    if (!handle) return;
    handle.connection.closeSync();
    handle.instance.closeSync();
}

function parseDuckDbTableReference(table: string) {
    const [maybeSchema, maybeTable] = table.split('.');
    if (maybeTable) {
        return {
            schema: maybeSchema,
            tableName: maybeTable,
        };
    }
    return {
        schema: 'main',
        tableName: table,
    };
}

import { randomUUID } from 'node:crypto';
import type { AppViewConfig, ConnectionCall, Manifest, TableRef } from '@dory/app-protocol';
import type { DBService } from '@dory/database';
import { compileAppPreview, compileAppQuery, executeAppQuery } from '@dory/drivers/connection-app';
import type { BaseConnection } from '@dory/drivers/core';

type Scope = { organizationId: string; connectionId: string; appId: string };
export type CallContext = {
    scope: Scope;
    userId: string;
    db: DBService['apps'];
    page: string;
    target: NonNullable<Manifest['target']>;
    driver: string;
    canEditViews: boolean;
    canOpenSql: boolean;
    connection: () => Promise<BaseConnection>;
    signal: AbortSignal;
};

function requireAccess(ok: unknown, code = 'FORBIDDEN'): asserts ok {
    if (!ok) throw new Error(code);
}
function matches(a: TableRef, b: TableRef) {
    return a.database === b.database && a.schema === b.schema && a.table === b.table;
}
async function tables(connection: BaseConnection, { database, schema }: Omit<TableRef, 'table'>) {
    return (await connection.listTables(database))
        .filter(t => (!t.database || t.database === database) && t.schema === schema)
        .map(({ value }) => (schema && schema !== 'main' && value.startsWith(schema + '.') ? value.slice(schema.length + 1) : value));
}
function describe(connection: BaseConnection, { database, schema, table }: TableRef) {
    return connection.describeTable(database, schema && schema !== 'main' ? schema + '.' + table : table);
}
function checkMapping(config: AppViewConfig, fields: string[]) {
    const { source: _source, timeUnit: _unit, attributes, ...mapping } = config;
    for (const key of [...Object.values(mapping), ...(attributes ?? [])]) requireAccess(key === undefined || fields.includes(key), 'INVALID_FIELD');
}

export async function performConnectionCall(ctx: CallContext, call: ConnectionCall): Promise<unknown> {
    const { scope, db, userId, signal, driver, canEditViews } = ctx;
    const capabilities = ctx.target.capabilities;
    signal.throwIfAborted();
    const requireSchema = () => requireAccess(capabilities.includes('schema.read'));
    switch (call.method) {
        case 'listViews':
            requireSchema();
            return db.listViews(scope);
        case 'removeView':
            requireSchema();
            requireAccess(canEditViews);
            requireAccess(await db.removeView(scope, call.params), 'CONFLICT');
            return;
        case 'getViewState':
        case 'saveViewState': {
            const { viewId } = call.params;
            if (viewId) requireAccess(await db.view(scope, viewId), 'CONFLICT');
            const key = viewId ?? 'menu:' + ctx.page;
            if (call.method === 'getViewState') return db.viewState(scope, userId, key);
            return db.saveViewState(scope, userId, key, call.params.state);
        }
        case 'listDatabases': {
            requireSchema();
            requireAccess(canEditViews);
            const connection = await ctx.connection();
            const databases = await connection.listDatabases();
            if (driver !== 'duckdb') return databases.map(({ value: database }) => ({ database }));
            const entries: Omit<TableRef, 'table'>[] = [];
            for (const { value: database } of databases) {
                signal.throwIfAborted();
                const schemas = new Set((await connection.listTables(database)).map(t => t.schema));
                for (const schema of schemas) entries.push({ database, schema });
            }
            return entries;
        }
        case 'listTables':
            requireSchema();
            requireAccess(canEditViews);
            return tables(await ctx.connection(), call.params);
        case 'createView':
        case 'updateView':
        case 'describeTable':
        case 'preview': {
            requireSchema();
            const source = 'config' in call.params ? call.params.config.source : call.params;
            if (!canEditViews) {
                requireAccess(call.method === 'describeTable' && (await db.listViews(scope)).some(v => matches(v.config.source, source)));
            }
            const connection = await ctx.connection();
            if (call.method !== 'describeTable') {
                requireAccess((await tables(connection, source)).includes(source.table));
            }
            const columns = await describe(connection, source);
            requireAccess(columns.length, 'INVALID_FIELD');
            signal.throwIfAborted();
            if (call.method === 'describeTable') return columns.map(c => ({ name: c.columnName, type: c.columnType ?? 'unknown' }));
            if (call.method === 'preview') {
                requireAccess(capabilities.includes('data.read'));
                const result = await executeAppQuery(connection, compileAppPreview(driver, source, columns), signal);
                requireAccess('rows' in result, 'DRIVER_ERROR');
                return result.rows;
            }
            const { config } = call.params;
            checkMapping(
                config,
                columns.map(c => c.columnName),
            );
            // Validate native timestamp versus explicit Unix precision before persisting.
            try {
                compileAppQuery(driver, config, columns, { viewId: randomUUID(), from: 0, to: 1, limit: 1 });
            } catch {
                throw new Error('INVALID_FIELD');
            }
            const view = call.method === 'createView' ? await db.createView(scope, userId, call.params) : await db.updateView(scope, call.params);
            requireAccess(view, 'CONFLICT');
            return view;
        }
        case 'query':
        case 'aggregate':
        case 'explainQuery':
        case 'openSqlConsole': {
            requireAccess(capabilities.includes(call.method === 'aggregate' ? 'data.aggregate' : 'data.read'));
            if (call.method === 'openSqlConsole') requireAccess(ctx.canOpenSql);
            const binding = await db.view(scope, call.params.viewId);
            requireAccess(binding, 'CONFLICT');
            const connection = await ctx.connection();
            const columns = await describe(connection, binding.config.source);
            checkMapping(
                binding.config,
                columns.map(c => c.columnName),
            );
            signal.throwIfAborted();
            let statement;
            try {
                statement = compileAppQuery(driver, binding.config, columns, call.params);
            } catch {
                throw new Error('INVALID_FIELD');
            }
            const result = call.method === 'query' || call.method === 'aggregate' ? await executeAppQuery(connection, statement, signal) : statement.explain;
            requireAccess((await db.view(scope, binding.id))?.version === binding.version, 'CONFLICT');
            return result;
        }
    }
}

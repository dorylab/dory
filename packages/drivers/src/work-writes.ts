import { z } from 'zod';
import type { BaseConnection } from './core';
import type { DriverType } from './types';

// Keep the Unicode regex server-side. Tool JSON Schema cannot carry the JS /u flag.
const identifier = z
    .string()
    .min(1)
    .max(63)
    .refine(name => /^[\p{L}_][\p{L}\p{N}_ -]*$/u.test(name), 'Invalid database identifier')
    .describe('Start with a Unicode letter or underscore. Use only letters, numbers, underscores, spaces and hyphens.');
export const workImportInput = z.strictObject({ table: identifier, count: z.number().int().min(1).max(500) });
const value = z.union([z.string().max(8192), z.number(), z.boolean(), z.null()]);
const cells = z
    .array(z.strictObject({ column: identifier, value }))
    .min(1)
    .max(64);
const column = z.strictObject({
    name: identifier,
    type: z.enum(['integer', 'bigint', 'text', 'varchar', 'date', 'timestamp', 'boolean']),
    length: z.number().int().min(1).max(16383).optional(),
});
const table = { table: identifier, schema: identifier.optional() };
export const workWriteOperation = z.discriminatedUnion('kind', [
    z.strictObject({ ...table, kind: z.literal('insert'), columns: z.array(identifier).min(1).max(64), rows: z.array(z.array(value).min(1).max(64)).min(1).max(500) }),
    z.strictObject({ ...table, kind: z.literal('update'), set: cells, where: cells }),
    z.strictObject({ ...table, kind: z.literal('delete'), where: cells }),
    z.strictObject({ ...table, kind: z.literal('createTable'), columns: z.array(column).min(1).max(64) }),
    z.strictObject({ ...table, kind: z.literal('addColumn'), column }),
    z.strictObject({ ...table, kind: z.literal('renameColumn'), column: identifier, to: identifier }),
    z.strictObject({ ...table, kind: z.literal('widenColumn'), column: identifier, length: z.number().int().min(2).max(16383) }),
    z.strictObject({ ...table, kind: z.literal('createIndex'), index: identifier, columns: z.array(identifier).min(1).max(16) }),
    z.strictObject({ ...table, kind: z.literal('renameIndex'), index: identifier, to: identifier }),
]);
export const workWriteInput = z.strictObject({
    connectionId: z.string().min(1).max(256),
    database: identifier,
    operations: z.array(workWriteOperation).min(1).max(12),
});

const common = ['insert', 'update', 'delete', 'createTable', 'addColumn', 'renameColumn', 'createIndex'];
const extended = [...common, 'widenColumn', 'renameIndex'];
// Explicit opt-in. A shared wire protocol is not evidence of matching write semantics.
export const workWriteCapabilities: Record<DriverType, readonly string[]> = {
    mysql: extended,
    mariadb: extended,
    postgres: extended,
    sqlite: common,
    duckdb: common,
    neon: [],
    supabase: [],
    clickhouse: ['insert', 'update', 'delete', 'createTable', 'addColumn', 'renameColumn'],
    'cloudflare-d1': [],
    oracle: [],
    sqlserver: [],
    snowflake: [],
    starrocks: [],
    doris: [],
};

export function workDatabaseAllowed(type: DriverType, database: string) {
    return Boolean(
        workWriteCapabilities[type]?.length &&
        identifier.safeParse(database).success &&
        !/^(mysql|sys|information_schema|performance_schema|template[01]|system|temp)$/i.test(database) &&
        (type !== 'sqlite' || database === 'main'),
    );
}

type Scalar = z.infer<typeof value>;
type Statement = {
    kind: string;
    table: string;
    sql: string;
    params: Scalar[];
    paramLabels?: string[];
    estimate?: number;
    check?: { sql: string; params: string[]; expected: string };
};
function requireSupported(ok: unknown): asserts ok {
    if (!ok) throw new Error('Unsupported or unverifiable Work write. No SQL submitted.');
}

export async function compileWorkWrites(driver: BaseConnection, raw: unknown): Promise<Statement[]> {
    const { database, operations } = workWriteInput.parse(raw);
    const type = driver.config.type;
    requireSupported(workDatabaseAllowed(type, database) && JSON.stringify(raw).length <= 256000);
    const click = type === 'clickhouse';
    const mysql = type === 'mysql' || type === 'mariadb';
    const pg = type === 'postgres';
    const duck = type === 'duckdb';
    const quote = mysql || click ? '`' : '"';
    const q = (name: string) => {
        requireSupported(name.trim() === name && (!pg || Buffer.byteLength(name) <= 63));
        return quote + name + quote;
    };
    const output: Statement[] = [];
    for (const op of operations) {
        requireSupported(workWriteCapabilities[type].includes(op.kind));
        const schema = op.schema ?? (pg ? 'public' : 'main');
        requireSupported((pg || duck || !op.schema || op.schema === database) && !/^(pg_|information_schema$|sqlite_)/i.test(schema) && !/^sqlite_/i.test(op.table));
        const target = [...(pg ? [] : [database]), ...(pg || duck ? [schema] : []), op.table].map(q).join('.');
        const params: Scalar[] = [];
        const paramLabels: string[] = [];
        const bind = (v: Scalar, column: string) => {
            if (click && v === null) return 'NULL';
            paramLabels.push(column);
            if (click) {
                const kind = typeof v === 'number' ? (Number.isSafeInteger(v) ? 'Int64' : 'Float64') : typeof v === 'boolean' ? 'Bool' : 'String';
                return '{p' + params.push(v) + ':' + kind + '}';
            }
            params.push(type === 'sqlite' && typeof v === 'boolean' ? Number(v) : v);
            return pg ? '$' + params.length : '?';
        };
        const definitions = (c: z.infer<typeof column>) => {
            requireSupported(c.type === 'varchar' ? duck || c.length !== undefined : c.length === undefined);
            if (click) {
                const kind = { integer: 'Int32', bigint: 'Int64', text: 'String', varchar: '', date: 'Date', timestamp: 'DateTime', boolean: 'Bool' }[c.type];
                requireSupported(kind);
                return q(c.name) + ' Nullable(' + kind + ')';
            }
            return q(c.name) + ' ' + c.type.toUpperCase() + (c.length ? '(' + c.length + ')' : '');
        };
        const condition = (filters: z.infer<typeof cells>) =>
            filters.map(c => (click ? '' : q(op.table) + '.') + q(c.column) + (c.value === null ? ' IS NULL' : ' = ' + bind(c.value, 'WHERE ' + c.column))).join(' AND ');
        const step: Statement = { kind: op.kind, table: target, params, sql: '' };
        const check = async (sql: string, values: string[]) => {
            const { rows } = await driver.queryWithContext<{ current_value: string | number }>(sql, { database, params: values, prepared: true });
            requireSupported(rows.length === 1 && rows[0].current_value != null);
            step.check = { sql, params: values, expected: String(rows[0].current_value) };
            return step.check.expected;
        };
        if (click && op.kind !== 'createTable') {
            const sql = 'SELECT engine AS current_value FROM system.tables WHERE database={p1:String} AND name={p2:String}';
            const { rows } = await driver.queryWithContext<{ current_value: string }>(sql, { database, params: { p1: database, p2: op.table } });
            requireSupported(rows[0]?.current_value === 'MergeTree');
            step.check = { sql, params: [database, op.table], expected: 'MergeTree' };
        }
        switch (op.kind) {
            case 'insert': {
                const rows = op.rows.map(row => {
                    requireSupported(row.length === op.columns.length);
                    const values = row.map((value, i) => bind(value, op.columns[i])).join(', ');
                    return click ? 'SELECT ' + values : '(' + values + ')';
                });
                step.sql = `INSERT INTO ${target} (${op.columns.map(q).join(', ')}) ${click ? rows.join(' UNION ALL ') : 'VALUES ' + rows.join(', ')}`;
                step.estimate = rows.length;
                break;
            }
            case 'update':
            case 'delete': {
                const assignments = op.kind === 'update' ? op.set.map(c => q(c.column) + ' = ' + bind(c.value, c.column)).join(', ') : null;
                const offset = params.length;
                const where = condition(op.where);
                const command = click
                    ? 'ALTER TABLE ' + target + (assignments ? ' UPDATE ' + assignments : ' DELETE')
                    : assignments
                      ? 'UPDATE ' + target + ' SET ' + assignments
                      : 'DELETE FROM ' + target;
                step.sql = command + ' WHERE ' + where + (click ? ' SETTINGS mutations_sync=2' : '');
                const countSql = `SELECT COUNT(*) AS estimated FROM ${target} WHERE ${pg ? where.replace(/\$(\d+)/g, (_, n) => '$' + (Number(n) - offset)) : where}`;
                const result = await driver.queryWithContext<{ estimated: number | string }>(countSql, {
                    database,
                    params: click ? clickParams(params) : params.slice(offset),
                    prepared: true,
                    statementTimeoutMs: 10000,
                });
                if (Number.isSafeInteger(Number(result.rows[0]?.estimated))) step.estimate = Number(result.rows[0].estimated);
                break;
            }
            case 'createTable':
                step.sql = `CREATE TABLE ${target} (${op.columns.map(definitions).join(', ')})` + (click ? ' ENGINE = MergeTree ORDER BY tuple()' : '');
                break;
            case 'addColumn':
                step.sql = `ALTER TABLE ${target} ADD COLUMN ${definitions(op.column)}`;
                break;
            case 'renameColumn':
                step.sql = `ALTER TABLE ${target} RENAME COLUMN ${q(op.column)} TO ${q(op.to)}`;
                break;
            case 'widenColumn': {
                // MODIFY replaces the definition, so reject any attribute we cannot preserve.
                const length = await check(
                    pg
                        ? "SELECT character_maximum_length AS current_value FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 AND column_name=$3 AND data_type='character varying' AND domain_name IS NULL"
                        : "SELECT c.character_maximum_length AS current_value FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name) WHERE c.table_schema=? AND c.table_name=? AND c.column_name=? AND c.data_type='varchar' AND c.is_nullable='YES' AND " +
                              (type === 'mariadb' ? "(c.column_default IS NULL OR c.column_default='NULL')" : 'c.column_default IS NULL') +
                              " AND c.extra='' AND c.column_comment='' AND c.collation_name=t.table_collation",
                    [pg ? schema : database, op.table, op.column],
                );
                requireSupported(Number(length) > 0 && Number(length) < op.length);
                step.sql = `ALTER TABLE ${target} ${pg ? 'ALTER' : 'MODIFY'} COLUMN ${q(op.column)} ${pg ? 'TYPE ' : ''}VARCHAR(${op.length})`;
                break;
            }
            case 'createIndex':
                step.sql = `CREATE INDEX ${type === 'sqlite' ? q(database) + '.' : ''}${q(op.index)} ON ${type === 'sqlite' ? q(op.table) : target} (${op.columns.map(q).join(', ')})`;
                break;
            case 'renameIndex':
                if (pg) {
                    await check('SELECT indexname AS current_value FROM pg_catalog.pg_indexes WHERE schemaname=$1 AND tablename=$2 AND indexname=$3', [schema, op.table, op.index]);
                    step.sql = `ALTER INDEX ${q(schema)}.${q(op.index)} RENAME TO ${q(op.to)}`;
                } else step.sql = `ALTER TABLE ${target} RENAME INDEX ${q(op.index)} TO ${q(op.to)}`;
                break;
        }
        if (click) requireSupported(JSON.stringify(params).length <= 8000);
        if (paramLabels.length) step.paramLabels = paramLabels;
        output.push(step);
    }
    return output;
}

function clickParams(params: Scalar[]) {
    return Object.fromEntries(params.map((v, i) => ['p' + (i + 1), v]));
}
export async function executeWorkStep(driver: BaseConnection, database: string, step: Statement, queryId: string, onSubmit?: () => void) {
    const click = driver.config.type === 'clickhouse';
    const { check } = step;
    if (check) {
        const { rows } = await driver.queryWithContext<{ current_value: string | number }>(check.sql, {
            database,
            params: click ? clickParams(check.params) : check.params,
            prepared: true,
        });
        if (rows.length !== 1 || String(rows[0].current_value) !== check.expected) throw new Error('WORK_METADATA_CHANGED');
    }
    onSubmit?.();
    const result = await driver.queryWithContext<{ Count?: number | string }>(step.sql, {
        database,
        params: click ? clickParams(step.params) : step.params.length ? step.params : undefined,
        prepared: true,
        queryId,
        statementTimeoutMs: 60000,
    });
    const count = click ? undefined : driver.config.type === 'duckdb' ? Number(result.rows[0]?.Count) : result.rowCount;
    const warnings = Number(result.statistics?.warningStatus);
    return { affected: ['insert', 'update', 'delete'].includes(step.kind) && Number.isSafeInteger(count) ? count : undefined, warnings: warnings > 0 ? warnings : undefined };
}

// Inspect grants using the actual pooled principal. The server still enforces
// table/column rights on every statement. An indeterminate source cannot expand a grant.
export async function listWorkWriteDatabases(driver: BaseConnection, selected?: string[]) {
    const { type } = driver.config;
    const databases = (await driver.listDatabases()).map(db => db.value).filter(name => workDatabaseAllowed(type, name) && (!selected || selected.includes(name)));
    if (!databases.length) return [];
    switch (type) {
        case 'sqlite': {
            const { access, constants } = await import('node:fs/promises');
            if (!driver.config.path) return [];
            await access(driver.config.path, constants.W_OK);
            const { rows } = await driver.query<{ query_only: number }>('PRAGMA query_only');
            return rows[0]?.query_only === 0 ? databases : [];
        }
        case 'duckdb': {
            const { rows } = await driver.query<{ name: string }>('SELECT database_name AS name FROM duckdb_databases() WHERE NOT readonly AND NOT internal');
            return databases.filter(name => rows.some(row => row.name === name));
        }
        case 'postgres': {
            const names: string[] = [];
            for (const database of databases) {
                const { rows } = await driver
                    .queryWithContext<{ writable: boolean }>(
                        `SELECT current_database()=$1 AND current_setting('transaction_read_only')='off'
                    AND (EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
                        AND has_schema_privilege(n.oid,'CREATE'))
                    OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
                        WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND c.relkind IN ('r','p')
                        AND has_schema_privilege(n.oid,'USAGE') AND has_table_privilege(c.oid,'INSERT,UPDATE,DELETE'))) AS writable`,
                        { database, params: [database] },
                    )
                    .catch((error: unknown) => {
                        if ((error as { code?: string })?.code === '42501') return { rows: [] };
                        throw error;
                    });
                if (rows[0]?.writable) names.push(database);
            }
            return names;
        }
        case 'mariadb':
        case 'mysql': {
            const { rows } = await driver.query<{ name: string }>(`SELECT s.schema_name AS name FROM information_schema.schemata s
                WHERE @@global.read_only=0 AND EXISTS (
                    SELECT 1 FROM (
                        SELECT grantee,privilege_type,NULL AS db FROM information_schema.user_privileges
                        UNION ALL SELECT grantee,privilege_type,table_schema FROM information_schema.schema_privileges
                        UNION ALL SELECT grantee,privilege_type,table_schema FROM information_schema.table_privileges
                    ) grants_for_user WHERE REPLACE(grantee,CHAR(39),'')=CURRENT_USER()
                    AND (db IS NULL OR db=s.schema_name) AND privilege_type IN ('INSERT','UPDATE','DELETE','CREATE','ALTER','INDEX')
                )`);
            return databases.filter(name => rows.some(row => row.name === name));
        }
        case 'clickhouse': {
            try {
                const { rows } = await driver.query<{ name: string }>(`SELECT name FROM system.databases WHERE getSetting('readonly')=0 AND
                (name IN (SELECT database FROM system.grants WHERE (user_name=currentUser() OR role_name IN enabledRoles())
                    AND is_partial_revoke=0 AND access_type IN ('CREATE TABLE','INSERT','ALTER UPDATE','ALTER DELETE','ALTER ADD COLUMN','ALTER RENAME COLUMN'))
                OR EXISTS (SELECT 1 FROM system.grants WHERE (user_name=currentUser() OR role_name IN enabledRoles()) AND database IS NULL
                    AND is_partial_revoke=0 AND access_type IN ('CREATE TABLE','INSERT','ALTER UPDATE','ALTER DELETE','ALTER ADD COLUMN','ALTER RENAME COLUMN')))`);
                return databases.filter(name => rows.some(row => row.name === name));
            } catch (error) {
                // SELECT-only accounts may lack access to system.grants. Never infer write access.
                if (error instanceof Error && 'code' in error && String(error.code) === '497') return [];
                throw error;
            }
        }
        default:
            return [];
    }
}

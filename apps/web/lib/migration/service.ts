import { ensureConnectionPoolForUser } from '@/lib/connection/utils';
import type { MigrationConfig, MigrationResult, MigrationTableResult } from './types';

const SYSTEM_DATABASES = new Set([
    'information_schema',
    'mysql',
    'performance_schema',
    'sys',
    'postgres',
    'template0',
    'template1',
    'system',
    'main',
]);

type Dialect = 'mysql' | 'postgres' | 'sqlite' | 'duckdb' | 'clickhouse' | 'snowflake' | 'sqlserver';

function detectDialect(type: string): Dialect {
    const value = (type || '').toLowerCase();
    if (value.includes('mysql') || value.includes('mariadb')) return 'mysql';
    if (value.includes('postgres') || value.includes('neon') || value.includes('supabase')) return 'postgres';
    if (value.includes('sqlite')) return 'sqlite';
    if (value.includes('duckdb')) return 'duckdb';
    if (value.includes('clickhouse')) return 'clickhouse';
    if (value.includes('snowflake')) return 'snowflake';
    if (value.includes('sqlserver') || value.includes('mssql')) return 'sqlserver';
    return 'mysql';
}

function quoteIdentifier(name: string, dialect: Dialect): string {
    const value = String(name);
    if (dialect === 'mysql') return `\`${value.replace(/`/g, '``')}\``;
    if (dialect === 'sqlserver') return `[${value.replace(/]/g, ']]')}]`;
    return `"${value.replace(/"/g, '""')}"`;
}

function databaseNames(databases: Array<{ name?: string; value?: string; label?: string }>): string[] {
    return databases.map(item => item.name ?? item.value ?? item.label ?? '').filter(Boolean);
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export async function executeMigration(userId: string, organizationId: string, config: MigrationConfig): Promise<MigrationResult> {
    const startedAt = Date.now();
    const tableResults: MigrationTableResult[] = [];
    const result: MigrationResult = {
        success: false,
        scope: config.scope,
        databasesProcessed: 0,
        tablesProcessed: 0,
        tablesSucceeded: 0,
        tablesFailed: 0,
        rowsMigrated: 0,
        tableResults,
        durationMs: 0,
        error: null,
    };

    const [sourcePool, targetPool] = await Promise.all([
        ensureConnectionPoolForUser(userId, organizationId, config.source.connectionId, config.source.identityId ?? null),
        ensureConnectionPoolForUser(userId, organizationId, config.target.connectionId, config.target.identityId ?? null),
    ]);

    const source = sourcePool.entry.instance;
    const target = targetPool.entry.instance;
    const sourceDialect = detectDialect((source as { config?: { type?: string } }).config?.type ?? '');
    const targetDialect = detectDialect((target as { config?: { type?: string } }).config?.type ?? '');

    if (sourceDialect !== targetDialect) {
        result.error = `Cross-dialect migration is not supported (${sourceDialect} -> ${targetDialect}).`;
        result.durationMs = Date.now() - startedAt;
        return result;
    }

    const dialect = sourceDialect;
    let sourceDatabases: string[];

    if (config.scope === 'instance') {
        const all = await source.listDatabases();
        sourceDatabases = config.databases?.length
            ? config.databases
            : databaseNames(all).filter(name => !SYSTEM_DATABASES.has(name.toLowerCase()));
    } else {
        sourceDatabases = config.source.database ? [config.source.database] : [];
    }

    if (!sourceDatabases.length) {
        result.error = 'No source databases selected for migration.';
        result.durationMs = Date.now() - startedAt;
        return result;
    }

    for (const sourceDatabase of sourceDatabases) {
        const targetDatabase = config.target.database || sourceDatabase;
        result.databasesProcessed += 1;

        let tables: string[];
        if (config.scope === 'table' && config.tables?.length) {
            tables = config.tables;
        } else {
            const rows = await source.listTablesOnly(sourceDatabase);
            tables = rows.map(row => row.name).filter(Boolean);
        }

        const existingTargetTables = new Set(
            (await target.listTablesOnly(targetDatabase)).map(row => row.name).filter(Boolean),
        );

        for (const table of tables) {
            const tableResult: MigrationTableResult = {
                sourceDatabase,
                targetDatabase,
                table,
                status: 'success',
                rowsMigrated: 0,
                error: null,
            };
            result.tablesProcessed += 1;

            try {
                if (config.includeSchema) {
                    const tableExists = existingTargetTables.has(table);
                    if (tableExists && config.dropExisting) {
                        await target.command(
                            `DROP TABLE IF EXISTS ${quoteIdentifier(targetDatabase, dialect)}.${quoteIdentifier(table, dialect)}`,
                            undefined,
                            { database: targetDatabase },
                        );
                        existingTargetTables.delete(table);
                    }
                    if (!existingTargetTables.has(table)) {
                        const profile = await source.getTableProfile(sourceDatabase, table);
                        if (!profile.ddl) {
                            throw new Error(`Unable to read DDL for table ${table}.`);
                        }
                        await target.command(profile.ddl, undefined, { database: targetDatabase });
                        existingTargetTables.add(table);
                    }
                }

                if (config.includeData) {
                    const columns = await source.describeTable(sourceDatabase, table);
                    const columnNames = columns.map(column => column.columnName).filter(Boolean);
                    if (!columnNames.length) {
                        throw new Error(`Unable to read columns for table ${table}.`);
                    }

                    const batchSize = Math.min(Math.max(config.batchSize || 1000, 1), 10000);
                    const quotedSourceTable = `${quoteIdentifier(sourceDatabase, dialect)}.${quoteIdentifier(table, dialect)}`;
                    const quotedTargetTable = `${quoteIdentifier(targetDatabase, dialect)}.${quoteIdentifier(table, dialect)}`;
                    const quotedColumns = columnNames.map(name => quoteIdentifier(name, dialect)).join(', ');
                    let offset = 0;

                    for (;;) {
                        const batch = await source.query(
                            `SELECT * FROM ${quotedSourceTable} LIMIT ? OFFSET ?`,
                            [batchSize, offset],
                            { database: sourceDatabase },
                        );
                        const rows = batch.rows ?? [];
                        if (!rows.length) break;

                        const placeholders = rows.map(() => `(${columnNames.map(() => '?').join(', ')})`).join(', ');
                        const values = rows.flatMap(row => columnNames.map(name => row[name] ?? null));
                        await target.command(
                            `INSERT INTO ${quotedTargetTable} (${quotedColumns}) VALUES ${placeholders}`,
                            values,
                            { database: targetDatabase },
                        );

                        tableResult.rowsMigrated += rows.length;
                        result.rowsMigrated += rows.length;
                        offset += rows.length;
                        if (rows.length < batchSize) break;
                    }
                }

                result.tablesSucceeded += 1;
            } catch (error) {
                tableResult.status = 'failed';
                tableResult.error = errorMessage(error);
                result.tablesFailed += 1;
            }

            tableResults.push(tableResult);
        }
    }

    result.success = result.tablesFailed === 0 && result.tablesProcessed > 0;
    result.durationMs = Date.now() - startedAt;
    return result;
}

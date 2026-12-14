import type { GetTableInfoAPI, TablePreviewOptions } from '@dory/drivers/types';
import type { TableIndexInfo, TablePropertiesRow, TableStats } from '@dory/drivers/types';
import { buildTablePreviewClauses, buildTableProjection, normalizeTablePreviewLimit, normalizeTablePreviewOffset } from '../../shared/table-preview-query';
import type { PostgresDatasource } from '../datasource';

type TableIdentityRow = {
    oid?: number;
    schemaName?: string;
    tableName?: string;
    relkind?: string;
    accessMethod?: string | null;
    comment?: string | null;
    totalRows?: number | string | null;
    totalBytes?: number | string | null;
    primaryKey?: string | null;
    partitionKey?: string | null;
};

type TableColumnRow = {
    columnName?: string;
    dataType?: string;
    isNullable?: string;
    columnDefault?: string | null;
};

type ViewDefRow = {
    definition?: string | null;
};

type PartitionRow = {
    name?: string;
    rowCount?: number | string | null;
    compressedBytes?: number | string | null;
};

type TableIndexRow = {
    indexName?: string;
    method?: string | null;
    isPrimary?: boolean | null;
    isUnique?: boolean | null;
    sizeBytes?: number | string | null;
    definition?: string | null;
};

type IndexUsageRow = {
    indexName?: string;
    indexScans?: number | string | null;
    tupleReads?: number | string | null;
    tupleFetches?: number | string | null;
    sizeBytes?: number | string | null;
};

type VacuumStatRow = {
    lastVacuum?: string | null;
    lastAutovacuum?: string | null;
    lastAnalyze?: string | null;
    lastAutoanalyze?: string | null;
    deadTuples?: number | string | null;
    liveTuples?: number | string | null;
    modsSinceAnalyze?: number | string | null;
};

type CountRow = {
    totalRows?: number | string | null;
};

function toNumberOrNull(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    const parsed = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function parseTableName(table: string): { schema: string | null; name: string } {
    const trimmed = table.trim();
    const [schema, ...rest] = trimmed.split('.');
    if (!rest.length) {
        return { schema: null, name: schema };
    }
    return { schema, name: rest.join('.') };
}

function quoteIdentifier(value: string): string {
    return `"${value.replace(/"/g, '""')}"`;
}

async function getTableIdentity(datasource: PostgresDatasource, database: string, table: string) {
    const parsed = parseTableName(table);
    const result = await datasource.queryWithContext<TableIdentityRow>(
        `
            SELECT
                c.oid,
                n.nspname AS "schemaName",
                c.relname AS "tableName",
                c.relkind AS relkind,
                am.amname AS "accessMethod",
                obj_description(c.oid, 'pg_class') AS comment,
                COALESCE(s.n_live_tup, c.reltuples) AS "totalRows",
                pg_total_relation_size(c.oid) AS "totalBytes",
                (
                    SELECT string_agg(a.attname, ', ' ORDER BY a.attnum)
                    FROM pg_index i
                    JOIN pg_attribute a
                      ON a.attrelid = i.indrelid
                     AND a.attnum = ANY(i.indkey)
                    WHERE i.indrelid = c.oid
                      AND i.indisprimary
                ) AS "primaryKey",
                CASE
                    WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid)
                    ELSE NULL
                END AS "partitionKey"
            FROM pg_class c
            JOIN pg_namespace n
              ON n.oid = c.relnamespace
            LEFT JOIN pg_am am
              ON am.oid = c.relam
            LEFT JOIN pg_stat_user_tables s
              ON s.relid = c.oid
            WHERE n.nspname = COALESCE($1, current_schema())
              AND c.relname = $2
              AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
            LIMIT 1
        `,
        {
            database,
            params: [parsed.schema, parsed.name],
        },
    );

    return result.rows[0] ?? null;
}

async function getTableProperties(datasource: PostgresDatasource, database: string, table: string): Promise<TablePropertiesRow | null> {
    const identity = await getTableIdentity(datasource, database, table);
    if (!identity) {
        return null;
    }

    return {
        engine: identity.accessMethod ?? identity.relkind ?? null,
        comment: identity.comment ?? null,
        primaryKey: identity.primaryKey ?? null,
        sortingKey: null,
        partitionKey: identity.partitionKey ?? null,
        samplingKey: null,
        storagePolicy: null,
        totalRows: toNumberOrNull(identity.totalRows),
        totalBytes: toNumberOrNull(identity.totalBytes),
    };
}

async function getTableDDL(datasource: PostgresDatasource, database: string, table: string): Promise<string | null> {
    const identity = await getTableIdentity(datasource, database, table);
    if (!identity) {
        return null;
    }

    const schemaName = identity.schemaName ?? 'public';
    const tableName = identity.tableName ?? table;
    const qualifiedName = `"${schemaName.replace(/"/g, '""')}"."${tableName.replace(/"/g, '""')}"`;

    if (identity.relkind === 'v' || identity.relkind === 'm') {
        const viewDefinition = await datasource.queryWithContext<ViewDefRow>('SELECT pg_get_viewdef($1::regclass, true) AS definition', {
            database,
            params: [qualifiedName],
        });

        const definition = viewDefinition.rows[0]?.definition?.trim();
        if (!definition) {
            return null;
        }

        return `${identity.relkind === 'm' ? 'CREATE MATERIALIZED VIEW' : 'CREATE VIEW'} ${qualifiedName} AS\n${definition}`;
    }

    const columns = await datasource.queryWithContext<TableColumnRow>(
        `
            SELECT
                column_name AS "columnName",
                udt_name AS "dataType",
                is_nullable AS "isNullable",
                column_default AS "columnDefault"
            FROM information_schema.columns
            WHERE table_schema = $1
              AND table_name = $2
            ORDER BY ordinal_position
        `,
        {
            database,
            params: [schemaName, tableName],
        },
    );

    const columnLines = columns.rows.map(column => {
        const nullable = column.isNullable === 'NO' ? ' NOT NULL' : '';
        const defaultClause = column.columnDefault ? ` DEFAULT ${column.columnDefault}` : '';
        return `    "${(column.columnName ?? '').replace(/"/g, '""')}" ${column.dataType}${defaultClause}${nullable}`;
    });

    if (identity.primaryKey) {
        const primaryKey = identity.primaryKey
            .split(',')
            .map(part => `"${part.trim().replace(/"/g, '""')}"`)
            .join(', ');
        columnLines.push(`    PRIMARY KEY (${primaryKey})`);
    }

    if (!columnLines.length) {
        return `CREATE TABLE ${qualifiedName} ();`;
    }

    return `CREATE TABLE ${qualifiedName} (\n${columnLines.join(',\n')}\n);`;
}

async function getTableStats(datasource: PostgresDatasource, database: string, table: string): Promise<TableStats | null> {
    const identity = await getTableIdentity(datasource, database, table);
    if (!identity?.oid) {
        return null;
    }

    const partitionResult = await datasource.queryWithContext<PartitionRow>(
        `
            SELECT
                child.relname AS name,
                COALESCE(stats.n_live_tup, child.reltuples) AS "rowCount",
                pg_total_relation_size(child.oid) AS "compressedBytes"
            FROM pg_inherits inh
            JOIN pg_class parent
              ON parent.oid = inh.inhparent
            JOIN pg_class child
              ON child.oid = inh.inhrelid
            LEFT JOIN pg_stat_user_tables stats
              ON stats.relid = child.oid
            WHERE parent.oid = $1
            ORDER BY child.relname
        `,
        {
            database,
            params: [identity.oid],
        },
    );

    const partitions = partitionResult.rows
        .filter(row => row.name)
        .map(row => ({
            name: row.name as string,
            rowCount: toNumberOrNull(row.rowCount) ?? 0,
            compressedBytes: toNumberOrNull(row.compressedBytes) ?? 0,
            uncompressedBytes: toNumberOrNull(row.compressedBytes) ?? 0,
        }));

    const totalBytes = toNumberOrNull(identity.totalBytes);

    const [indexUsageResult, vacuumResult] = await Promise.all([
        datasource.queryWithContext<IndexUsageRow>(
            `
                SELECT
                    idx.relname AS "indexName",
                    s.idx_scan AS "indexScans",
                    s.idx_tup_read AS "tupleReads",
                    s.idx_tup_fetch AS "tupleFetches",
                    pg_relation_size(idx.oid) AS "sizeBytes"
                FROM pg_index i
                JOIN pg_class idx ON idx.oid = i.indexrelid
                LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = idx.oid
                WHERE i.indrelid = $1
                ORDER BY COALESCE(s.idx_scan, 0) DESC
            `,
            { database, params: [identity.oid] },
        ),
        datasource.queryWithContext<VacuumStatRow>(
            `
                SELECT
                    last_vacuum AS "lastVacuum",
                    last_autovacuum AS "lastAutovacuum",
                    last_analyze AS "lastAnalyze",
                    last_autoanalyze AS "lastAutoanalyze",
                    n_dead_tup AS "deadTuples",
                    n_live_tup AS "liveTuples",
                    n_mod_since_analyze AS "modsSinceAnalyze"
                FROM pg_stat_user_tables
                WHERE relid = $1
                LIMIT 1
            `,
            { database, params: [identity.oid] },
        ),
    ]);

    const vacuumRow = vacuumResult.rows[0] ?? null;

    return {
        rowCount: toNumberOrNull(identity.totalRows),
        compressedBytes: totalBytes,
        uncompressedBytes: totalBytes,
        compressionRatio: null,
        partitionCount: partitions.length,
        partitions,
        partCount: partitions.length,
        avgPartSize: partitions.length && totalBytes ? totalBytes / partitions.length : totalBytes,
        maxPartSize: partitions.length ? Math.max(...partitions.map(partition => partition.compressedBytes)) : totalBytes,
        activeMutations: [],
        ttlExpression: null,
        totalBytes,
        rowEstimate: toNumberOrNull(identity.totalRows),
        indexUsage: indexUsageResult.rows
            .filter(row => row.indexName)
            .map(row => ({
                indexName: row.indexName as string,
                indexScans: toNumberOrNull(row.indexScans) ?? 0,
                tupleReads: toNumberOrNull(row.tupleReads) ?? 0,
                tupleFetches: toNumberOrNull(row.tupleFetches) ?? 0,
                sizeBytes: toNumberOrNull(row.sizeBytes),
            })),
        vacuumHealth: vacuumRow
            ? {
                  lastVacuum: vacuumRow.lastVacuum ?? null,
                  lastAutovacuum: vacuumRow.lastAutovacuum ?? null,
                  lastAnalyze: vacuumRow.lastAnalyze ?? null,
                  lastAutoanalyze: vacuumRow.lastAutoanalyze ?? null,
                  deadTuples: toNumberOrNull(vacuumRow.deadTuples),
                  liveTuples: toNumberOrNull(vacuumRow.liveTuples),
                  modsSinceAnalyze: toNumberOrNull(vacuumRow.modsSinceAnalyze),
              }
            : null,
    };
}

async function getTablePreview(datasource: PostgresDatasource, database: string, table: string, options?: TablePreviewOptions) {
    const parsed = parseTableName(table);
    const schemaName = parsed.schema?.trim() || 'public';
    const tableName = parsed.name.trim();
    const limit = normalizeTablePreviewLimit(options?.limit);
    const offset = normalizeTablePreviewOffset(options?.offset);
    const qualifiedName = `${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)}`;
    const preview = buildTablePreviewClauses({
        ...options,
        dialect: 'postgres',
        quoteIdentifier,
        parameterStart: 1,
    });
    const previewParams = preview.params as unknown[];
    const shouldCount = options?.countMode !== 'none';
    const countResult = shouldCount
        ? await datasource.queryWithContext<CountRow>(`SELECT COUNT(*) AS "totalRows" FROM ${qualifiedName}${preview.whereSql}`, {
              database,
              params: previewParams,
          })
        : null;
    const unfilteredCountResult =
        shouldCount && preview.whereSql.length > 0
            ? await datasource.queryWithContext<CountRow>(`SELECT COUNT(*) AS "totalRows" FROM ${qualifiedName}`, {
                  database,
                  params: [],
              })
            : countResult;
    const params = [...previewParams, limit, offset];
    const result = await datasource.queryWithContext<Record<string, unknown>>(
        `SELECT ${buildTableProjection(options?.columns ?? [], quoteIdentifier)} FROM ${qualifiedName}${preview.whereSql}${preview.orderBySql} LIMIT $${preview.nextParameterIndex} OFFSET $${preview.nextParameterIndex + 1}`,
        {
            database,
            params,
        },
    );

    return {
        ...result,
        totalRows: toNumberOrNull(countResult?.rows[0]?.totalRows),
        unfilteredTotalRows: toNumberOrNull(unfilteredCountResult?.rows[0]?.totalRows),
        limited: true,
        limit,
    };
}

async function openTableRows(datasource: PostgresDatasource, database: string, table: string, options: Parameters<NonNullable<GetTableInfoAPI['openRows']>>[2]) {
    const parsed = parseTableName(table);
    const qualifiedName = `${quoteIdentifier(parsed.schema?.trim() || 'public')}.${quoteIdentifier(parsed.name.trim())}`;
    const clauses = buildTablePreviewClauses({ ...options, dialect: 'postgres', quoteIdentifier, parameterStart: 1 });
    const projection = buildTableProjection(options.columns, quoteIdentifier);
    return datasource.openRowCursorWithContext<Record<string, unknown>>(`SELECT ${projection} FROM ${qualifiedName}${clauses.whereSql}${clauses.orderBySql}`, {
        database,
        params: clauses.params,
    });
}

async function getTableIndexes(datasource: PostgresDatasource, database: string, table: string): Promise<TableIndexInfo[]> {
    const identity = await getTableIdentity(datasource, database, table);
    if (!identity?.oid) {
        return [];
    }

    const result = await datasource.queryWithContext<TableIndexRow>(
        `
            SELECT
                idx.relname AS "indexName",
                am.amname AS method,
                i.indisprimary AS "isPrimary",
                i.indisunique AS "isUnique",
                pg_relation_size(idx.oid) AS "sizeBytes",
                pg_get_indexdef(idx.oid) AS definition
            FROM pg_index i
            JOIN pg_class idx
              ON idx.oid = i.indexrelid
            LEFT JOIN pg_am am
              ON am.oid = idx.relam
            WHERE i.indrelid = $1
            ORDER BY i.indisprimary DESC, idx.relname
        `,
        {
            database,
            params: [identity.oid],
        },
    );

    return result.rows
        .filter(row => row.indexName)
        .map(row => ({
            name: row.indexName as string,
            method: row.method ?? null,
            isPrimary: row.isPrimary ?? null,
            isUnique: row.isUnique ?? null,
            sizeBytes: toNumberOrNull(row.sizeBytes),
            definition: row.definition ?? null,
        }));
}

async function renameTable(datasource: PostgresDatasource, database: string, table: string, nextName: string): Promise<void> {
    const parsed = parseTableName(table);
    const schemaName = parsed.schema?.trim() || 'public';
    const tableName = parsed.name.trim();
    const normalizedNextName = nextName.trim();
    if (!normalizedNextName || normalizedNextName.includes('.')) {
        throw new Error('New table name must be an unqualified table name.');
    }

    await datasource.command(`ALTER TABLE ${quoteIdentifier(schemaName)}.${quoteIdentifier(tableName)} RENAME TO ${quoteIdentifier(normalizedNextName)}`, [], { database });
}

export function createPostgresTableInfoCapability(datasource: PostgresDatasource): GetTableInfoAPI {
    return {
        properties: (database, table) => getTableProperties(datasource, database, table),
        ddl: (database, table) => getTableDDL(datasource, database, table),
        stats: (database, table) => getTableStats(datasource, database, table),
        preview: (database, table, options) => getTablePreview(datasource, database, table, options),
        openRows: (database, table, options) => openTableRows(datasource, database, table, options),
        indexes: (database, table) => getTableIndexes(datasource, database, table),
        rename: (database, table, nextName) => renameTable(datasource, database, table, nextName),
    };
}

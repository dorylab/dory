import type { GetTableInfoAPI, TablePreviewOptions } from '@dory/drivers/types';
import type { TableIndexInfo, TablePropertiesRow, TableStats } from '@dory/drivers/types';
import { buildTablePreviewClauses, buildTableProjection, normalizeTablePreviewLimit, normalizeTablePreviewOffset } from '../../shared/table-preview-query';
import type { MySqlDatasource } from '../datasource';
import { parseMysqlTableReference, quoteMysqlQualifiedTable } from '../runtime';

type TableIdentityRow = {
    name?: string;
    tableType?: string | null;
    engine?: string | null;
    comment?: string | null;
    totalRows?: number | string | null;
    dataBytes?: number | string | null;
    indexBytes?: number | string | null;
};

type PrimaryKeyRow = {
    primaryKey?: string | null;
};

type PartitionRow = {
    name?: string | null;
    rowCount?: number | string | null;
    dataBytes?: number | string | null;
    indexBytes?: number | string | null;
};

type CreateStatementRow = Record<string, unknown>;

type CountRow = {
    totalRows?: number | string | null;
};

function toNumberOrNull(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    const parsed = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function resolveTableInput(database: string, table: string) {
    const parsed = parseMysqlTableReference(table);

    return {
        database: parsed.database ?? database,
        table: parsed.table,
    };
}

function toTotalBytes(row: { dataBytes?: unknown; indexBytes?: unknown }) {
    const dataBytes = toNumberOrNull(row.dataBytes);
    const indexBytes = toNumberOrNull(row.indexBytes);

    if (dataBytes === null && indexBytes === null) {
        return null;
    }

    return (dataBytes ?? 0) + (indexBytes ?? 0);
}

async function getTableIdentity(datasource: MySqlDatasource, database: string, table: string) {
    const target = resolveTableInput(database, table);

    const result = await datasource.queryWithContext<TableIdentityRow>(
        `
            SELECT
                table_name AS name,
                table_type AS tableType,
                CASE
                    WHEN table_type = 'VIEW' THEN 'VIEW'
                    ELSE engine
                END AS engine,
                table_comment AS comment,
                table_rows AS totalRows,
                data_length AS dataBytes,
                index_length AS indexBytes
            FROM information_schema.tables
            WHERE table_schema = ?
              AND table_name = ?
            LIMIT 1
        `,
        {
            database: target.database,
            params: [target.database, target.table],
        },
    );

    return {
        target,
        row: result.rows[0] ?? null,
    };
}

async function getPrimaryKey(datasource: MySqlDatasource, database: string, table: string) {
    const target = resolveTableInput(database, table);

    const result = await datasource.queryWithContext<PrimaryKeyRow>(
        `
            SELECT GROUP_CONCAT(column_name ORDER BY seq_in_index SEPARATOR ', ') AS primaryKey
            FROM information_schema.statistics
            WHERE table_schema = ?
              AND table_name = ?
              AND index_name = 'PRIMARY'
        `,
        {
            database: target.database,
            params: [target.database, target.table],
        },
    );

    return result.rows[0]?.primaryKey ?? null;
}

async function getTableProperties(datasource: MySqlDatasource, database: string, table: string): Promise<TablePropertiesRow | null> {
    const [{ row }, primaryKey] = await Promise.all([getTableIdentity(datasource, database, table), getPrimaryKey(datasource, database, table)]);

    if (!row) {
        return null;
    }

    return {
        engine: row.engine ?? null,
        comment: row.comment ?? null,
        primaryKey,
        sortingKey: null,
        partitionKey: null,
        samplingKey: null,
        storagePolicy: null,
        totalRows: toNumberOrNull(row.totalRows),
        totalBytes: toTotalBytes(row),
    };
}

function extractCreateStatement(row?: CreateStatementRow | null): string | null {
    if (!row) return null;

    for (const [key, value] of Object.entries(row)) {
        if (/^create\s+/i.test(key) && typeof value === 'string') {
            return value;
        }
    }

    return null;
}

async function getTableDDL(datasource: MySqlDatasource, database: string, table: string): Promise<string | null> {
    const { target, row } = await getTableIdentity(datasource, database, table);
    if (!row) {
        return null;
    }

    const qualifiedTable = quoteMysqlQualifiedTable(target.database, target.table);
    const statementType = row.tableType === 'VIEW' ? 'VIEW' : 'TABLE';
    const result = await datasource.queryWithContext<CreateStatementRow>(`SHOW CREATE ${statementType} ${qualifiedTable}`, {
        database: target.database,
    });

    return extractCreateStatement(result.rows[0] ?? null);
}

async function getTableStats(datasource: MySqlDatasource, database: string, table: string): Promise<TableStats | null> {
    const { target, row } = await getTableIdentity(datasource, database, table);
    if (!row) {
        return null;
    }

    const partitionsResult = await datasource.queryWithContext<PartitionRow>(
        `
            SELECT
                partition_name AS name,
                table_rows AS rowCount,
                data_length AS dataBytes,
                index_length AS indexBytes
            FROM information_schema.partitions
            WHERE table_schema = ?
              AND table_name = ?
              AND partition_name IS NOT NULL
            ORDER BY partition_ordinal_position
        `,
        {
            database: target.database,
            params: [target.database, target.table],
        },
    );

    const partitions = (partitionsResult.rows ?? []).map(partition => {
        const totalBytes = toTotalBytes(partition);
        return {
            name: partition.name ?? 'partition',
            rowCount: toNumberOrNull(partition.rowCount) ?? 0,
            compressedBytes: totalBytes ?? 0,
            uncompressedBytes: totalBytes ?? 0,
        };
    });
    const totalBytes = toTotalBytes(row);

    return {
        rowCount: toNumberOrNull(row.totalRows),
        compressedBytes: totalBytes,
        uncompressedBytes: totalBytes,
        compressionRatio: null,
        partitionCount: partitions.length,
        partitions,
        partCount: partitions.length,
        avgPartSize: partitions.length > 0 ? Number((partitions.reduce((sum, partition) => sum + partition.compressedBytes, 0) / partitions.length).toFixed(2)) : null,
        maxPartSize: partitions.length > 0 ? Math.max(...partitions.map(partition => partition.compressedBytes)) : null,
        activeMutations: [],
        ttlExpression: null,
        totalBytes,
        rowEstimate: toNumberOrNull(row.totalRows),
    };
}

const quoteIdentifier = (value: string) => `\`${value.replace(/`/g, '``')}\``;

async function getTablePreview(datasource: MySqlDatasource, database: string, table: string, options?: TablePreviewOptions) {
    const target = resolveTableInput(database, table);
    const limit = normalizeTablePreviewLimit(options?.limit);
    const offset = normalizeTablePreviewOffset(options?.offset);
    const preview = buildTablePreviewClauses({
        ...options,
        dialect: 'mysql',
        quoteIdentifier,
    });
    const previewParams = preview.params as unknown[];
    const qualifiedName = quoteMysqlQualifiedTable(target.database, target.table);
    const shouldCount = options?.countMode !== 'none';
    const countResult = shouldCount
        ? await datasource.queryWithContext<CountRow>(`SELECT COUNT(*) AS totalRows FROM ${qualifiedName}${preview.whereSql}`, {
              database: target.database,
              params: previewParams,
          })
        : null;
    const unfilteredCountResult =
        shouldCount && preview.whereSql.length > 0
            ? await datasource.queryWithContext<CountRow>(`SELECT COUNT(*) AS totalRows FROM ${qualifiedName}`, {
                  database: target.database,
                  params: [],
              })
            : countResult;
    const params = [...previewParams, limit, offset];
    const result = await datasource.queryWithContext<Record<string, unknown>>(
        `SELECT ${buildTableProjection(options?.columns ?? [], quoteIdentifier)} FROM ${qualifiedName}${preview.whereSql}${preview.orderBySql} LIMIT ? OFFSET ?`,
        {
            database: target.database,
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

async function openTableRows(datasource: MySqlDatasource, database: string, table: string, options: Parameters<NonNullable<GetTableInfoAPI['openRows']>>[2]) {
    const target = resolveTableInput(database, table);
    const clauses = buildTablePreviewClauses({ ...options, dialect: 'mysql', quoteIdentifier });
    const projection = buildTableProjection(options.columns, quoteIdentifier);
    return datasource.openRowCursorWithContext<Record<string, unknown>>(
        `SELECT ${projection} FROM ${quoteMysqlQualifiedTable(target.database, target.table)}${clauses.whereSql}${clauses.orderBySql}`,
        { database: target.database, params: clauses.params },
    );
}

async function getTableIndexes(datasource: MySqlDatasource, database: string, table: string): Promise<TableIndexInfo[]> {
    const target = resolveTableInput(database, table);
    const result = await datasource.queryWithContext<TableIndexInfo>(
        `
            SELECT
                index_name AS name,
                index_type AS method,
                CASE WHEN index_name = 'PRIMARY' THEN true ELSE false END AS isPrimary,
                CASE WHEN non_unique = 0 THEN true ELSE false END AS isUnique,
                NULL AS sizeBytes,
                NULL AS definition
            FROM information_schema.statistics
            WHERE table_schema = ?
              AND table_name = ?
            GROUP BY index_name, index_type, non_unique
            ORDER BY
                CASE WHEN index_name = 'PRIMARY' THEN 0 ELSE 1 END,
                index_name
        `,
        {
            database: target.database,
            params: [target.database, target.table],
        },
    );

    return Array.isArray(result.rows) ? result.rows : [];
}

async function renameTable(datasource: MySqlDatasource, database: string, table: string, nextName: string): Promise<void> {
    const target = resolveTableInput(database, table);
    const normalizedNextName = nextName.trim();
    if (!normalizedNextName || normalizedNextName.includes('.')) {
        throw new Error('New table name must be an unqualified table name.');
    }

    await datasource.command(`RENAME TABLE ${quoteMysqlQualifiedTable(target.database, target.table)} TO ${quoteMysqlQualifiedTable(target.database, normalizedNextName)}`, [], {
        database: target.database,
    });
}

export function createMysqlTableInfoCapability(datasource: MySqlDatasource): GetTableInfoAPI {
    return {
        properties: (database: string, table: string) => getTableProperties(datasource, database, table),
        ddl: (database: string, table: string) => getTableDDL(datasource, database, table),
        stats: (database: string, table: string) => getTableStats(datasource, database, table),
        preview: (database: string, table: string, options) => getTablePreview(datasource, database, table, options),
        openRows: (database, table, options) => openTableRows(datasource, database, table, options),
        indexes: (database: string, table: string) => getTableIndexes(datasource, database, table),
        rename: (database: string, table: string, nextName: string) => renameTable(datasource, database, table, nextName),
    };
}

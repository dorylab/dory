import type { SchemaSnapshot, SchemaSnapshotInput } from '@dory/schema-compare';
import type { DataOpenOptions, DataStream } from '@dory/data-plane';
import type { DataWriter } from '@dory/import';
import type { DriverType } from '../core/registry/driver-types';
import type { DriverQueryParams } from '../core/base/params/types';

import type { MySqlInstanceDiagnosticsAPI } from './instance-diagnostics';
import type { QueryInsightsFilters, QueryInsightsRow, QueryInsightsSummary, QueryTimelinePoint } from './monitoring';
import type { QueryPlanAPI } from './query-plan';
import type { TableComparisonAPI } from './table-comparison';
import type { TableIndexInfo, TablePropertiesRow, TableStats } from './table-info';
export * from './monitoring';
export * from './instance-diagnostics';
export * from './query-plan';
export * from './table-comparison';
export * from './postgres-family';
export * from './mysql-family';
export * from './privilege-utils';
export * from './privileges';
export * from './table-info';

export const DEFAULT_MAX_RESULT_ROWS = 10000;
export const DEFAULT_TABLE_PREVIEW_LIMIT = 200;

export type { DriverType };
export type ConnectionType = DriverType;

export interface DriverConfig {
    id: string; // datasource_id
    type: DriverType;
    host: string;
    port?: number | string;
    username?: string;
    password?: string;
    database?: string; // Default database
    path?: string;
    /** Set by the host, never copied from persisted or client-supplied options. */
    duckDbPolicy?: 'restricted' | 'desktop';
    options?: Record<string, any>; // Extra driver options (TLS, schema, account, settings)
    configVersion?: string | number; // ✅ Optional: version awareness
    updatedAt?: string | number; // ✅ Optional: version awareness
}
export type BaseConfig = DriverConfig;

export type ColumnMeta = {
    name: string;
    type?: string;
};

export type DriverQueryContext = {
    prepared?: boolean;
    database?: string;
    schema?: string;
    queryId?: string;
    statementIndex?: number;
    statementTimeoutMs?: number;
    signal?: AbortSignal;
};
export type ConnectionQueryContext = DriverQueryContext;

export interface DriverQueryResult<Row = any> {
    rows: Row[];
    rowCount?: number;
    totalRows?: number | null;
    unfilteredTotalRows?: number | null;
    limited?: boolean;
    limit?: number;
    columns?: ColumnMeta[];
    tookMs?: number;
    statistics?: Record<string, unknown>;
}
export type QueryResult<Row = any> = DriverQueryResult<Row>;

export interface DriverRowCursor<Row = any> {
    rows: AsyncIterable<Row> | Iterable<Row>;
    rowCount?: number | null;
    limited?: boolean;
    limit?: number;
    columns?: ColumnMeta[];
    tookMs?: number;
    statistics?: Record<string, unknown>;
    close?: () => Promise<void> | void;
}

export interface DriverHealthInfo {
    ok: boolean;
    message?: string;
    tookMs?: number;
}
export type HealthInfo = DriverHealthInfo;

export interface DatabaseMeta {
    label: string;
    value: string;
}

export interface TableMeta {
    label: string;
    value: string;
    database?: string;
    schema?: string;
}

export type ConnectionSchemaMap = Record<string, string[]>;

export type TableColumnInfo = {
    columnName: string;
    columnType?: string | null;
    defaultKind?: string | null;
    defaultExpression?: string | null;
    isPrimaryKey?: boolean | number | string | null;
    nullable?: boolean | number | string | null;
    isNullable?: boolean | number | string | null;
    comment?: string | null;
};

export type TableMutationDialect = 'postgres' | 'mysql' | 'sqlite' | 'duckdb' | 'oracle' | 'snowflake' | 'sqlserver' | 'clickhouse';

export type TableMutationAtomicity = 'atomic' | 'best-effort';

export type TableMutationValue = string | number | boolean | null;

export type TableUpdateCell = {
    column: string;
    originalValue: TableMutationValue;
    nextValue: TableMutationValue;
};

export type TableUpdateRow = {
    key: Record<string, TableMutationValue>;
    changes: TableUpdateCell[];
};

export type TableUpdateBatch = {
    database: string;
    table: string;
    identityColumns: string[];
    rows: TableUpdateRow[];
};

export type TableUpdateResult = {
    updatedRows: number;
    updatedCells: number;
    atomicity: TableMutationAtomicity;
};

export type TableMutationAPI = {
    dialect: TableMutationDialect;
    atomicity: TableMutationAtomicity;
    commitUpdates: (input: TableUpdateBatch) => Promise<TableUpdateResult>;
};

export type DatabaseObjectRow = {
    name: string;
    label?: string;
    value?: string;
    schema?: string;
    engine?: string | null;
    totalBytes?: number | null;
    totalRows?: number | null;
    comment?: string | null;
    lastModified?: string | null;
};

export type DatabaseFunctionMeta = {
    label: string;
    value: string;
    schema?: string | null;
    kind?: DatabaseFunctionKind | null;
};

export type DatabaseFunctionKind = 'scalar' | 'table' | 'aggregate' | 'procedure' | 'function' | 'unknown';

export type DatabaseFunctionParameter = {
    name: string;
    dataType: string | null;
    nullable: boolean | null;
    hasDefault?: boolean | null;
    mode?: 'in' | 'out' | 'inout' | 'return' | 'unknown' | null;
};

export type DatabaseFunctionReturnColumn = {
    name: string;
    dataType: string | null;
    nullable: boolean | null;
};

export type DatabaseFunctionDependency = {
    name: string;
    schema?: string | null;
    type?: string | null;
};

export type DatabaseFunctionDetail = {
    name: string;
    schema?: string | null;
    qualifiedName: string;
    kind: DatabaseFunctionKind;
    signature: string | null;
    owner: string | null;
    createdAt: string | null;
    modifiedAt: string | null;
    parameters: DatabaseFunctionParameter[];
    returnType: string | null;
    returnColumns: DatabaseFunctionReturnColumn[];
    definition: string | null;
    sampleCallSql: string | null;
    dependencies: DatabaseFunctionDependency[];
    usedBy: DatabaseFunctionDependency[];
};

export type DatabaseExtensionMeta = {
    name: string;
    schema?: string | null;
    version?: string | null;
    relocatable?: boolean | null;
    comment?: string | null;
};

export type DatabaseSummaryTable = {
    name: string;
    bytes: number | null;
    rowsEstimate: number | null;
    comment: string | null;
};

export type DatabaseRecentTable = {
    name: string;
    lastUpdatedAt: string | null;
};

export type DatabaseSummaryDistribution = {
    smallTablesCount: number | null;
    mediumTablesCount: number | null;
    largeTablesCount: number | null;
};

export type DatabaseSummaryColumnComplexity = {
    averageColumnsPerTable: number | null;
    maxColumns: number | null;
    maxColumnsTable: string | null;
};

export type DatabaseSummaryRelationshipPath = {
    path: string;
};

export type DatabaseSummaryPattern = {
    label: string;
    kind: 'domain' | 'partition';
};

export type DatabaseSummaryRecommendation = {
    name: string;
    reason: 'centralAndHighRowVolume' | 'centralAndHighStorage' | 'centralInRelationships' | 'highRowVolume' | 'largeStorageFootprint' | 'recentlyUpdated' | 'goodStartingPoint';
    bytes: number | null;
    rowsEstimate: number | null;
};

export type DatabaseSummaryEngine =
    | 'clickhouse'
    | 'cloudflare-d1'
    | 'doris'
    | 'starrocks'
    | 'duckdb'
    | 'mariadb'
    | 'mysql'
    | 'oracle'
    | 'postgres'
    | 'sqlite'
    | 'snowflake'
    | 'sqlserver'
    | 'unknown';

export type DatabaseSummary = {
    databaseName: string;
    catalogName: string | null;
    schemaName: string | null;
    engine: DatabaseSummaryEngine;
    cluster: string | null;
    owner: string | null;
    tablesCount: number | null;
    viewsCount: number | null;
    materializedViewsCount: number | null;
    functionsCount: number | null;
    totalBytes: number | null;
    totalRowsEstimate: number | null;
    lastUpdatedAt: string | null;
    lastQueriedAt: string | null;
    tableSizeDistribution: DatabaseSummaryDistribution;
    columnComplexity: DatabaseSummaryColumnComplexity;
    foreignKeyLinksCount: number | null;
    relationshipPaths: DatabaseSummaryRelationshipPath[];
    detectedPatterns: DatabaseSummaryPattern[];
    coreTables: DatabaseSummaryRecommendation[];
    topTablesByBytes: DatabaseSummaryTable[];
    topTablesByRows: DatabaseSummaryTable[];
    recentTables: DatabaseRecentTable[];
    startHere: DatabaseSummaryRecommendation[];
    oneLineSummary: string | null;
};

export type DatabaseSummaryOptions = {
    database: string;
    catalogName?: string | null;
    schemaName?: string | null;
    engine?: DatabaseSummaryEngine;
    cluster?: string | null;
    timeoutMs?: number;
};

export type SchemaGraphColumnMode = 'all' | 'keys';

export type SchemaGraphTableReference = {
    schema?: string | null;
    name: string;
};

export type SchemaGraphOptions = {
    database: string;
    schemas?: string[];
    focusTables?: SchemaGraphTableReference[];
    depth?: 0 | 1 | 2;
    columnMode?: SchemaGraphColumnMode;
};

export type SchemaGraphColumn = {
    name: string;
    dataType: string | null;
    ordinal: number;
    nullable: boolean | null;
    isPrimaryKey: boolean;
    isForeignKey: boolean;
};

export type SchemaGraphTable = {
    id: string;
    database: string;
    schema: string | null;
    name: string;
    kind: 'table';
    scope: 'selected' | 'related';
    columns: SchemaGraphColumn[];
};

export type SchemaGraphRelationship = {
    id: string;
    constraintName: string | null;
    sourceTableId: string;
    sourceColumns: string[];
    targetTableId: string;
    targetColumns: string[];
    sourceUnique: boolean | null;
    sourceOptional: boolean | null;
    onUpdate: string | null;
    onDelete: string | null;
};

export type SchemaGraphCapabilities = {
    relationships: boolean;
    compositeForeignKeys: boolean;
    cardinality: boolean;
    referentialActions: boolean;
    constraintsEnforced: boolean | null;
};

export type SchemaGraphResult = {
    status: 'ready' | 'too_large' | 'unsupported';
    tables: SchemaGraphTable[];
    relationships: SchemaGraphRelationship[];
    totalTables: number;
    totalRelationships: number;
    limits: {
        maxTables: number;
        maxRelationships: number;
    };
    capabilities: SchemaGraphCapabilities;
};

export type Pagination = {
    pageIndex: number;
    pageSize: number;
};

export type TablePreviewSort = {
    column: string;
    direction: 'asc' | 'desc';
};

export type TablePreviewFilter = {
    col: string;
    kind: 'string' | 'number' | 'range';
    op: 'contains' | 'equals' | 'startsWith' | 'endsWith' | 'empty' | 'notEmpty' | 'regex' | 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le' | 'range';
    value?: string;
    valueTo?: string;
    rangeValueType?: 'number' | 'date';
    caseSensitive?: boolean;
};

export type TablePreviewOptions = {
    columns?: string[];
    limit?: number;
    offset?: number;
    countMode?: 'none' | 'exact';
    sort?: TablePreviewSort | null;
    filters?: TablePreviewFilter[];
    search?: string | null;
    searchColumns?: string[];
};

export type DriverQueryDataRequest = {
    sql: string;
    context?: DriverQueryContext;
    params?: DriverQueryParams;
};

export type DriverTableDataRequest = {
    database: string;
    table: string;
    columns?: string[];
    window?: TableReadWindow;
    options?: TablePreviewOptions;
};

export type TableReadWindow =
    | {
          kind: 'page';
          limit: number;
          offset: number;
          countMode: 'none' | 'exact';
      }
    | {
          kind: 'all';
      };

export type TableRowReadOptions = Pick<TablePreviewOptions, 'sort' | 'filters' | 'search' | 'searchColumns'> & {
    columns: string[];
};

export type DriverTableDataStream = {
    stream: DataStream;
    totalRows: number | null;
    unfilteredTotalRows: number | null;
    limited: boolean;
    limit?: number;
    offset: number;
    tookMs?: number;
    statistics?: Record<string, unknown>;
};

export interface DriverDataReader {
    readQuery(request: DriverQueryDataRequest, options?: DataOpenOptions): Promise<DataStream>;
    readTable(request: DriverTableDataRequest, options?: DataOpenOptions): Promise<DriverTableDataStream>;
}

export type QueryInsightsImpl = {
    summary: (filters: QueryInsightsFilters) => Promise<QueryInsightsSummary>;
    timeline: (filters: QueryInsightsFilters) => Promise<QueryTimelinePoint[]>;
    queryLogs: (filters: QueryInsightsFilters, pagination?: Pagination) => Promise<{ rows: QueryInsightsRow[]; total: number }>;
    recentQueries: (filters: QueryInsightsFilters, options?: { limit?: number }) => Promise<QueryInsightsRow[]>;
    slowQueries: (filters: QueryInsightsFilters, pagination?: Pagination) => Promise<{ rows: QueryInsightsRow[]; total: number }>;
    errorQueries: (filters: QueryInsightsFilters, pagination?: Pagination) => Promise<{ rows: QueryInsightsRow[]; total: number }>;
};

export type QueryInsightsAPI = QueryInsightsImpl;

export type DriverMonitoringSummaryOptions = {
    filters: QueryInsightsFilters;
    includeTimeline?: boolean;
    includeSlowQueries?: boolean;
    includeErrorQueries?: boolean;
    pagination?: Pagination;
};

export type DriverMonitoringSummary = {
    filters: QueryInsightsFilters;
    summary: QueryInsightsSummary;
    timeline: QueryTimelinePoint[] | null;
    slowQueries: { rows: QueryInsightsRow[]; total: number } | null;
    errorQueries: { rows: QueryInsightsRow[]; total: number } | null;
};

export type GetTableInfoAPI = {
    properties: (database: string, table: string) => Promise<TablePropertiesRow | null>;
    ddl: (database: string, table: string) => Promise<string | null>;
    stats: (database: string, table: string) => Promise<TableStats | null>;
    preview: (database: string, table: string, options?: TablePreviewOptions) => Promise<QueryResult<Record<string, unknown>>>;
    openRows?: (database: string, table: string, options: TableRowReadOptions) => Promise<DriverRowCursor<Record<string, unknown>>>;
    indexes?: (database: string, table: string) => Promise<TableIndexInfo[]>;
    rename?: (database: string, table: string, nextName: string) => Promise<void>;
};

export type ConnectionMetadataAPI = {
    getDatabases: () => Promise<DatabaseMeta[]>;
    getTables: (database?: string) => Promise<TableMeta[]>;
    getSchemas?: (database: string) => Promise<DatabaseMeta[]>;
    getSchema?: (database?: string) => Promise<ConnectionSchemaMap>;
    getTableColumns?: (database: string, table: string) => Promise<TableColumnInfo[]>;
    getTablesOnly?: (database: string) => Promise<DatabaseObjectRow[]>;
    getViews?: (database: string) => Promise<DatabaseObjectRow[]>;
    getMaterializedViews?: (database: string) => Promise<DatabaseObjectRow[]>;
    getFunctions?: (database?: string) => Promise<DatabaseFunctionMeta[]>;
    getFunctionDetail?: (database: string, functionName: string, schema?: string | null) => Promise<DatabaseFunctionDetail | null>;
    getSequences?: (database?: string) => Promise<DatabaseObjectRow[]>;
    getExtensions?: (database?: string) => Promise<DatabaseExtensionMeta[]>;
    getDatabaseSummary?: (options: DatabaseSummaryOptions) => Promise<DatabaseSummary>;
    getDatabaseTablesDetail?: (database: string) => Promise<DatabaseObjectRow[]>;
    getSchemaGraph?: (options: SchemaGraphOptions) => Promise<SchemaGraphResult>;
    getSchemaSnapshot?: (input: SchemaSnapshotInput) => Promise<SchemaSnapshot>;
};

export type DriverTableProfile = {
    capabilities: {
        columns: boolean;
        properties: boolean;
        stats: boolean;
        indexes: boolean;
        ddl: boolean;
    };
    columns: TableColumnInfo[];
    properties: TablePropertiesRow | null;
    stats: TableStats | null;
    indexes: TableIndexInfo[];
    ddl: string | null;
};

export type ConnectionCapabilities = {
    metadata?: ConnectionMetadataAPI;
    queryInsights?: QueryInsightsAPI;
    instanceDiagnostics?: MySqlInstanceDiagnosticsAPI;
    queryPlan?: QueryPlanAPI;
    tableInfo?: GetTableInfoAPI;
    tableMutations?: TableMutationAPI;
    tableComparison?: TableComparisonAPI;
    dataReader?: DriverDataReader;
    dataWriter?: DataWriter;
    privileges?: Record<string, unknown>;
};
export type DriverCapabilities = ConnectionCapabilities;

export function hasMetadataCapability<K extends keyof ConnectionMetadataAPI>(
    metadata: ConnectionMetadataAPI | undefined,
    capability: K,
): metadata is ConnectionMetadataAPI & Required<Pick<ConnectionMetadataAPI, K>> {
    return Boolean(metadata && typeof metadata[capability] === 'function');
}

export function hasTableInfoCapability<K extends keyof GetTableInfoAPI>(
    tableInfo: GetTableInfoAPI | undefined,
    capability: K,
): tableInfo is GetTableInfoAPI & Required<Pick<GetTableInfoAPI, K>> {
    return Boolean(tableInfo && typeof tableInfo[capability] === 'function');
}

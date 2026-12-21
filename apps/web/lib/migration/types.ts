export type MigrationScope = 'instance' | 'database' | 'table';

export type MigrationEndpoint = {
    connectionId: string;
    identityId?: string | null;
    database?: string;
};

export type MigrationConfig = {
    source: MigrationEndpoint;
    target: MigrationEndpoint;
    scope: MigrationScope;
    databases?: string[];
    tables?: string[];
    includeSchema: boolean;
    includeData: boolean;
    dropExisting: boolean;
    batchSize: number;
};

export type MigrationTableResult = {
    sourceDatabase: string;
    targetDatabase: string;
    table: string;
    status: 'success' | 'failed';
    rowsMigrated: number;
    error: string | null;
};

export type MigrationResult = {
    success: boolean;
    scope: MigrationScope;
    databasesProcessed: number;
    tablesProcessed: number;
    tablesSucceeded: number;
    tablesFailed: number;
    rowsMigrated: number;
    tableResults: MigrationTableResult[];
    durationMs: number;
    error: string | null;
};

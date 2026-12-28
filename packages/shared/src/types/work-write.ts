export type WorkWriteMode = 'read' | 'ask' | 'full';
export type WorkWritePolicy = { writable: boolean; allowFull: boolean };
export type WorkWriteStep = {
    kind: string;
    table: string;
    sql: string;
    params: (string | number | boolean | null)[];
    pluginMethod?: string;
    verification?: WorkVerification;
    estimate?: number;
    append?: { table: string; columns: string[]; schemaHash: string };
    check?: { sql: string; params: string[]; expected: string };
    status?: 'success' | 'failed' | 'unknown' | 'running';
    affected?: number;
    warnings?: number;
    reason?: string;
};
export type WorkWriteBatchStatus = 'pending' | 'running' | 'success' | 'rejected' | 'expired' | 'failed' | 'unknown';
export type WorkWriteBatch = {
    id: string;
    requestId: string;
    connection: string;
    database: string;
    steps: WorkWriteStep[];
    status: WorkWriteBatchStatus;
};
export type WorkVerification = {
    status: 'checking' | 'matched' | 'mismatch' | 'inconclusive';
    model?: string;
};
export type StudioActionResult = {
    verification?: WorkVerification;
    kind: 'studio';
    connectionId: string;
    name: string;
    table: string;
    operation: 'insert' | 'update' | 'delete';
    affected?: number;
};
export type WorkActionResult =
    | StudioActionResult
    | { kind?: 'sqlite'; connectionId: string; name: string; database: string; table: string | null; rowCount: number; renamed?: boolean };
export type WorkActionApproval = {
    id: string;
    requestId: string;
    actionId: string;
    status: WorkWriteBatchStatus;
    connectionName?: string;
    input?: Record<string, unknown>;
    result?: WorkActionResult;
    reason?: 'access' | 'invalid' | 'unknown' | 'duplicateName' | 'sqliteCreation';
};
export type WorkWriteChoice = { mode: WorkWriteMode; targets?: string[]; policyRevision?: string };
export type WorkWriteState = WorkWritePolicy & {
    mode: WorkWriteMode;
    restricted?: 'workspace' | 'member' | 'scope' | 'expanded';
    batches: WorkWriteBatch[];
    actions?: WorkActionApproval[];
    saved?: boolean;
    revision?: string;
    targets?: string[];
    policyRevision?: string;
};

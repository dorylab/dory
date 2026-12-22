export type WorkWriteMode = 'read' | 'ask' | 'full';
export type WorkWritePolicy = { writable: boolean; allowFull: boolean };
export type WorkWriteStep = {
    kind: string;
    table: string;
    sql: string;
    params: (string | number | boolean | null)[];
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
    connection: string;
    database: string;
    steps: WorkWriteStep[];
    status: WorkWriteBatchStatus;
};
export type WorkWriteChoice = { mode: WorkWriteMode; targets?: string[]; policyRevision?: string };
export type WorkWriteState = WorkWritePolicy & {
    mode: WorkWriteMode;
    restricted?: 'workspace' | 'member' | 'scope' | 'expanded';
    batches: WorkWriteBatch[];
    saved?: boolean;
    revision?: string;
    targets?: string[];
    policyRevision?: string;
};

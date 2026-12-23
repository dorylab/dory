export const MYSQL_DIAGNOSTICS_LIMIT = 100;
export type DiagnosticSection<T> = { status: 'available'; rows: T[]; truncated: boolean } | { status: 'permissionDenied' | 'notCollected' | 'failed' };

export type MySqlDiagnosticSession = { id: string; database: string | null; command: string; state: string | null; seconds: number };
export type MySqlDiagnosticTransaction = { sessionId: string | null; state: string; seconds: number; rowsLocked: string; rowsModified: string };
export type MySqlDiagnosticLock = {
    waitingId: string | null;
    blockingId: string | null;
    database: string | null;
    table: string | null;
    waitingMode: string;
    blockingMode: string;
    seconds: number | null;
};
export type MySqlInstanceSnapshot = {
    sampledAt: string;
    version: string;
    sessions: DiagnosticSection<MySqlDiagnosticSession>;
    transactions: DiagnosticSection<MySqlDiagnosticTransaction>;
    rowLocks: DiagnosticSection<MySqlDiagnosticLock>;
    metadataLocks: DiagnosticSection<MySqlDiagnosticLock>;
};
export type MySqlInstanceDiagnosticsAPI = { snapshot(signal: AbortSignal): Promise<MySqlInstanceSnapshot> };

export class MySqlDiagnosticsError extends Error {
    constructor(readonly reason: 'UnsupportedServer' | 'Timeout') {
        super(reason);
    }
}

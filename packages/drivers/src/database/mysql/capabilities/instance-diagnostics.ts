import type { Pool, RowDataPacket } from 'mysql2/promise';

import {
    MYSQL_DIAGNOSTICS_LIMIT,
    MySqlDiagnosticsError,
    type DiagnosticSection,
    type MySqlDiagnosticLock,
    type MySqlDiagnosticSession,
    type MySqlDiagnosticTransaction,
    type MySqlInstanceSnapshot,
} from '../../../types/instance-diagnostics';

const limit = MYSQL_DIAGNOSTICS_LIMIT + 1;
const unavailableCodes = new Set(['ER_NO_SUCH_TABLE', 'ER_BAD_TABLE_ERROR', 'ER_BAD_DB_ERROR', 'ER_UNKNOWN_TABLE', 'ER_BAD_FIELD_ERROR']);
const deniedCodes = new Set([
    'ER_ACCESS_DENIED_ERROR',
    'ER_DBACCESS_DENIED_ERROR',
    'ER_SPECIFIC_ACCESS_DENIED_ERROR',
    'ER_TABLEACCESS_DENIED_ERROR',
    'ER_COLUMNACCESS_DENIED_ERROR',
    'ER_PROCACCESS_DENIED_ERROR',
]);

function errorCode(error: unknown) {
    return error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}

function text(value: unknown): string | null {
    return typeof value === 'string' ? value.slice(0, 256) : null;
}

function seconds(value: unknown): number | null {
    if (value == null || value === '') return null;
    const result = Number(value);
    return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

function lock(row: RowDataPacket): MySqlDiagnosticLock {
    return {
        waitingId: text(row.waitingId),
        blockingId: text(row.blockingId),
        database: text(row.db),
        table: text(row.tableName),
        waitingMode: text(row.waitingMode) ?? '',
        blockingMode: text(row.blockingMode) ?? '',
        seconds: seconds(row.age),
    };
}

export async function readMySqlInstanceSnapshot(pool: Pool, requestSignal: AbortSignal): Promise<MySqlInstanceSnapshot> {
    const deadline = AbortSignal.timeout(8_000);
    const signal = AbortSignal.any([requestSignal, deadline]);
    signal.throwIfAborted();
    const acquisition = pool.getConnection();
    const connection = await abortable(acquisition, signal).catch(error => {
        void acquisition.then(
            late => late.release(),
            () => undefined,
        );
        throw deadline.aborted && !requestSignal.aborted ? new MySqlDiagnosticsError('Timeout') : error;
    });
    const query = async (sql: string) => {
        signal.throwIfAborted();
        const [rows] = await abortable(connection.query<RowDataPacket[]>({ sql, timeout: 5_000, rowsAsArray: false }), signal);
        return rows;
    };
    async function section<T>(read: () => Promise<RowDataPacket[] | null>, map: (row: RowDataPacket) => T): Promise<DiagnosticSection<T>> {
        try {
            const rows = await read();
            return rows === null
                ? { status: 'notCollected' }
                : { status: 'available', rows: rows.slice(0, MYSQL_DIAGNOSTICS_LIMIT).map(map), truncated: rows.length > MYSQL_DIAGNOSTICS_LIMIT };
        } catch (error) {
            const code = errorCode(error);
            if (signal.aborted || code === 'PROTOCOL_SEQUENCE_TIMEOUT') throw error;
            return { status: deniedCodes.has(code) ? 'permissionDenied' : unavailableCodes.has(code) ? 'notCollected' : 'failed' };
        }
    }
    let reusable = false;
    try {
        await abortable(connection.reset(), signal);
        const [server] = await query('SELECT VERSION() AS version, @@version_comment AS vendor, @@performance_schema AS enabled');
        if (!/^8\.0\./.test(server?.version) || !/^MySQL\b/i.test(server?.vendor)) throw new MySqlDiagnosticsError('UnsupportedServer');
        const sampledAt = new Date().toISOString();
        const enabled = Number(server.enabled) === 1;
        const sessions = await section<MySqlDiagnosticSession>(
            () =>
                enabled
                    ? query(`SELECT CAST(PROCESSLIST_ID AS CHAR) AS id, PROCESSLIST_DB AS db, PROCESSLIST_COMMAND AS command,
                PROCESSLIST_STATE AS state, PROCESSLIST_TIME AS age FROM performance_schema.threads
                WHERE TYPE = 'FOREGROUND' AND PROCESSLIST_ID IS NOT NULL AND PROCESSLIST_ID <> CONNECTION_ID()
                ORDER BY (PROCESSLIST_COMMAND = 'Sleep'), PROCESSLIST_TIME DESC, PROCESSLIST_ID LIMIT ${limit}`)
                    : Promise.resolve(null),
            row => ({ id: text(row.id) ?? '', database: text(row.db), command: text(row.command) ?? '', state: text(row.state), seconds: seconds(row.age) ?? 0 }),
        );
        const transactions = await section<MySqlDiagnosticTransaction>(
            () =>
                query(`SELECT NULLIF(CAST(trx_mysql_thread_id AS CHAR), '0') AS sessionId, trx_state AS state,
                GREATEST(0, TIMESTAMPDIFF(SECOND, trx_started, NOW())) AS age,
                CAST(trx_rows_locked AS CHAR) AS rowsLocked, CAST(trx_rows_modified AS CHAR) AS rowsModified
                FROM information_schema.innodb_trx ORDER BY trx_started, trx_id LIMIT ${limit}`),
            row => ({
                sessionId: text(row.sessionId),
                state: text(row.state) ?? '',
                seconds: seconds(row.age) ?? 0,
                rowsLocked: text(row.rowsLocked) ?? '',
                rowsModified: text(row.rowsModified) ?? '',
            }),
        );
        const rowLocks = await section(
            () =>
                enabled
                    ? query(`SELECT CAST(waiting_pid AS CHAR) AS waitingId, CAST(blocking_pid AS CHAR) AS blockingId,
                locked_table_schema AS db, locked_table_name AS tableName, waiting_lock_mode AS waitingMode, blocking_lock_mode AS blockingMode,
                wait_age_secs AS age FROM sys.innodb_lock_waits ORDER BY wait_age_secs DESC LIMIT ${limit}`)
                    : Promise.resolve(null),
            lock,
        );
        const metadataLocks = await section(async () => {
            if (!enabled) return null;
            const [instrument] = await query("SELECT ENABLED AS enabled FROM performance_schema.setup_instruments WHERE NAME = 'wait/lock/metadata/sql/mdl'");
            if (instrument?.enabled !== 'YES') return null;
            return query(`SELECT CAST(waiting_pid AS CHAR) AS waitingId, CAST(blocking_pid AS CHAR) AS blockingId,
                object_schema AS db, object_name AS tableName, waiting_lock_type AS waitingMode, blocking_lock_type AS blockingMode,
                NULL AS age FROM sys.schema_table_lock_waits ORDER BY waiting_query_secs DESC LIMIT ${limit}`);
        }, lock);
        signal.throwIfAborted();
        reusable = true;
        return { sampledAt, version: String(server.version).slice(0, 128), sessions, transactions, rowLocks, metadataLocks };
    } catch (error) {
        if (!requestSignal.aborted && (deadline.aborted || errorCode(error) === 'PROTOCOL_SEQUENCE_TIMEOUT')) throw new MySqlDiagnosticsError('Timeout');
        throw error;
    } finally {
        if (reusable) connection.release();
        else connection.destroy();
    }
}

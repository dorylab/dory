import { MAX_ROWS, remoteSqlResult, type Column, type DriverCall, type ScanPage } from '@getdory/app-protocol';
import type { QueryExecutePayload } from '@/lib/client/sql-console-query-stream';

type Request = (call: DriverCall, signal: AbortSignal) => Promise<unknown>;

export function createSqlSource(connectionId: string, sessionId: string, request: Request) {
    const read = (call: DriverCall, signal?: AbortSignal) => request(call, signal ?? new AbortController().signal);
    return {
        connectionId,
        sessionId,
        async databases(signal?: AbortSignal) {
            const data = (await read({ method: 'listDatabases', params: {} }, signal)) as { database: string }[];
            return data.map(({ database }) => ({ label: database, value: database }));
        },
        async tables(database: string, signal?: AbortSignal) {
            const names = (await read({ method: 'listTables', params: { database } }, signal)) as string[];
            return names.map(name => ({ name, label: name, value: name }));
        },
        async columns(database: string, table: string, signal?: AbortSignal) {
            const columns = (await read({ method: 'describeTable', params: { database, table } }, signal)) as Column[];
            return columns.map(({ name, type, nullable }) => ({ columnName: name, columnType: type, nullable }));
        },
        async preview(database: string, table: string, offset: number, limit: number, signal: AbortSignal) {
            const rows: ScanPage['rows'] = [];
            let more = true;
            while (more && rows.length < limit) {
                const page = (await read(
                    { method: 'scan', params: { database, table, offset: offset + rows.length, limit: Math.min(MAX_ROWS, limit - rows.length) } },
                    signal,
                )) as ScanPage;
                if (page.hasMore && !page.rows.length) throw Error('INVALID_RESPONSE');
                rows.push(...page.rows);
                more = page.hasMore;
            }
            return { rows, more };
        },
        async execute(sql: string, database: string | null, limit: number | null | undefined, signal: AbortSignal) {
            const params = { sql, database: database || undefined, limit: limit && limit > 0 ? Math.min(1000, limit) : 1000 };
            return remoteSqlResult.parse(await read({ method: 'executeSql', params }, signal));
        },
    };
}

export type SqlSource = ReturnType<typeof createSqlSource>;

export function sqlSourceResult(
    input: { sessionId: string; tabId: string; connectionId: string; database: string | null; sqlText: string; startedAt: number },
    result?: Awaited<ReturnType<SqlSource['execute']>>,
    errorMessage?: string,
    canceled = false,
): QueryExecutePayload {
    const finishedAt = Date.now();
    const session = {
        ...input,
        finishedAt,
        durationMs: finishedAt - input.startedAt,
        resultSetCount: 1,
        source: 'sql-console',
        errorMessage,
        status: canceled ? ('canceled' as const) : result ? ('success' as const) : ('error' as const),
    };
    // The native grid keys cells by name, while the wire format permits duplicate aliases.
    const used = new Set<string>();
    const columns = (result?.columns ?? []).map(column => {
        let name = column.name;
        for (let i = 2; used.has(name); i++) name = column.name + ' (' + i + ')';
        used.add(name);
        return { ...column, name };
    });
    const rows = (result?.rows ?? []).map(row => Object.fromEntries(columns.map(({ name }, i) => [name, row[i]])));
    return {
        session,
        queryResultSets: [
            {
                ...session,
                status: result ? 'success' : 'error',
                setIndex: 0,
                columns,
                rowCount: rows.length,
                previewRowCount: rows.length,
                limited: result?.truncated,
                limit: result?.truncated ? rows.length : null,
                affectedRows: result?.affectedRows,
                dataAvailability: 'inline',
            },
        ],
        results: [rows],
    };
}

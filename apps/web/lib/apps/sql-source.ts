import { z } from 'zod';
import { MAX_ROWS, remoteSqlResult, type Column, type DriverCall, type ScanPage } from '@getdory/app-protocol';
import type { QueryExecutePayload } from '@/lib/client/sql-console-query-stream';

export type HistoryEntry = {
    sources?: { table: string; version: number }[];
    id: string;
    sql_text: string;
    status: 'success' | 'error' | 'canceled';
    duration_ms?: number | null;
    subtitle?: string;
    created_at: string;
};

type Request = (call: DriverCall, signal: AbortSignal) => Promise<unknown>;

function sqlLimit(limit: number | null | undefined) {
    return limit && limit > 0 ? Math.min(1000, limit) : 1000;
}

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
        async execute(sql: string, database: string | null, limit: number | null | undefined, signal: AbortSignal, _tabId?: string) {
            const params = { sql, database: database || undefined, limit: sqlLimit(limit) };
            return remoteSqlResult.parse(await read({ method: 'executeSql', params }, signal));
        },
    };
}

export type SqlSource = ReturnType<typeof createSqlSource>;

const snapshotTables = z
    .array(z.object({ table: z.string().min(1), version: z.int().positive() }))
    .min(1)
    .max(4);
const snapshotResponse = z.object({
    sources: snapshotTables,
    columns: z.array(z.string()).max(512),
    columnTypes: z.array(z.string()).max(512).optional(),
    rows: z.unknown(),
    more: z.boolean(),
});

export function createSnapshotSqlSource(connectionId: string, sessionId: string, request: Request, pinned: (tabId: string) => { table: string; version: number }[]): SqlSource {
    return {
        connectionId,
        sessionId,
        // The snapshot picker owns versioned metadata. Never read a live table for this source.
        databases: async () => [],
        tables: async () => [],
        columns: async () => [],
        async preview() {
            throw Error('FORBIDDEN');
        },
        async execute(sql, database, limit, signal, tabId) {
            signal.throwIfAborted();
            if (!tabId || database) throw Error('INVALID_REQUEST');
            const tables = snapshotTables.safeParse(pinned(tabId));
            if (!tables.success) throw Error('INVALID_REQUEST');
            const args = { sql, tables: tables.data, limit: sqlLimit(limit) };
            const value = await request({ method: 'invoke', params: { method: 'querySnapshotSql', args } }, signal).catch(error => {
                // The snapshot engine deliberately redacts parser and binder errors.
                if (error instanceof Error && error.message.endsWith('INVALID_REQUEST')) throw Error('SQL_ERROR');
                throw error;
            });
            signal.throwIfAborted();
            const reply = snapshotResponse.safeParse(value);
            if (!reply.success) throw Error('INVALID_RESPONSE');
            const { sources, columns, columnTypes, rows, more } = reply.data;
            if (
                sources.length !== args.tables.length ||
                sources.some(({ table, version }, i) => table !== args.tables[i].table || version !== args.tables[i].version) ||
                (columnTypes && columnTypes.length !== columns.length)
            )
                throw Error('INVALID_RESPONSE');
            const result = remoteSqlResult.safeParse({
                // Hosts predating typed snapshot results only send column names.
                columns: columns.map((name, i) => ({ name: name || 'column_' + (i + 1), type: columnTypes?.[i] ?? 'UNKNOWN' })),
                rows,
                truncated: more,
            });
            if (!result.success || result.data.rows.length > args.limit) throw Error('INVALID_RESPONSE');
            return result.data;
        },
    };
}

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

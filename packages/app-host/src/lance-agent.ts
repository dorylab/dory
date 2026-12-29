import { z } from 'zod';
import type { DriverCall } from '@getdory/app-protocol';

export const studioId = 'dory.lancedb-studio';
const name = z.string().min(1).max(512);
const rowId = z.string().regex(/^\d{1,20}$/);
const filter = z.strictObject({
    column: name,
    op: z.enum(['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains', 'isNull', 'notNull']),
    value: z.string().max(512).optional(),
    join: z.enum(['and', 'or']).optional(),
});
export const lanceInput = z.strictObject({
    workId: z.string().trim().min(1).max(160),
    requestId: z.string().max(160).optional(),
    operation: z.enum(['list_connections', 'list_tables', 'describe', 'query', 'search', 'compare_search']),
    connectionId: z.string().startsWith('app_').max(160).optional(),
    table: name.optional(),
    version: z.int().positive().optional(),
    columns: z.array(name).min(1).max(8).optional(),
    filter: z.array(filter).max(8).optional(),
    offset: z.int().min(0).max(1000000).optional(),
    limit: z.int().min(1).max(20).optional(),
    topK: z.int().positive().optional().describe('Only for an explicit request for the top K search results. Preserve the requested K even when the driver limit is smaller.'),
    mode: z.enum(['vector', 'fts', 'hybrid']).optional(),
    rowId: rowId.optional(),
    vectorColumn: name.optional(),
    metric: z.enum(['l2', 'cosine', 'dot']).optional(),
    textColumn: name.optional(),
    text: z.string().trim().min(1).max(2048).optional(),
});
export type LanceInput = z.infer<typeof lanceInput>;
export type LanceRead = { data: Record<string, unknown>; replay?: Record<string, unknown> };
const snapshot = z.object({
    version: z.int().positive(),
    latest: z.int().positive(),
    total: z.int().nonnegative(),
    fields: z.array(z.object({ name, kind: z.enum(['scalar', 'binary', 'nested', 'vector', 'blob']), type: name, dimensions: z.int().positive().optional() })),
    indexes: z.array(z.object({ name, type: name, columns: z.array(name), metric: name.optional(), indexed: z.number().optional(), unindexed: z.number().optional() })),
    versions: z.array(z.object({ version: z.int(), timestamp: name, total: z.string().max(32).nullable() })),
    tags: z.array(z.object({ name, version: z.int() })),
});
const hits = z.object({
    rows: z.array(z.object({ rowId, row: z.record(z.string(), z.unknown()), distance: z.number().optional(), score: z.number().optional() })).max(20),
    hasMore: z.boolean().optional(),
    partial: z.boolean().optional(),
    truncated: z.boolean().optional(),
    timedOut: z.boolean().optional(),
    nextOffset: z.int().nonnegative().optional(),
    path: z.enum(['scan', 'index', 'mixed', 'unknown']).optional(),
    elapsedMs: z.number().optional(),
    plan: z.string().max(32770).optional(),
});
const operators = new Set([
    'KNNVectorDistance',
    'ANNSubIndex',
    'ANNIvfPartition',
    'ProjectionExec',
    'FilterExec',
    'UnionExec',
    'LanceRead',
    'Take',
    'SortExec',
    'SortPreservingMergeExec',
    'GlobalLimitExec',
    'MatchQuery',
    'PhraseQuery',
    'InvertedIndex',
    'FlatMatchQuery',
]);
function explain(plan?: string) {
    const nodes =
        plan
            ?.split('\n')
            .map(line => line.trim().split(/\s/, 1)[0])
            .filter(op => operators.has(op)) ?? [];
    return [...new Set(nodes)];
}
function compare(result: z.infer<typeof hits>, exact: z.infer<typeof hits>, limit: number) {
    const actual = result.rows.slice(0, limit).map(r => r.rowId);
    const expected = exact.rows.slice(0, limit).map(r => r.rowId);
    const matches = expected.filter(id => actual.includes(id));
    const indexed = result.path === 'index' || result.path === 'mixed';
    const reason = !indexed ? 'NO_INDEX_PATH' : exact.path !== 'scan' ? 'EXACT_PATH_UNVERIFIED' : !expected.length ? 'EMPTY_REFERENCE' : undefined;
    return {
        limit,
        matches: matches.length,
        recall: reason ? null : matches.length / expected.length,
        ...(reason ? { reason } : {}),
        missing: expected.filter(id => !actual.includes(id)),
        added: actual.filter(id => !expected.includes(id)),
        rankChanges: matches.map(rowId => ({ rowId, rank: actual.indexOf(rowId) + 1, exactRank: expected.indexOf(rowId) + 1 })).filter(row => row.rank !== row.exactRank),
        exact: { path: exact.path, operators: explain(exact.plan), elapsedMs: exact.elapsedMs, rowIds: expected },
    };
}
function safeValue(value: unknown) {
    if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean' || value === null) return value;
    if (typeof value !== 'string' || /^\s*data:|;base64,/i.test(value)) return null;
    return value.length > 320 ? value.slice(0, 320) + '…' : value;
}
function bounded(data: Record<string, unknown>, replay?: Record<string, unknown>): LanceRead {
    if (Buffer.byteLength(JSON.stringify(data)) > 65536) throw Error('MESSAGE_TOO_LARGE');
    return { data, ...(replay ? { replay } : {}) };
}

// Common to self-hosted sessions and the authenticated Electron parent. The agent
// never selects a native method and no media, execution plans or SDK code are returned.
export async function readLance(input: LanceInput, call: (request: Extract<DriverCall, { method: 'invoke' | 'listTables' }>) => Promise<unknown>): Promise<LanceRead> {
    const { operation, table, version } = lanceInput.parse(input);
    if (operation === 'list_tables') {
        const tables = z.array(name).parse(await call({ method: 'listTables', params: {} }));
        const offset = input.offset ?? 0;
        return bounded({ tables: tables.slice(offset, offset + 100), total: tables.length });
    }
    if (!table || operation === 'list_connections') throw Error('INVALID_REQUEST');
    const invoke = (method: 'describeSnapshot' | 'queryRows' | 'searchRows', args: Record<string, unknown>) => call({ method: 'invoke', params: { method, args } });
    const info = snapshot.parse(await invoke('describeSnapshot', { table, ...(version ? { version } : {}) }));
    if (version !== undefined && version !== info.version) throw Error('SNAPSHOT_UNAVAILABLE');
    if (operation === 'describe') {
        const offset = input.offset ?? 0;
        return bounded({
            table,
            version: info.version,
            latest: info.latest,
            total: info.total,
            fieldCount: info.fields.length,
            fields: info.fields.slice(offset, offset + 64),
            indexes: info.indexes.slice(0, 32),
            versions: info.versions.slice(0, 32),
            tags: info.tags.slice(0, 32),
        });
    }
    const scalars = new Map(info.fields.filter(field => field.kind === 'scalar').map(field => [field.name, field.type]));
    const columns = input.columns ?? Array.from(scalars.keys()).slice(0, 4);
    if (!columns.length || columns.some(c => !scalars.has(c)) || input.filter?.some(f => !scalars.has(f.column))) throw Error('INVALID_COLUMN');
    const limit = operation !== 'query' && input.topK ? Math.min(input.topK, input.limit ?? 20) : (input.limit ?? 10);
    const base = { table, version: info.version, columns, limit, ...(input.filter ? { filter: input.filter } : {}) };
    let replay: Record<string, unknown> | undefined;
    if (operation === 'search' || operation === 'compare_search') {
        const mode = input.mode ?? 'vector';
        if (operation === 'compare_search' && mode !== 'vector') throw Error('INVALID_VECTOR_SEARCH');
        replay = { ...base, mode };
        if (mode !== 'fts') {
            const { vectorColumn, rowId, metric } = input;
            if (!vectorColumn || !rowId || !metric || !info.fields.some(f => f.kind === 'vector' && f.name === vectorColumn)) throw Error('INVALID_VECTOR_SEARCH');
            Object.assign(replay, { vectorColumn, rowId, metric });
        }
        if (mode !== 'vector') {
            const { textColumn, text } = input;
            if (!textColumn || !text || !scalars.has(textColumn)) throw Error('INVALID_TEXT_SEARCH');
            Object.assign(replay, { textColumn, text });
        }
    }
    const { plan, ...result } = hits.parse(replay ? await invoke('searchRows', replay) : await invoke('queryRows', { ...base, offset: input.offset ?? 0 }));
    let truncated = result.rows.length > base.limit;
    const rows = result.rows.slice(0, base.limit).map(({ row, ...hit }) => ({
        ...hit,
        row: Object.fromEntries(
            columns.map(key => {
                const value = safeValue(row[key]);
                if (value !== row[key]) truncated = true;
                return [key, value];
            }),
        ),
    }));
    const data = {
        ...result,
        table,
        version: info.version,
        rows,
        rowCount: rows.length,
        ...(truncated && { truncated: true }),
        ...(!rows.length && { columns: columns.map(name => ({ name, type: scalars.get(name) ?? 'unknown' })) }),
        ...(!replay && !input.filter?.length && !input.offset && info.total !== rows.length && { partial: true }),
    };
    if (!replay) return bounded(data);
    const search = { ...data, operators: explain(plan), mode: replay.mode, ...(replay.metric ? { metric: replay.metric } : {}) };
    if (operation !== 'compare_search') return bounded(search, replay);
    const exact = hits.parse(await invoke('searchRows', { ...replay, exact: true }));
    return bounded({ ...search, comparison: compare(result, exact, base.limit) }, replay);
}

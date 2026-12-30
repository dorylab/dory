import { queryResult, scanParams, queryParams, tableResultSchema, tableMetadataSchema, type TableResult, type Column } from '@getdory/app-protocol';
import { z } from 'zod';
import type { LanceInput } from './lance-agent.js';

export type PluginTableResult = {
    columns: Column[];
    rows: Record<string, unknown>[];
    limited: boolean;
    scope: TableResult['scope'];
    version?: string | number;
    topK?: number;
    approximate?: boolean;
    mode?: LanceInput['mode'];
    replayable?: boolean;
    reason?: 'page' | 'limit' | 'inconsistent' | 'truncated' | 'range';
};

type Input = { method?: string; args?: string; topK?: number };
type Reply = { connectionId: string; data?: unknown; truncated?: boolean; revision?: string; canDescribe?: boolean };
type Read = (input: { method: string; args: string }) => Promise<Reply>;
type Row = PluginTableResult['rows'][number];

const scan = z.object({
    rows: z.array(z.record(z.string(), z.json())).max(50),
    nextOffset: z.int().nonnegative(),
    hasMore: z.boolean(),
    partial: z.boolean().optional(),
    total: z.int().nonnegative().optional(),
});
const argsSchema = z.record(z.string(), z.json());
const MAX_ROWS = 5000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PAGES = 128;
const MAX_TIME_MS = 10000;

// Standard pages lack explicit types. Infer only unambiguous scalar types, never
// parse identifiers or decimal strings as JS numbers.
function inferColumns(rows: Row[]): Column[] {
    const fields = new Map<string, string>();
    for (const row of rows) {
        for (const [name, value] of Object.entries(row)) {
            const type = value == null ? 'unknown' : typeof value === 'object' ? 'json' : typeof value;
            const before = fields.get(name);
            if (!before || before === 'unknown') fields.set(name, type);
            else if (type !== 'unknown' && before !== type) fields.set(name, 'json');
        }
    }
    return Array.from(fields, ([name, type]) => ({ name, type }));
}

function checkSource(original: Reply, current: Reply) {
    if (original.connectionId !== current.connectionId || original.revision !== current.revision) throw Error('FORBIDDEN');
}

async function standard(input: Input, args: z.infer<typeof argsSchema>, output: Reply, next?: Read, signal?: AbortSignal): Promise<PluginTableResult | null> {
    const params = input.method === 'scan' ? scanParams.parse(args) : queryParams.parse(args);
    let rows: Row[];
    let limited: boolean;
    let version: number | undefined;
    if ('offset' in params) {
        const data = scan.safeParse(output.data);
        if (!data.success) return null;
        const page = data.data;
        rows = page.rows;
        limited = page.partial === true || page.hasMore || params.offset > 0 || page.nextOffset !== rows.length || (page.total !== undefined && page.total !== rows.length);
    } else {
        const data = queryResult.safeParse(output.data);
        if (!data.success) return null;
        const page = data.data;
        // Snapshot total is the entire table size before applying filters.
        const fields = new Set(page.rows.flatMap(row => Object.keys(row.values).map(name => name.toLowerCase())));
        let key = fields.has('id') ? 'rowId' : 'id';
        while (fields.has(key.toLowerCase())) key = '_' + key;
        rows = page.rows.map(({ id, values }) => ({ [key]: id, ...values }));
        version = page.version;
        limited =
            page.hasMore ||
            (params.version !== undefined && params.version !== page.version) ||
            (page.total !== undefined && (page.total < rows.length || (params.id === undefined && !Object.keys(params.filter ?? {}).length && page.total !== rows.length)));
    }
    if (rows.length > params.limit) return null;
    if (input.topK !== undefined) limited = true;
    let columns = inferColumns(rows);
    if (!rows.length && next && output.canDescribe !== false && !('columns' in params && params.columns)) {
        const reply = await next({ method: 'describeTable', args: JSON.stringify({ table: params.table, ...('database' in params && { database: params.database }) }) });
        signal?.throwIfAborted();
        checkSource(output, reply);
        const fields = tableMetadataSchema.shape.columns.safeParse(reply.data);
        if (!reply.truncated && fields.success) columns = fields.data;
    }
    if ('columns' in params && params.columns) {
        const byName = new Map(columns.map(column => [column.name, column]));
        const selected = params.columns;
        columns = selected.map(name => byName.get(name) ?? { name, type: 'unknown' });
        rows = rows.map(row => Object.fromEntries(selected.filter(field => Object.prototype.hasOwnProperty.call(row, field)).map(field => [field, row[field]])));
    }
    if (!tableMetadataSchema.shape.columns.safeParse(columns).success) return null;
    return { rows, columns, ...(version !== undefined && { version }), limited, scope: limited ? 'partial' : 'complete', ...(limited && { reason: 'page' as const }) };
}

// Only a versioned, gap-free chain with a unique key and an exact filtered total
// proves completeness. Unversioned offsets remain previews, even on the last page.
async function custom(input: Input, args: z.infer<typeof argsSchema>, output: Reply, first: TableResult, next?: Read, signal?: AbortSignal): Promise<PluginTableResult> {
    const { columns, version, scope, topK, approximate, replayable, page } = first;
    const rows: Row[] = [];
    const summary = { columns, rows, ...(version !== undefined && { version }), ...(input.topK && { topK: input.topK }), ...(approximate !== undefined && { approximate }) };
    const preview = (reason: NonNullable<PluginTableResult['reason']>): PluginTableResult => ({ ...summary, limited: true, scope: 'partial', reason });
    const complete = (range: 'complete' | 'topK'): PluginTableResult => ({ ...summary, limited: false, scope: range, ...(replayable && { replayable }) });
    const started = performance.now();
    let bytes = Buffer.byteLength(JSON.stringify(first));
    if (bytes > MAX_BYTES || first.rows.length > MAX_ROWS) {
        rows.push(...first.rows.slice(0, 50));
        return preview('limit');
    }
    rows.push(...first.rows);
    if ('doryPage' in args || (page && page.offset !== 0)) return preview('page');
    if (input.topK !== undefined || scope === 'topK') {
        return scope === 'topK' && topK === input.topK && rows.length === topK ? complete('topK') : preview('range');
    }
    if (approximate) return preview('range');
    if (!page) return scope === 'complete' ? complete('complete') : preview('page');
    const ids = new Set(rows.map(row => row[page.rowKey]));
    if (ids.size !== rows.length) return preview('inconsistent');
    const schema = JSON.stringify(columns);
    const seen = new Set<string>();
    let cursor = page.nextCursor;
    while (cursor) {
        if (!next || !input.method) return preview('page');
        if (seen.has(cursor) || rows.length >= page.total) return preview('inconsistent');
        if (page.total > MAX_ROWS || seen.size >= MAX_PAGES - 1 || performance.now() - started >= MAX_TIME_MS) return preview('limit');
        seen.add(cursor);
        const more = JSON.stringify({ ...args, doryPage: { cursor, version } });
        if (more.length > 16384) return preview('limit');
        signal?.throwIfAborted();
        // Permission failures and cancellation must abort delivery of earlier pages too.
        const reply = await next({ method: input.method, args: more });
        signal?.throwIfAborted();
        checkSource(output, reply);
        if (reply.truncated) return preview('truncated');
        const parsed = tableResultSchema.safeParse(reply.data);
        if (!parsed.success) return preview('inconsistent');
        const part = parsed.data;
        bytes += Buffer.byteLength(JSON.stringify(part));
        if (bytes > MAX_BYTES || performance.now() - started >= MAX_TIME_MS) return preview('limit');
        if (
            !part.page ||
            part.page.offset !== rows.length ||
            !part.rows.length ||
            part.page.total !== page.total ||
            part.page.rowKey !== page.rowKey ||
            version !== part.version ||
            part.approximate !== approximate ||
            part.replayable !== replayable ||
            JSON.stringify(part.columns) !== schema
        )
            return preview('inconsistent');
        for (const row of part.rows) {
            const key = row[page.rowKey];
            if (ids.has(key)) return preview('inconsistent');
            ids.add(key);
        }
        rows.push(...part.rows);
        cursor = part.page.nextCursor;
    }
    return rows.length === page.total ? complete('complete') : preview('inconsistent');
}

export async function normalizePluginResult(input: Input, output: Reply, next?: Read, signal?: AbortSignal): Promise<PluginTableResult | null> {
    signal?.throwIfAborted();
    if (output.truncated || !input.method || ['describeTable', 'listTables', 'listDatabases', 'describeMetadata'].includes(input.method)) return null;
    const args = argsSchema.parse(JSON.parse(input.args ?? '{}'));
    if (input.method === 'scan' || input.method === 'query') return standard(input, args, output, next, signal);
    if (!output.data || typeof output.data !== 'object' || !('kind' in output.data) || output.data.kind !== 'dory.table.v1') return null;
    const table = tableResultSchema.safeParse(output.data);
    return table.success ? custom(input, args, output, table.data, next, signal) : null;
}

const lancePage = z.object({
    version: z.int().positive(),
    rows: z.array(z.object({ rowId: z.string(), row: z.record(z.string(), z.json()), distance: z.number().optional(), score: z.number().optional() })).max(20),
    hasMore: z.boolean().optional(),
    path: z.string().optional(),
});

// Use the already restricted scalar projection from readLance. The search
// replay URL is ephemeral and cannot serve as a durable refresh descriptor.
export function normalizeLanceResult(input: LanceInput, output: Record<string, unknown>): PluginTableResult | null {
    if (!['query', 'search', 'compare_search'].includes(input.operation) || output.connectionId !== input.connectionId) return null;
    const parsed = lancePage.safeParse(output);
    if (!parsed.success) return null;
    const { version, rows: hits, path, hasMore } = parsed.data;
    if (input.version !== undefined && version !== input.version) return null;
    const search = input.operation !== 'query';
    const mode = input.mode ?? 'vector';
    if (search && output.mode !== undefined && output.mode !== mode) return null;
    const occupied = new Set(hits.flatMap(hit => Object.keys(hit.row)));
    const unique = (name: string) => {
        while (occupied.has(name)) name = '_' + name;
        return name;
    };
    const rows = hits.map(({ row, rowId, distance, score }, index) => ({
        ...row,
        [unique('rowId')]: rowId,
        ...(search && { [unique('rank')]: index + 1 }),
        ...(distance !== undefined && { [unique('distance')]: distance }),
        ...(score !== undefined && { [unique('score')]: score }),
    }));
    const columns = inferColumns(rows);
    if (!columns.length && output.columns) {
        const projection = tableMetadataSchema.shape.columns.safeParse(output.columns);
        if (projection.success) columns.push(...projection.data);
    }
    if (!columns.length && input.columns) columns.push(...input.columns.map(name => ({ name, type: 'unknown' })));
    if (!tableMetadataSchema.shape.columns.safeParse(columns).success) return null;
    const topK = input.topK;
    const ranked = search && topK !== undefined && topK === rows.length && topK <= (input.limit ?? 20);
    const limited =
        Boolean(input.offset || output.truncated || output.partial || output.timedOut) ||
        new Set(hits.map(hit => hit.rowId)).size !== rows.length ||
        (search ? !ranked : hasMore !== false || topK !== undefined);
    return {
        columns,
        rows,
        version,
        limited,
        scope: limited ? 'partial' : search ? 'topK' : 'complete',
        ...(search && { mode, approximate: mode !== 'fts' && path !== 'scan', ...(topK && { topK }) }),
        ...(limited && { reason: search ? ('range' as const) : ('page' as const) }),
    };
}

import { z } from 'zod';

// A read result is data only. The host binds the source, actor, and evidence IDs.
const name = z
    .string()
    .min(1)
    .max(1024)
    .refine(value => !!value.trim() && !/[\p{Cc}\p{Bidi_Control}]/u.test(value) && !['__proto__', 'prototype', 'constructor'].includes(value));
const column = z.strictObject({ name, type: z.string().trim().min(1).max(1024), nullable: z.boolean().optional() });
const columns = z
    .array(column)
    .min(1)
    .max(512)
    .refine(fields => new Set(fields.map(field => field.name)).size === fields.length);
const revision = z.union([z.string().min(1).max(512), z.int().nonnegative()]);
const cell = z.json().refine(value => typeof value !== 'number' || !Number.isInteger(value) || Number.isSafeInteger(value), 'Encode large integers as strings');

export const tableMetadataSchema = z.strictObject({
    version: z.literal(1),
    columns,
    coverage: z.enum(['complete', 'partial']),
    origin: z.enum(['declared', 'sampled']),
});

export function tableMetadata(input: Omit<z.input<typeof tableMetadataSchema>, 'version'>) {
    return tableMetadataSchema.parse({ ...input, version: 1 });
}

/** A scoped continuation token. It must stay valid across short-lived driver sessions. */
export const tableContinuationSchema = z.strictObject({ cursor: z.string().min(1).max(4096), version: revision });
const page = z.strictObject({
    offset: z.int().nonnegative(),
    total: z.int().nonnegative(),
    rowKey: name,
    nextCursor: tableContinuationSchema.shape.cursor.optional(),
});

export const tableResultSchema = z
    .strictObject({
        kind: z.literal('dory.table.v1'),
        columns,
        rows: z.array(z.record(name, cell)).max(10000),
        scope: z.enum(['complete', 'partial', 'topK']),
        topK: z.int().positive().optional(),
        approximate: z.boolean().optional(),
        replayable: z.boolean().optional(),
        version: revision.optional(),
        page: page.optional(),
    })
    .refine(result => {
        const { columns, rows, page, version, scope, topK } = result;
        if ((scope === 'topK') !== (topK !== undefined) || (topK !== undefined && rows.length > topK)) return false;
        const names = new Set(columns.map(c => c.name));
        if (!rows.every(row => Object.keys(row).length === names.size && Object.keys(row).every(key => names.has(key)))) return false;
        if (!page) return true;
        if (version === undefined || scope !== 'partial' || !names.has(page.rowKey)) return false;
        if (page.offset + rows.length > page.total || (page.nextCursor && !rows.length)) return false;
        return rows.every(row => {
            const id = row[page.rowKey];
            return typeof id === 'string' ? id.length > 0 : typeof id === 'number' && Number.isSafeInteger(id);
        });
    }, 'Invalid tabular read result');

export type TableResult = z.output<typeof tableResultSchema>;
export function tableResult(input: Omit<z.input<typeof tableResultSchema>, 'kind'>): TableResult {
    return tableResultSchema.parse({ ...input, kind: 'dory.table.v1' });
}

/** Slice one bounded, deterministically ordered result. Recompute it on every
 * request. The content digest binds the continuation to both query and data,
 * even when the driver opens a new session. It does not authorize a request. */
export async function tableResultPage(input: {
    columns: TableResult['columns'];
    rows: Record<string, unknown>[];
    identity: unknown;
    doryPage?: z.input<typeof tableContinuationSchema>;
    pageSize?: number;
    replayable?: boolean;
    partial?: boolean;
}): Promise<TableResult> {
    const { columns, rows, identity, replayable = false } = input;
    const pageSize = z
        .int()
        .min(1)
        .max(1000)
        .parse(input.pageSize ?? 50);
    const continuation = tableContinuationSchema.optional().parse(input.doryPage);
    const partial = !!input.partial || rows.length > 5000;
    const count = Math.min(pageSize, rows.length);
    const parse = (data: Record<string, unknown>[], scope: 'complete' | 'partial') =>
        tableResultSchema.parse({ kind: 'dory.table.v1', columns, rows: data, scope, replayable: !partial && replayable });
    const fits = (result: TableResult) => JSON.stringify(result).length <= 48000;
    if (partial) {
        if (continuation) throw Error('SNAPSHOT_CHANGED');
        for (let n = count; ; n = Math.floor(n / 2)) {
            const result = parse(rows.slice(0, n), 'partial');
            if (fits(result)) return result;
            if (n <= 1) throw Error('RESULT_ROW_TOO_LARGE');
        }
    }
    if (rows.length <= pageSize) {
        const result = parse(rows, 'complete');
        if (fits(result)) {
            if (continuation) throw Error('SNAPSHOT_CHANGED');
            return result;
        }
    }
    if (columns.length >= 512 || !rows.length) throw Error('RESULT_SCHEMA_TOO_LARGE');
    const serialized = JSON.stringify([identity, pageSize, columns, rows]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
    const version = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2, '0')).join('');
    const offset = continuation ? Number(continuation.cursor) : 0;
    if (continuation && (continuation.version !== version || !Number.isSafeInteger(offset) || offset < 1 || offset >= rows.length || String(offset) !== continuation.cursor)) {
        throw Error('SNAPSHOT_CHANGED');
    }
    let rowKey = '_rowNumber';
    while (columns.some(column => column.name === rowKey)) rowKey = '_' + rowKey;
    for (let n = Math.min(count, rows.length - offset); n > 0; n = Math.floor(n / 2)) {
        const data = parse(rows.slice(offset, offset + n), 'partial');
        const page = tableResult({
            ...data,
            columns: [...columns, { name: rowKey, type: 'INTEGER', nullable: false }],
            rows: data.rows.map((row, i) => ({ ...row, [rowKey]: offset + i + 1 })),
            version,
            page: { offset, total: rows.length, rowKey, ...(offset + n < rows.length && { nextCursor: String(offset + n) }) },
        });
        if (fits(page)) return page;
    }
    throw Error('RESULT_ROW_TOO_LARGE');
}

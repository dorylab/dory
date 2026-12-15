import { DataType, type RecordBatch, type Schema } from 'apache-arrow';

import type { DataStream, SerializableDataColumn, SerializableDataPage } from './types';
import { onceAsync } from './lifecycle';

const DISPLAY_NAME_METADATA = 'dory.displayName';
const DATABASE_TYPE_METADATA = 'dory.databaseType';
const LOGICAL_TYPE_METADATA = 'dory.logicalType';

export function serializableColumns(schema: Schema): SerializableDataColumn[] {
    return schema.fields.map(field => ({
        name: field.name,
        displayName: field.metadata.get(DISPLAY_NAME_METADATA) ?? field.name,
        type: field.type.toString(),
        databaseType: field.metadata.get(DATABASE_TYPE_METADATA),
        logicalType: field.metadata.get(LOGICAL_TYPE_METADATA),
        nullable: field.nullable,
    }));
}

export type LargeResultCell = { ordinal: number; column: string; bytes: number; binary: boolean; prefix: string };
export type GridPreview = { rows: Record<string, unknown>[]; cells: LargeResultCell[] };

// Inspect the Arrow offsets before decoding a string or allocating base64.
export function largeCellAt(batch: RecordBatch, column: number, row: number, ordinal: number, threshold: number): LargeResultCell | undefined {
    const { valueOffsets, values } = batch.data.children[column]!;
    if (!valueOffsets) return;
    const start = Number(valueOffsets[row]);
    const bytes = Number(valueOffsets[row + 1]) - start;
    if (bytes < threshold) return;
    const field = batch.schema.fields[column]!;
    const binary = DataType.isBinary(field.type);
    if ((!binary && !DataType.isUtf8(field.type)) || !batch.getChildAt(column)?.isValid(row)) return;
    const prefix = Buffer.from(values.buffer, values.byteOffset + start, Math.min(bytes, binary ? 36 : 96)).toString(binary ? 'base64' : 'utf8');
    return { ordinal, column: field.name, bytes, binary, prefix };
}

type PreviewBudget = { remaining: number; threshold: number; cells: LargeResultCell[]; offset: number; gridRows: number };

function readBatch(batch: RecordBatch, limit: number, budget?: PreviewBudget) {
    const rowLimit = Math.min(batch.numRows, Math.max(0, Math.floor(limit)));
    const rows: Array<Record<string, unknown>> = [];
    const vectors = batch.schema.fields.map((_, index) => batch.getChildAt(index));
    for (let rowIndex = 0; rowIndex < rowLimit; rowIndex++) {
        const ordinal = (budget?.offset ?? 0) + rowIndex;
        if (budget?.cells.length && ordinal >= budget.gridRows) break;
        const before = budget?.cells.length ?? 0;
        const row: Record<string, unknown> = {};
        for (let columnIndex = 0; columnIndex < batch.schema.fields.length; columnIndex++) {
            const field = batch.schema.fields[columnIndex]!;
            if (budget) {
                const cell = budget.threshold !== Infinity && largeCellAt(batch, columnIndex, rowIndex, ordinal, budget.threshold);
                if (cell) {
                    if (ordinal >= budget.gridRows) return rows;
                    budget.cells.push(cell);
                    row[field.name] = null;
                    continue;
                }
                const offsets = batch.data.children[columnIndex]!.valueOffsets;
                if (offsets && Number(offsets[rowIndex + 1]) - Number(offsets[rowIndex]) > budget.remaining) {
                    budget.cells.length = before;
                    return rows;
                }
            }
            row[field.name] = serializeArrowValue(vectors[columnIndex]?.get(rowIndex), field.type);
        }
        if (budget) {
            budget.remaining -= Buffer.byteLength(JSON.stringify(row)) + 1;
            if (budget.remaining < 0) {
                budget.cells.length = before;
                break;
            }
        }
        rows.push(row);
    }
    return rows;
}

export function recordBatchToSerializableRows(batch: RecordBatch, limit = Infinity, maxBytes = Infinity) {
    return readBatch(batch, limit, Number.isFinite(maxBytes) ? { remaining: maxBytes, threshold: Infinity, cells: [], offset: 0, gridRows: Infinity } : undefined);
}

export async function collectSerializableDataPage(stream: DataStream, limit: number): Promise<SerializableDataPage> {
    const normalizedLimit = Math.max(0, Math.floor(limit));
    const rows: Array<Record<string, unknown>> = [];
    let observed = 0;
    try {
        for await (const batch of stream.batches()) {
            observed += batch.numRows;
            const remaining = normalizedLimit - rows.length;
            if (remaining > 0) rows.push(...recordBatchToSerializableRows(batch, remaining));
        }
    } finally {
        await stream.close();
    }
    return {
        columns: serializableColumns(stream.schema),
        rows,
        rowCount: stream.rowCount ?? observed,
        truncated: observed > rows.length || (stream.rowCount != null && stream.rowCount > rows.length),
    };
}

export async function prefetchSerializableDataStream(
    source: DataStream,
    limit: number,
    maxBytes = Infinity,
    grid?: { threshold: number; rows: number },
): Promise<{ stream: DataStream; page: SerializableDataPage; prefetchedBatchCount: number; gridPreview?: GridPreview; fallbackRows: () => Record<string, unknown>[] }> {
    const budget: PreviewBudget = { remaining: maxBytes, threshold: grid?.threshold ?? Infinity, cells: [], offset: 0, gridRows: grid?.rows ?? Infinity };
    const normalizedLimit = Math.max(0, Math.floor(limit));
    const iterator = source.batches()[Symbol.asyncIterator]();
    const bufferedBatches: RecordBatch[] = [];
    const rows: Array<Record<string, unknown>> = [];
    let observedRows = 0;
    let sourceDone = false;

    try {
        while (rows.length < normalizedLimit) {
            const next = await iterator.next();
            if (next.done) {
                sourceDone = true;
                break;
            }
            bufferedBatches.push(next.value);
            observedRows += next.value.numRows;
            const remaining = normalizedLimit - rows.length;
            budget.offset = rows.length;
            const page = readBatch(next.value, remaining, grid || Number.isFinite(maxBytes) ? budget : undefined);
            rows.push(...page);
            if (page.length < Math.min(remaining, next.value.numRows)) break;
            if (budget.cells.length && rows.length >= budget.gridRows) break;
        }
    } catch (error) {
        await source.close().catch(() => undefined);
        throw error;
    }

    const close = onceAsync(async () => {
        await iterator.return?.();
        await source.close();
    });
    let consumed = false;
    const stream: DataStream = {
        schema: source.schema,
        metadata: source.metadata,
        rowCount: source.rowCount,
        batches: () => {
            if (consumed) throw new Error('DATA_STREAM_ALREADY_CONSUMED');
            consumed = true;
            return (async function* () {
                try {
                    for (const batch of bufferedBatches) yield batch;
                    if (!sourceDone) {
                        for (;;) {
                            const next = await iterator.next();
                            if (next.done) return;
                            yield next.value;
                        }
                    }
                } finally {
                    await close();
                }
            })();
        },
        close,
    };

    return {
        stream,
        prefetchedBatchCount: bufferedBatches.length,
        gridPreview: budget.cells.length ? { rows, cells: budget.cells } : undefined,
        // Only stores without a full artifact need the old inline representation.
        fallbackRows: () => {
            const fallback: Record<string, unknown>[] = [];
            const rawBudget = { ...budget, remaining: maxBytes, threshold: Infinity, cells: [] };
            for (const batch of bufferedBatches) {
                const remaining = normalizedLimit - fallback.length;
                if (!remaining) break;
                const values = readBatch(batch, remaining, rawBudget);
                fallback.push(...values);
                if (values.length < batch.numRows) break;
            }
            return fallback;
        },
        page: {
            columns: serializableColumns(source.schema),
            rows: budget.cells.length ? rows.slice(0, budget.cells[0]!.ordinal) : rows,
            rowCount: source.rowCount ?? observedRows,
            truncated: !!budget.cells.length || !sourceDone || observedRows > rows.length || (source.rowCount != null && source.rowCount > rows.length),
        },
    };
}

export function serializeArrowValue(value: unknown, type: DataType): unknown {
    if (value === null || value === undefined) return null;
    if (typeof value === 'bigint') return value.toString();
    if (DataType.isDecimal(type) && value instanceof Uint32Array) return decimalWordsToString(value, type.scale);
    if (DataType.isBinary(type) && value instanceof Uint8Array) return Buffer.from(value).toString('base64');
    if (DataType.isDate(type)) return new Date(Number(value)).toISOString().slice(0, 10);
    if (DataType.isTimestamp(type)) return new Date(Number(value)).toISOString();
    if (DataType.isTime(type)) return formatTime(Number(value));
    if (value instanceof Date) return value.toISOString();
    if (ArrayBuffer.isView(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64');
    if (Array.isArray(value)) return value.map(item => serializeNestedValue(item));
    if (typeof value === 'object') return serializeNestedValue(value);
    return value;
}

function serializeNestedValue(value: unknown): unknown {
    if (value === null || value === undefined) return null;
    if (typeof value === 'bigint') return value.toString();
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Uint8Array) return Buffer.from(value).toString('base64');
    if (Array.isArray(value)) return value.map(item => serializeNestedValue(item));
    if (typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, serializeNestedValue(item)]));
    return value;
}

function decimalWordsToString(words: Uint32Array, scale: number) {
    let unsigned = BigInt(0);
    for (let index = Math.min(3, words.length - 1); index >= 0; index -= 1) {
        unsigned = (unsigned << BigInt(32)) | BigInt(words[index]!);
    }
    const signed = (unsigned & (BigInt(1) << BigInt(127))) !== BigInt(0) ? unsigned - (BigInt(1) << BigInt(128)) : unsigned;
    const negative = signed < BigInt(0);
    const digits = (negative ? -signed : signed).toString().padStart(scale + 1, '0');
    const text = scale > 0 ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
    return negative ? `-${text}` : text;
}

function formatTime(milliseconds: number) {
    const hours = Math.floor(milliseconds / 3_600_000);
    const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
    const seconds = Math.floor((milliseconds % 60_000) / 1000);
    const millis = milliseconds % 1000;
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

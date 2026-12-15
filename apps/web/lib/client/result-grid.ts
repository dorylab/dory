import type { GridPreview, LargeResultCell } from '@dory/resultset';
import { executeActionClient, type ExecuteActionClientOptions } from '@/lib/actions/client';
import { authFetch } from './auth-fetch';

// Only construct references from the server's separate page metadata. JSON
// values returned by a query cannot masquerade as a reference.
export class DeferredCell {
    readonly url: string;
    constructor(
        resultSetId: string,
        readonly info: LargeResultCell,
        readonly pending = false,
    ) {
        this.url = '/api/result-set-cell?' + new URLSearchParams({ resultSetId, column: info.column, ordinal: String(info.ordinal) });
    }

    async read(signal?: AbortSignal) {
        if (this.pending) throw new Error('Result still being saved');
        const response = await authFetch(this.url, { signal });
        if (!response.ok || response.headers.get('content-type') !== 'application/octet-stream') throw new Error('Cell unavailable');
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length !== this.info.bytes) throw new Error('Incomplete cell');
        return this.info.binary ? bytes : new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    }
}

export function initialGridRows(resultSetId: string, preview: GridPreview, pending: boolean) {
    const rows = preview.rows.map(row => ({ ...row }));
    for (const cell of preview.cells) {
        const row = rows[cell.ordinal];
        if (row && Object.hasOwn(row, cell.column)) row[cell.column] = new DeferredCell(resultSetId, cell, pending);
    }
    return rows;
}

type GridPage = { resultSetId: string; rows: Record<string, unknown>[]; deferredCells?: (LargeResultCell & { row: number })[] };

export async function readGridRows<T extends { rows: Record<string, unknown>[] }>(input: object, options?: ExecuteActionClientOptions): Promise<T> {
    const page = await executeActionClient<T & GridPage>('resultSet.rows.read', { ...input, deferLargeCells: true }, options);
    for (const { row, ...info } of page.deferredCells ?? []) {
        Object.defineProperty(page.rows[row]!, info.column, { value: new DeferredCell(page.resultSetId, info), enumerable: true, configurable: true, writable: true });
    }
    return page;
}

export function rawCellValue(value: unknown) {
    if (!(value instanceof Uint8Array)) return value;
    const chunks: string[] = [];
    // Keep chunks aligned to complete base64 triples.
    const step = 3 * 8192;
    for (let i = 0; i < value.length; i += step) chunks.push(btoa(String.fromCharCode(...value.subarray(i, i + step))));
    return chunks.join('');
}

export async function resolveRow(row: Record<string, unknown>, signal?: AbortSignal) {
    const result = { ...row };
    for (const [name, value] of Object.entries(row)) {
        if (value instanceof DeferredCell) result[name] = rawCellValue(await value.read(signal));
    }
    return result;
}

export function hasDeferredCells(rows: Record<string, unknown>[]) {
    return rows.some(row => Object.values(row).some(value => value instanceof DeferredCell));
}

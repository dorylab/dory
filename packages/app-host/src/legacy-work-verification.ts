import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { DriverCall } from '@getdory/app-protocol';
// Compatibility for signed releases predating workVerify_*. New apps supply their own verifier.
type StudioChange = {
    driver: 'mongodb' | 'elasticsearch' | 'lancedb';
    table: string;
    operation: 'insert' | 'update' | 'delete';
    id?: unknown;
    version?: unknown;
    values?: Row;
};

function documentTarget(driver: 'mongodb' | 'elasticsearch', table: string, id: unknown) {
    if (driver === 'elasticsearch') return { index: table, id };
    const [database, ...collection] = table.split('.');
    if (!collection.length) throw Error('INVALID_REQUEST');
    return { database, collection: collection.join('.'), id };
}

export function legacyChange(app: { id: string; version: string }, method: string, args: Row): StudioChange | undefined {
    const release = app.id + '@' + app.version;
    const driver =
        release === 'dory.mongodb-studio@0.3.1'
            ? 'mongodb'
            : release === 'dory.elasticsearch-studio@0.3.0'
              ? 'elasticsearch'
              : release === 'dory.lancedb-studio@1.2.0'
                ? 'lancedb'
                : undefined;
    const operation = method.slice('workWrite_'.length);
    if (!driver || (operation !== 'insert' && operation !== 'update' && operation !== 'delete')) return;
    const table = driver === 'mongodb' ? String(args.database) + '.' + String(args.collection) : String(args.table ?? args.index);
    return {
        driver,
        table,
        operation,
        id: args.rowId ?? args.id,
        version: args.version,
        values: operation === 'delete' ? {} : record.parse(operation === 'update' ? args.patch : (args.document ?? args.row)),
    };
}

type Call = (request: DriverCall) => Promise<unknown>;
const record = z.record(z.string(), z.unknown());
type Row = z.infer<typeof record>;
type Verdict = 'matched' | 'mismatch' | 'inconclusive';

function same(actual: unknown, expected: unknown, driver: StudioChange['driver'], type?: string): boolean {
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => same(actual[i], v, driver, type));
    if (typeof expected === 'number') {
        if (driver === 'mongodb' && actual && typeof actual === 'object') {
            // MongoDB returns canonical Extended JSON, including for plain numeric fields.
            const entries = Object.entries(actual);
            if (entries.length === 1 && /^\$number(Int|Double|Long)$/.test(entries[0][0])) return Number(entries[0][1]) === expected;
        }
        if (driver === 'lancedb' && type) {
            if (type.includes('Float32')) return actual === Math.fround(expected);
            if (type.endsWith('Int64') && Number.isSafeInteger(expected)) return actual === String(expected) || actual === expected;
        }
    }
    if (expected && typeof expected === 'object') {
        if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return false;
        if (driver !== 'elasticsearch' && Object.keys(actual).length !== Object.keys(expected).length) return false;
        return matches(record.parse(actual), record.parse(expected), driver);
    }
    return actual === expected;
}

function matches(row: Row, values: Row, driver: StudioChange['driver'], types?: Map<string, string>) {
    return Object.entries(values).every(([key, value]) => Object.prototype.hasOwnProperty.call(row, key) && same(row[key], value, driver, types?.get(key)));
}

// Lance row IDs belong to a snapshot. An update can move a row. Compare candidate
// IDs across exactly one commit, then read the new row including full vectors.
async function verifyLance(input: StudioChange, call: Call): Promise<Verdict> {
    const { table, version, id, operation } = input;
    if (typeof version !== 'number') return 'inconclusive';
    const invoke = (method: string, args: Row) => call({ method: 'invoke', params: { method, args: { table, ...args } } });
    const snapshot = z.object({ version: z.int(), total: z.int().nonnegative(), fields: z.array(z.object({ name: z.string(), kind: z.string(), type: z.string() })) });
    const before = snapshot.parse(await invoke('describeSnapshot', { version }));
    const after = snapshot.parse(await invoke('describeSnapshot', {}));
    if (before.version !== version || after.version !== version + 1) return 'inconclusive';
    if (after.total !== before.total + (operation === 'insert' ? 1 : operation === 'delete' ? -1 : 0)) return 'mismatch';
    const types = new Map(before.fields.map(f => [f.name, f.type]));
    const scalars = before.fields.filter(f => f.kind === 'scalar').map(f => f.name);
    const original = operation === 'insert' || !scalars.length ? {} : record.parse(await invoke('readRow', { version, rowId: id, columns: scalars }));
    const expected = operation === 'delete' ? original : { ...original, ...input.values };
    const filter = scalars
        .filter(k => Object.prototype.hasOwnProperty.call(expected, k) && (typeof expected[k] !== 'number' || types.get(k)?.includes('Int')))
        .slice(0, 16)
        .map(column => (expected[column] === null ? { column, op: 'isNull' } : { column, op: 'eq', value: String(expected[column]) }));
    const page = z.object({ rows: z.array(z.object({ rowId: z.string() })), hasMore: z.boolean() });
    const candidates = async (v: number) => page.parse(await invoke('queryRows', { version: v, offset: 0, limit: 20, columns: [scalars[0] ?? before.fields[0].name], filter }));
    const previous = await candidates(version);
    const current = await candidates(after.version);
    if (previous.hasMore || current.hasMore) return 'inconclusive';
    const oldIds = new Set(previous.rows.map(r => r.rowId));
    if (operation === 'delete') {
        if (typeof id !== 'string' || !oldIds.delete(id)) return 'inconclusive';
        return current.rows.length === oldIds.size && current.rows.every(r => oldIds.has(r.rowId)) ? 'matched' : 'mismatch';
    }
    const changed = current.rows.filter(r => !oldIds.has(r.rowId) || (operation === 'update' && r.rowId === id));
    if (!current.rows.length) return 'mismatch';
    if (changed.length !== 1) return 'inconclusive';
    const row = record.parse(await invoke('readRow', { version: after.version, rowId: changed[0].rowId, columns: Object.keys(expected) }));
    return matches(row, expected, 'lancedb', types) ? 'matched' : 'mismatch';
}

async function check(input: StudioChange, call: Call, signal: AbortSignal): Promise<Verdict> {
    const { driver, table, id } = input;
    if (driver === 'lancedb') return verifyLance(input, call);
    if (input.operation !== 'delete') {
        const { document } = z.object({ document: record }).parse(await call({ method: 'invoke', params: { method: 'getDocument', args: documentTarget(driver, table, id) } }));
        if (driver === 'mongodb' && !same(document._id, id, driver)) return 'mismatch';
        return matches(document, record.parse(input.values), driver) ? 'matched' : 'mismatch';
    }
    // A failed getDocument is not evidence of deletion. Require an explicit empty result.
    if (driver === 'mongodb') {
        const { database, collection } = documentTarget(driver, table, id);
        const result = await call({
            method: 'invoke',
            params: { method: 'find', args: { database, collection, body: { filter: { _id: id }, projection: { _id: 1 }, limit: 1 } } },
        });
        const page = z.object({ rows: z.array(record), cursor: z.string().optional() }).parse(result);
        return page.rows.length ? 'mismatch' : page.cursor ? 'inconclusive' : 'matched';
    }
    // Elasticsearch opens a fresh search snapshot on each read. Allow time for refresh.
    for (const wait of [0, 350, 750, 1500]) {
        if (wait) await delay(wait, undefined, { signal });
        const body = { query: { term: { _id: id } }, size: 1, track_total_hits: true, _source: false };
        const result = await call({ method: 'invoke', params: { method: 'search', args: { index: table, body } } });
        const page = z
            .object({
                timedOut: z.literal(false),
                shards: z.object({ failed: z.literal(0), successful: z.int().positive() }),
                total: z.object({ value: z.int(), relation: z.literal('eq') }),
                rows: z.array(record),
            })
            .parse(result);
        if (page.total.value === 0 && !page.rows.length) return 'matched';
    }
    return 'mismatch';
}

// No raw record crosses the verification boundary. Driver methods and targets are server-selected.
export async function verifyStudio(input: StudioChange, call: Call, signal: AbortSignal) {
    signal.throwIfAborted();
    const verdict = await check(input, call, signal);
    signal.throwIfAborted();
    return { verdict };
}

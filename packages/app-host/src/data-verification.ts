import { isDeepStrictEqual } from 'node:util';
import { queryResult, type DriverCall, type ParsedCall, type QueryParams, type WorkVerificationResult } from '@getdory/app-protocol';
import { z } from 'zod';

type Change = Extract<ParsedCall, { method: 'insert' | 'update' | 'delete' }>;
type Read = (call: DriverCall) => Promise<unknown>;
type Verdict = WorkVerificationResult['verdict'];

function equal(actual: unknown, expected: unknown, type?: string): boolean {
    if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((v, i) => equal(actual[i], v, type));
    if (typeof expected === 'number' && type?.includes('Float32')) return actual === Math.fround(expected);
    if (typeof expected === 'number' && type?.endsWith('Int64') && Number.isSafeInteger(expected)) return actual === String(expected) || actual === expected;
    return isDeepStrictEqual(actual, expected);
}

function matches(row: Record<string, unknown>, values: Record<string, unknown>, types?: Map<string, string>) {
    return Object.entries(values).every(([key, value]) => Object.prototype.hasOwnProperty.call(row, key) && equal(row[key], value, types?.get(key)));
}

// A fresh exact read is the only evidence for stable IDs. No response, partial
// pages, and reads returning the wrong identity cannot prove absence.
async function check(change: Change, snapshots: boolean, read: Read): Promise<Verdict> {
    const { table, id, version } = change.params;
    const query = async (params: Omit<QueryParams, 'table' | 'limit'>) =>
        queryResult.parse(await read({ method: 'query', params: { table, ...params, limit: params.id === undefined ? 20 : 1 } }));
    if (!snapshots) {
        if (id === undefined) return 'inconclusive';
        const page = await query({ id });
        const [row] = page.rows;
        if (page.hasMore || page.rows.length > 1 || (row && !isDeepStrictEqual(row.id, id))) return 'inconclusive';
        if (change.method === 'delete') return row ? 'mismatch' : 'matched';
        return row && matches(row.values, change.params.values) ? 'matched' : 'mismatch';
    }

    // For snapshot-scoped IDs an update can relocate a row. Identify the one
    // changed candidate across adjacent versions, never guess from a row count.
    if (typeof version !== 'number') return 'inconclusive';
    const original = id === undefined ? undefined : await query({ id, version });
    const prior = original?.rows[0];
    if (id !== undefined && (!prior || original?.rows.length !== 1 || !isDeepStrictEqual(prior.id, id) || original?.version !== version || original.hasMore)) return 'inconclusive';
    const expected = { ...prior?.values, ...(change.method === 'delete' ? {} : change.params.values) };
    const columns = z.array(z.object({ name: z.string(), type: z.string() })).parse(await read({ method: 'describeTable', params: { table } }));
    const types = new Map(columns.map(c => [c.name, c.type]));
    const filter: NonNullable<QueryParams['filter']> = Object.create(null);
    for (const [name, value] of Object.entries(expected)) {
        if (typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && types.get(name)?.includes('Int')) || value === null) filter[name] = value;
        if (Object.keys(filter).length >= 16) break;
    }
    const before = await query({ version, filter });
    const after = await query({ filter });
    if (before.version !== version || after.version !== version + 1 || before.hasMore || after.hasMore || before.total === undefined || after.total === undefined)
        return 'inconclusive';
    if (after.total !== before.total + (change.method === 'insert' ? 1 : change.method === 'delete' ? -1 : 0)) return 'mismatch';
    const previous = (key: unknown) => before.rows.some(row => isDeepStrictEqual(row.id, key));
    if (change.method === 'delete') {
        if (!previous(id)) return 'inconclusive';
        return after.rows.length === before.rows.length - 1 && after.rows.every(row => !isDeepStrictEqual(row.id, id) && previous(row.id)) ? 'matched' : 'mismatch';
    }
    // A new matching row alone cannot prove an update when the original row
    // still exists unchanged or when another candidate has disappeared.
    if (change.method === 'update' && !after.rows.some(row => isDeepStrictEqual(row.id, id))) {
        const oldId = await query({ id, version: after.version });
        if (oldId.version !== after.version || oldId.hasMore || oldId.rows.length) return 'inconclusive';
    }
    if (before.rows.some(row => !isDeepStrictEqual(row.id, id) && !after.rows.some(next => isDeepStrictEqual(row.id, next.id)))) return 'inconclusive';
    const changed = after.rows.filter(row => !previous(row.id) || isDeepStrictEqual(row.id, id));
    if (!after.rows.length) return 'mismatch';
    if (changed.length !== 1) return 'inconclusive';
    return matches(changed[0].values, expected, types) ? 'matched' : 'mismatch';
}

export async function verifyDataChange(change: Change, snapshots: boolean, read: Read): Promise<WorkVerificationResult> {
    return { verdict: await check(change, snapshots, read) };
}

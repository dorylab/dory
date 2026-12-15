import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { AppAggregate, AppFilter, AppPage, AppQuery, AppViewConfig } from '@getdory/app-protocol';
import { compileAppQuery, compileAppPreview, executeAppQuery } from '@dory/drivers/connection-app';

import { drivers, fixture, start, events } from './connection-app-fixture';

const base: AppQuery = { viewId: randomUUID(), from: start, to: start + 2_500_000 };
test('reject undeclared paths, SQL, invalid limits/cursors, unapproved drivers and forged projections', () => {
    const config: AppViewConfig = { source: { database: 'db', table: 'events' }, timeField: 'time', timeUnit: 'ms', message: 'message' };
    const columns = [{ columnName: 'time', columnType: 'BIGINT' }, { columnName: 'message' }];
    for (const driver of drivers) {
        const compile = (q: AppQuery) => compileAppQuery(driver, config, columns, q);
        for (const bad of [
            { sql: 'SELECT 1' },
            { table: 'hidden' },
            { order: 'ASC;' },
            { limit: 201 },
            { limit: -1 },
            { cursor: 'not a cursor' },
            { columns: [['missing']] },
            { columns: [['message', 'a']] },
            { filters: [{ field: ['message'], op: 'in', value: '123' }] },
            { filters: [{ field: ['time'], op: 'eq', value: null }] },
        ])
            assert.throws(() => compile({ ...base, ...bad } as AppQuery));
        const keyword = "中文_' OR 1=1; -- % ?\\";
        const statement = compile({ ...base, keyword });
        assert(!statement.sql.includes(keyword));
        assert(!statement.explain.includes(keyword));
    }
    assert.throws(() => compileAppQuery('mysql', config, columns, base));
});

for (const driver of drivers) {
    const port = Number(process.env['DORY_DISCOVER_' + driver.toUpperCase() + '_PORT']);
    test(`${driver} OTel 10k`, { skip: driver !== 'duckdb' && !port }, async t => {
        const { connection, config, columns } = await fixture(t, driver, port);
        const compile = (q: AppQuery | AppAggregate, view = config) => compileAppQuery(driver, view, columns, q);
        async function query(input: Partial<AppQuery> = {}, view = config): Promise<AppPage> {
            const result = await executeAppQuery(connection, compile({ ...base, ...input }, view));
            assert('rows' in result);
            return result;
        }
        async function counts(filters: AppFilter[] = [], keyword?: string, view = config) {
            const result = await executeAppQuery(connection, compile({ ...base, kind: 'histogram', keyword, filters }, view));
            assert('buckets' in result);
            assert.equal(result.intervalMs, 31_250);
            assert(result.buckets.every(bucket => bucket.time >= base.from && bucket.time < base.to));
            return result.buckets.reduce((total, bucket) => total + bucket.count, 0);
        }
        await t.test('sample, keyword escaping, no automatic execution of explained SQL', async () => {
            const database = config.source.database;
            assert((await connection.listDatabases()).some(entry => entry.value === database));
            assert((await connection.listTables(database)).some(entry => entry.value === config.source.table));
            const sample = await executeAppQuery(connection, compileAppPreview(driver, config.source, columns));
            assert('rows' in sample);
            assert.equal(sample.rows.length, 3);
            const raw = sample.rows[0].attributes;
            const attributes = typeof raw === 'string' ? JSON.parse(raw) : raw;
            assert.equal(attributes['http.route'], '/orders');
            const first = await query();
            assert.equal(first.rows.length, 100);
            assert.equal(first.rows[0].__dory_time, String(BigInt(events.at(-1)!.ms) * 1_000_000n));
            assert.equal(await counts(), 10000);
            assert.equal(await counts([], '中文 TIMEOUT 100% _ ?'), 1000);
            assert.equal(await counts([], "' OR 1=1; --"), 0);
            const sql = compile({ ...base, keyword: '中文 timeout', limit: 1 }).explain;
            assert.equal((await connection.query(sql)).rows.length, 2);
        });
        await t.test('half-open window and native date', async () => {
            const data = await query({ from: start + 1, to: start + 2000 });
            assert.equal(data.rows.length, 4);
            const native = await query({ from: start + 1, to: start + 2000 }, { ...config, timeField: 'observed', timeUnit: 'native' });
            assert.equal(native.rows.length, 4);
            assert.equal(native.rows[0].__dory_time, data.rows[0].__dory_time);
        });
        await t.test('10k cursor pages with tied times, projected rows, offset fallback and surrounding records', async () => {
            const ids = new Set<number>();
            let cursor: string | undefined;
            do {
                const page = await query({ cursor, limit: 199, columns: [['id']] });
                assert.equal(page.hasMore, Boolean(page.nextCursor));
                cursor = page.nextCursor;
                for (const row of page.rows) {
                    assert.equal(Object.keys(row).length, 2);
                    assert(!ids.has(Number(row.id)));
                    ids.add(Number(row.id));
                }
            } while (cursor);
            assert.equal(ids.size, events.length);
            const anchor = { time: String(BigInt(events[1002].ms) * 1_000_000n), id: '1002' };
            for (const order of ['asc', 'desc'] as const) {
                const page = await query({ anchor, order, limit: 20 });
                assert.equal(page.rows.length, 20);
                assert.equal(Number(page.rows[0].id), order === 'asc' ? 1003 : 1001);
            }
            const trace = await query({ order: 'asc', filters: [{ field: ['trace_id'], op: 'eq', value: 'trace-123' }] });
            assert.equal(trace.rows.length, 8);
            assert.equal(Number(trace.rows[0].id), 1231);
            const fallback = { ...config, uniqueId: undefined };
            const first = await query({ limit: 7 }, fallback);
            const second = await query({ limit: 7, cursor: first.nextCursor }, fallback);
            assert.equal(new Set([...first.rows, ...second.rows].map(row => row.id)).size, 14);
        });
        await t.test('AND, IN, numeric range and null filters', async () => {
            assert.equal(await counts([{ field: ['trace_id'], op: 'notExists' }]), 2000);
            assert.equal(await counts([{ field: ['trace_id'], op: 'exists' }]), 8000);
            assert.equal(
                await counts([
                    { field: ['id'], op: 'gte', value: 5000 },
                    { field: ['service'], op: 'in', value: ['api', 'orders'] },
                ]),
                2500,
            );
            assert.equal(await counts([{ field: ['message'], op: 'notContains', value: 'TIMEOUT' }]), 9000);
            assert.equal(await counts([{ field: ['service'], op: 'neq', value: 'api' }], '中文'), 500);
        });
        await t.test('JSON/VARIANT segmented paths, projections, filter and Top N', async () => {
            const flat = ['attributes', 'http.route'],
                nested = ['attributes', 'http', 'route'];
            const projected = (await query({ columns: [flat, nested] })).rows[0];
            assert.equal(projected[JSON.stringify(flat)], '/orders');
            assert.equal(projected[JSON.stringify(nested)], '/users');
            assert.equal(await counts([{ field: ['attributes', 'status.code'], op: 'gte', value: 400 }]), 5000);
            assert.equal(await counts([{ field: ['attributes', 'user', 'id'], op: 'eq', value: 12 }]), 500);
            assert.equal(await counts([{ field: ['attributes', 'optional'], op: 'notExists' }]), 5000);
            if (config.attributes?.includes('metadata')) {
                assert.equal(await counts([{ field: ['metadata', 'http.route'], op: 'eq', value: '/orders' }]), 10000);
                assert.equal(await counts([{ field: ['metadata', 'user', 'id'], op: 'eq', value: 12 }]), 500);
            }
            const top = await executeAppQuery(connection, compile({ ...base, kind: 'top', field: ['attributes', 'user', 'id'] }));
            assert('values' in top);
            assert.equal(top.values.length, 10);
            assert.equal(top.values[0].value, '0');
            assert(top.values.every(item => item.count === 500));
        });
        if (driver === 'duckdb')
            await t.test('s/ms/us/ns precision, UTC conversion, and payload truncation with a resumable cursor', async () => {
                const source = { ...config.source, table: 'precision_cases' };
                await connection.command(`CREATE TABLE precision_cases AS SELECT
                id,
                'test' AS message,
                1797292800 + id AS seconds_col,
                1797292800000 + id AS millis,
                1797292800000000 + id AS micros,
                1797292800000000000 + id AS nanos,
                TIMESTAMPTZ '2026-12-15 08:00:00+08' + INTERVAL '1 microsecond' * id AS zoned,
                repeat('x',2200000) AS payload
                FROM range(0,2) t(id)`);
                const info = await connection.describeTable(source.database, source.table);
                async function read(timeField: string, timeUnit: AppViewConfig['timeUnit'], opts: Partial<AppQuery> = {}) {
                    const view = { source, timeField, timeUnit, message: 'message', uniqueId: 'id' };
                    const st = compileAppQuery(driver, view, info, { ...base, columns: [['id']], ...opts });
                    const result = await executeAppQuery(connection, st);
                    assert('rows' in result);
                    return result;
                }
                for (const [field, unit, nanos] of [
                    ['seconds_col', 's', 1000000000],
                    ['millis', 'ms', 1000000],
                    ['micros', 'us', 1000],
                    ['nanos', 'ns', 1],
                    ['zoned', 'native', 1000],
                ] as const) {
                    const result = await read(field, unit);
                    assert.equal(result.rows[0].__dory_time, String(BigInt(start) * BigInt(1000000) + BigInt(nanos)));
                    assert.equal(result.rows[1].__dory_time, String(BigInt(start) * BigInt(1000000)));
                    const first = await read(field, unit, { limit: 1 });
                    const second = await read(field, unit, { limit: 1, cursor: first.nextCursor });
                    assert.equal(second.rows[0].id, result.rows[1].id);
                }
                const one = await read('nanos', 'ns', { columns: undefined });
                assert(one.hasMore);
                assert.equal(one.rows.length, 1);
                const two = await read('nanos', 'ns', { columns: undefined, cursor: one.nextCursor });
                assert.equal(two.rows.length, 1);
                assert.notEqual(two.rows[0].id, one.rows[0].id);
                assert.equal(two.hasMore, false);
            });
        if (driver === 'duckdb')
            await t.test('interrupt scoped handles without cancelling the pooled console', async () => {
                const controller = new AbortController();
                const slow = connection.queryWithContext('SELECT sum(sin(i)) FROM range(10000000000) t(i)', { signal: controller.signal });
                const consoleResult = connection.query('SELECT 42 AS test');
                setTimeout(() => controller.abort(), 20);
                await assert.rejects(slow, /interrupt|aborted/i);
                assert.equal((await consoleResult).rows[0].test, 42);
                await assert.rejects(executeAppQuery(connection, compile(base), controller.signal), /aborted/i);
            });
    });
}

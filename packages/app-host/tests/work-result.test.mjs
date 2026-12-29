import assert from 'node:assert/strict';
import test from 'node:test';
import { tableResult } from '@getdory/app-protocol/driver';
import { normalizeLanceResult, normalizePluginResult, pluginCall, runPluginCall } from '../src/work-agent.ts';
import { createWorkDriver } from './fixtures/work-driver.ts';

const table = 'orders';
const stores = { method: 'stores', args: JSON.stringify({ table, month: '2025-01' }) };
const monthly = { method: 'monthly', args: JSON.stringify({ table, status: 'valid' }) };
const read =
    f =>
    ({ method, args }) =>
        f.read(method, args);
const annual = result => result.rows.reduce((sum, row) => sum + row.amount, 0);

test('two unregistered drivers expose the same complete aggregates and metadata without SQL', async () => {
    for (const id of ['sales-a', 'sales-b']) {
        const source = createWorkDriver(id);
        const describe = await source.read('describeTable', JSON.stringify({ table }));
        assert.ok(Array.isArray(describe.data));
        const metadata = await source.read('describeTable', JSON.stringify({ table, metadata: true }));
        assert.deepEqual(metadata.data, { version: 1, columns: describe.data, origin: 'declared', coverage: 'complete' });
        assert.equal(await normalizePluginResult({ method: 'describeTable' }, metadata), null);
        const first = await normalizePluginResult(monthly, await read(source)(monthly));
        assert.equal(first.scope, 'complete');
        assert.equal(first.rows.length, 12);
        assert.equal(first.replayable, true);
        assert.equal(annual(first), 144000);
        source.changeJanuary();
        const updated = await normalizePluginResult(monthly, await read(source)(monthly));
        assert.equal(annual(updated), 144020);
        assert.equal(annual(first), 144000);
        assert.notEqual(updated.version, first.version);
        source.addDiscount();
        assert.equal((await source.read('describeTable', JSON.stringify({ table, metadata: true }))).data.columns.at(-1).name, 'discount_amount');
    }
});

test('the metadata opt-in respects granted features, and old strict drivers receive only legacy parameters', async () => {
    const { connection, manifest } = createWorkDriver();
    const call = pluginCall('describeTable', JSON.stringify({ table, metadata: true }));
    const request = { operation: 'read', connectionId: connection.id, call };
    const legacy = async request => {
        assert.deepEqual(request, { method: 'describeTable', params: { table } });
        return [{ name: 'id', type: 'TEXT' }];
    };
    const fallback = await runPluginCall(request, connection, manifest, { ...manifest.driver, methods: [] }, false, legacy);
    assert.ok(Array.isArray(fallback.data));
    await assert.rejects(runPluginCall(request, connection, manifest, { ...manifest.driver, capabilities: [] }, false, legacy), /FORBIDDEN/);
    await assert.rejects(runPluginCall(request, connection, manifest, manifest.driver, false, async () => ({ coverage: 'complete', rows: [] })));
    const basic = createWorkDriver('basic', false);
    assert.ok(Array.isArray((await basic.read('describeTable', JSON.stringify({ table, metadata: true }))).data));
    await assert.rejects(read(basic)(monthly), /FORBIDDEN/);
});

test('an empty legacy read without schema access keeps its original response and never requests metadata', async () => {
    const { connection, manifest } = createWorkDriver('basic', false);
    const connectionId = connection.id;
    const features = { ...manifest.driver, capabilities: ['data.query', 'data.scan'] };
    const unexpected = () => assert.fail('connection does not grant schema.read');
    for (const method of ['scan', 'query']) {
        const input = { method, args: JSON.stringify({ table }) };
        const request = { operation: 'read', connectionId, call: pluginCall(method, input.args) };
        const data = { rows: [], hasMore: false, ...(method === 'scan' && { nextOffset: 0 }) };
        const empty = await runPluginCall(request, connection, manifest, features, false, async () => data);
        assert.deepEqual(empty, { data, canDescribe: false });
        assert.equal(await normalizePluginResult(input, { connectionId, ...empty }, unexpected), null);
        if (method === 'scan') {
            const projected = await normalizePluginResult({ method, args: JSON.stringify({ table, columns: ['amount'] }) }, { connectionId, ...empty }, unexpected);
            assert.deepEqual(projected.columns, [{ name: 'amount', type: 'unknown' }]);
        }
        const allowed = await runPluginCall(request, connection, manifest, manifest.driver, false, async () => data);
        assert.deepEqual(allowed, { data });
        await assert.rejects(
            normalizePluginResult(input, { connectionId, ...allowed }, async () => {
                throw Error('FORBIDDEN');
            }),
            /FORBIDDEN/,
        );
    }
});

test('standard queries preserve record IDs and fields, and offsets or hasMore prevent false completeness', async () => {
    const source = createWorkDriver('basic', false);
    const scan = { method: 'scan', args: JSON.stringify({ table, columns: ['id'], limit: 50 }) };
    const result = await normalizePluginResult(scan, await read(source)(scan), () => assert.fail('unsafe pagination'));
    assert.equal(result.scope, 'partial');
    assert.equal(result.rows.length, 50);
    assert.deepEqual(result.columns, [{ name: 'id', type: 'string' }]);
    const last = { method: 'scan', args: JSON.stringify({ table, offset: 2860 }) };
    assert.equal((await normalizePluginResult(last, await read(source)(last))).scope, 'partial');
    const query = { method: 'query', args: JSON.stringify({ table, id: 'missing' }) };
    const data = await read(source)(query);
    const empty = await normalizePluginResult(query, data, read(source));
    assert.equal(empty.scope, 'complete');
    assert.equal(empty.rows.length, 0);
    assert.equal(empty.columns.length, 5);
    data.data.rows = [{ id: '98765432109876543210', values: { amount: '1.234567890123456789', extra: [null, 15] } }];
    const one = await normalizePluginResult(query, data);
    assert.equal(one.scope, 'complete');
    assert.deepEqual(one.rows[0], { id: '98765432109876543210', amount: '1.234567890123456789', extra: [null, 15] });
});

test('opaque JSON, malformed tables and truncated envelopes never gain tabular provenance', async () => {
    const source = createWorkDriver();
    const output = await read(source)(monthly);
    for (const data of [{ rows: [{ a: 1 }] }, { ...output.data, connectionId: 'app_other' }, { ...output.data, kind: undefined }, { ...output.data, scope: undefined }]) {
        assert.equal(await normalizePluginResult(monthly, { ...output, data }), null);
    }
    assert.equal(await normalizePluginResult(monthly, { ...output, truncated: true }), null);
    const { manifest, connection } = source;
    const oversized = await runPluginCall(
        { operation: 'read', connectionId: connection.id, call: pluginCall(stores.method, stores.args) },
        connection,
        manifest,
        manifest.driver,
        false,
        async () => ({ kind: 'dory.table.v1', page: { nextCursor: 'private' }, rows: ['x'.repeat(48000)] }),
    );
    assert.deepEqual(oversized, { truncated: true });
});

test('only coherent pages across fresh sessions can complete a 50 + 50 + 20 row result', async () => {
    const source = createWorkDriver();
    const first = await read(source)(stores);
    assert.equal((await normalizePluginResult(stores, first)).scope, 'partial');
    const sizes = [first.data.rows.length];
    let last;
    const result = await normalizePluginResult(stores, first, async request => {
        last = request;
        const { doryPage, ...args } = JSON.parse(request.args);
        assert.deepEqual(args, JSON.parse(stores.args));
        assert.equal(doryPage.version, 1);
        const part = await read(source)(request);
        sizes.push(part.data.rows.length);
        return part;
    });
    assert.deepEqual(sizes, [50, 50, 20]);
    assert.equal(result.scope, 'complete');
    assert.equal(result.rows.length, 120);
    assert.equal(annual(result), 12000);
    assert.equal(JSON.stringify(result).includes('nextCursor'), false);
    assert.equal((await normalizePluginResult(last, await read(source)(last), read(source))).scope, 'partial');
});

test('duplicate keys, gaps, stale snapshots, broken cursors, limits and partial responses never complete', async () => {
    const source = createWorkDriver();
    const first = await read(source)(stores);
    for (const edit of [
        out => (out.data.rows[0].store = 'shop-1'),
        out => out.data.version++,
        out => out.data.page.offset++,
        out => out.data.page.total++,
        out => (out.data.columns[0].type = 'BOOLEAN'),
        out => (out.data.page.nextCursor = first.data.page.nextCursor),
        out => delete out.data.page.nextCursor,
        out => (out.data.replayable = false),
        out => (out.truncated = true),
    ]) {
        const result = await normalizePluginResult(stores, first, async request => {
            const out = await read(source)(request);
            edit(out);
            return out;
        });
        assert.equal(result.scope, 'partial');
        assert.equal(result.limited, true);
        assert.equal(result.replayable, undefined);
    }
    first.data.page.total = 5001;
    assert.equal((await normalizePluginResult(stores, first, () => assert.fail('too many rows'))).reason, 'limit');
    first.data.rows[0].store = 'x'.repeat(2097152);
    assert.equal((await normalizePluginResult(stores, first)).reason, 'limit');
});

test('authorization, connection revision, cancellation and expired cursors invalidate the entire chain', async () => {
    const source = createWorkDriver();
    const first = await read(source)(stores);
    for (const change of [{ connectionId: 'app_other' }, { revision: 'changed' }]) {
        await assert.rejects(
            normalizePluginResult(stores, first, async () => ({ ...first, ...change })),
            /FORBIDDEN/,
        );
    }
    const controller = new AbortController();
    await assert.rejects(
        normalizePluginResult(
            stores,
            first,
            async () => {
                controller.abort();
                return first;
            },
            controller.signal,
        ),
        /abort/i,
    );
    source.changeJanuary();
    await assert.rejects(normalizePluginResult(stores, first, read(source)), /CURSOR_EXPIRED/);
});

test('continuation stays within both page and elapsed-time budgets', async t => {
    const part = offset => ({
        connectionId: 'app_example',
        data: tableResult({
            scope: 'partial',
            version: 1,
            columns: [{ name: 'id', type: 'INTEGER' }],
            rows: [{ id: offset }],
            page: { offset, total: 500, rowKey: 'id', nextCursor: String(offset + 1) },
        }),
    });
    let elapsed = 0;
    t.mock.method(performance, 'now', () => elapsed);
    const limit = await normalizePluginResult(stores, part(0), async request => part(Number(JSON.parse(request.args).doryPage.cursor)));
    assert.equal(limit.reason, 'limit');
    assert.equal(limit.rows.length, 128);
    const late = await normalizePluginResult(stores, part(0), async () => {
        elapsed = 10001;
        return part(1);
    });
    assert.equal(late.reason, 'limit');
    assert.equal(late.rows.length, 1);
});

test('driver defaults and short search results never substitute for an explicit top K', async () => {
    const source = createWorkDriver();
    for (const [k, requested, expected] of [
        [3, 3, 'topK'],
        [3, undefined, 'partial'],
        [3, 4, 'partial'],
        [21, 21, 'partial'],
    ]) {
        const input = { method: 'search', args: JSON.stringify({ table, topK: k }), topK: requested };
        const result = await normalizePluginResult(input, await read(source)(input));
        assert.equal(result.scope, expected);
        assert.equal(result.approximate, false);
    }
    const data = tableResult({ columns: [{ name: 'id', type: 'INT' }], rows: [{ id: 1 }], scope: 'partial' });
    assert.equal((await normalizePluginResult({ method: 'find' }, { connectionId: source.connection.id, data })).scope, 'partial');
});

test('Lance scalar rows retain independent ranked fields without leaking other search metadata', () => {
    const input = { connectionId: 'app_test', operation: 'search', topK: 1, version: 2 };
    const reply = { connectionId: input.connectionId, version: 2, path: 'index', plan: 'private', rows: [{ rowId: '12', row: { rank: 'gold' }, distance: 0.1 }] };
    const result = normalizeLanceResult(input, reply);
    assert.equal(result.scope, 'topK');
    assert.equal(result.mode, 'vector');
    for (const mode of ['fts', 'hybrid']) {
        assert.equal(normalizeLanceResult({ ...input, mode }, { ...reply, mode }).mode, mode);
        assert.equal(normalizeLanceResult(input, { ...reply, mode }), null);
    }
    assert.equal(result.approximate, true);
    assert.equal(result.replayable, undefined);
    assert.deepEqual(result.rows[0], { _rank: 1, rank: 'gold', rowId: '12', distance: 0.1 });
    assert.doesNotMatch(JSON.stringify(result), /private/);
    assert.equal(normalizeLanceResult(input, { ...reply, path: 'scan' }).approximate, false);
    for (const patch of [{ topK: undefined }, { topK: 20 }, { offset: 1 }]) assert.equal(normalizeLanceResult({ ...input, ...patch }, reply).scope, 'partial');
    for (const patch of [{ partial: true }, { timedOut: true }, { truncated: true }]) assert.equal(normalizeLanceResult(input, { ...reply, ...patch }).scope, 'partial');
    for (const patch of [{ version: 3 }, { operation: 'describe' }, { connectionId: 'app_other' }]) assert.equal(normalizeLanceResult({ ...input, ...patch }, reply), null);
});

test('a business id and rowId cannot replace or rename the internal id on a later record', async () => {
    const rows = [
        { id: 'first', values: { id: 'business' } },
        { id: 'second', values: { rowId: 'own' } },
    ];
    const result = await normalizePluginResult({ method: 'query', args: '{"table":"items"}' }, { connectionId: 'app_test', data: { rows, hasMore: false } });
    assert.deepEqual(result.rows, [
        { _rowId: 'first', id: 'business' },
        { _rowId: 'second', rowId: 'own' },
    ]);
});

test('a bounded scan stays partial even when no more preview pages exist', async () => {
    const result = await normalizePluginResult(
        { method: 'scan', args: JSON.stringify({ table }) },
        { data: { rows: [{ key: 'abc' }], nextOffset: 1, hasMore: false, partial: true } },
    );
    assert.equal(result.scope, 'partial');
    assert.equal(result.limited, true);
});

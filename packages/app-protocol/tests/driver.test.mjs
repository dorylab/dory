import assert from 'node:assert/strict';
import test from 'node:test';

import { defineDriver, driverFeatures } from '@getdory/app-protocol/driver';

const config = { directory: '/data' };
const table = 'orders';
const capabilities = ['catalog.list', 'schema.read', 'data.scan', 'data.query', 'data.insert', 'data.update', 'data.delete'];
const row = { id: '42', values: { sku: 'coffee' }, version: 1 };
const page = { rows: [row], hasMore: false };

function fixture(operations = {}, declared = capabilities) {
    return defineDriver({
        features: { capabilities: declared, methods: [] },
        open: () => ({
            listTables: () => [table],
            describeTable: () => [{ name: 'sku', type: 'string' }],
            scan: ({ offset }) => ({ rows: [row.values], nextOffset: offset + 1, hasMore: false }),
            query: () => page,
            insert: () => ({ affected: 1 }),
            update: () => ({ affected: 1 }),
            delete: () => ({ affected: 0 }),
            close() {},
            ...operations,
        }),
    });
}

test('project, validate and isolate the declared features of each connection', async () => {
    const manifest = { capabilities: ['catalog.list'], methods: [], fields: [{ key: 'directory' }] };
    assert.deepEqual(driverFeatures(manifest), { capabilities: ['catalog.list'], methods: [] });
    for (const invalid of [['data.insert'], ['sql.write'], ['data.snapshots'], ['data.query', 'data.insert', 'data.snapshots']])
        assert.throws(() => fixture({}, invalid), /DRIVER_INCOMPATIBLE/);
    for (const method of ['insert', 'workWrite_custom', 'workVerify_custom']) assert.throws(() => driverFeatures({ capabilities: [], methods: [method] }), /DRIVER_INCOMPATIBLE/);

    const app = fixture({ capabilities: () => ({ capabilities: ['data.query', 'sql.execute'], methods: ['execute'] }) });
    app.hello().capabilities.pop();
    assert.deepEqual(app.hello(), { protocolVersion: 1, capabilities, methods: [] });
    const connection = await app.open(config);
    connection.capabilities().capabilities.push('data.delete');
    assert.deepEqual(connection.capabilities(), { capabilities: ['data.query'], methods: [] });
    assert.deepEqual(await connection.query({ table }), page);
    await assert.rejects(connection.delete({ table, id: '42', version: 1 }), /FORBIDDEN/);
    await assert.rejects(connection.invoke({ method: 'execute', args: {} }), /FORBIDDEN/);
    await connection.close();
});

test('probe opens and releases the native connection or runs the supplied native test', async () => {
    let releases = 0;
    const close = () => releases++;
    const controller = new AbortController();
    await fixture({ close }).test(config);
    assert.equal(releases, 1);
    await assert.rejects(fixture({ query: undefined, close }).open(config), /DRIVER_INCOMPATIBLE/);
    assert.equal(releases, 2);
    const app = defineDriver({
        features: { capabilities: [], methods: [] },
        open() {
            controller.abort();
            return { close };
        },
        test: (received, signal, network) => {
            assert.equal(received, config);
            assert.equal(signal, controller.signal);
            assert.deepEqual(network, { target: 'fixture' });
        },
    });
    await app.test(config, controller.signal, { target: 'fixture' });
    await assert.rejects(app.open(config, controller.signal), { name: 'AbortError' });
    await assert.rejects(app.open(config, controller.signal), { name: 'AbortError' });
    assert.equal(releases, 3);
});

test('session close cancels pending reads, rejects late results and cleans up exactly once', async () => {
    let releases = 0;
    let request;
    const connection = await fixture({
        listTables: (_, signal) => {
            request = signal;
            return [table];
        },
        close: () => releases++,
    }).open(config);
    const controller = new AbortController();
    const cancelled = connection.listTables({}, controller.signal);
    controller.abort();
    assert.equal(request.aborted, true);
    await assert.rejects(cancelled, { name: 'AbortError' });
    const reading = connection.listTables({});
    const closing = connection.close();
    assert.equal(request.aborted, true);
    await assert.rejects(reading, { name: 'AbortError' });
    await Promise.all([closing, connection.close()]);
    assert.equal(releases, 1);
    await assert.rejects(connection.listTables({}), /SESSION_CLOSED/);
});

test('validate requests before dispatch and apply paging defaults', async () => {
    let calls = 0;
    const connection = await fixture({
        query: input => {
            assert.equal(input.limit, 20);
            calls++;
            return page;
        },
    }).open(config);
    const target = { table, id: '42' };
    for (const invalid of [
        { ...target, filter: {} },
        { table, version: 1 },
        { table, limit: 51 },
        { table, extra: 1 },
    ])
        await assert.rejects(connection.query(invalid), /INVALID_REQUEST/);
    assert.equal(calls, 0);
    assert.deepEqual(await connection.query(target), page);
    assert.equal(calls, 1);
    assert.equal((await connection.scan({ table, offset: 3 })).nextOffset, 4);
    await assert.rejects(connection.scan({ table, database: 'other' }), /FORBIDDEN/);
    await assert.rejects(connection.insert({ table, values: row.values }), /INVALID_REQUEST/);
    await assert.rejects(connection.update({ ...target, values: row.values }), /INVALID_REQUEST/);
    await assert.rejects(connection.delete(target), /INVALID_REQUEST/);
    assert.deepEqual(await connection.insert({ ...target, values: row.values }), { affected: 1 });
    assert.deepEqual(await connection.update({ ...target, values: row.values, version: 1 }), { affected: 1 });
    assert.deepEqual(await connection.delete({ ...target, version: 1 }), { affected: 0 });
    await connection.close();
});

test('invalid native pages, missing record versions and unbounded writes never reach callers', async () => {
    const connection = await fixture({
        listTables: () => [null],
        scan: () => ({ rows: [], hasMore: true, nextOffset: 0 }),
        query: () => ({ rows: [{ id: '42', values: row.values }], hasMore: false }),
        insert: () => ({ affected: 2 }),
    }).open(config);
    await assert.rejects(connection.listTables({}), /DRIVER_ERROR/);
    await assert.rejects(connection.scan({ table }), /DRIVER_ERROR/);
    await assert.rejects(connection.query({ table }), /DRIVER_ERROR/);
    await assert.rejects(connection.insert({ table, values: row.values, id: '42' }), /DRIVER_ERROR/);
    await connection.close();
});

test('snapshot reads must stay pinned and snapshot inserts require a table version', async () => {
    const connection = await fixture({ query: () => ({ ...page, version: 2, total: 1 }) }, [...capabilities, 'data.snapshots']).open(config);
    await assert.rejects(connection.query({ table, version: 1 }), /DRIVER_ERROR/);
    assert.equal((await connection.query({ table, version: 2 })).version, 2);
    await assert.rejects(connection.insert({ table, values: row.values, id: '42' }), /INVALID_REQUEST/);
    assert.deepEqual(await connection.insert({ table, version: 2, values: row.values }), { affected: 1 });
    await connection.close();
});

test('SQL read-only enforcement and custom dispatch use granted session capabilities', async () => {
    const app = defineDriver({
        features: { capabilities: ['sql.execute'], methods: ['details'] },
        open: () => ({
            executeSql: input => {
                assert.equal(input.readOnly, true);
                return { columns: [], rows: [], truncated: false };
            },
            invoke: ({ args }, _signal, context) => ({ args, context }),
            close() {},
        }),
    });
    const connection = await app.open(config);
    await assert.rejects(connection.executeSql({ sql: 'SELECT 1', readOnly: false }), /FORBIDDEN/);
    await connection.executeSql({ sql: 'SELECT 1', readOnly: true });
    await assert.rejects(connection.invoke({ method: 'other', args: {} }), /FORBIDDEN/);
    const args = { table };
    const context = { locale: 'zh' };
    assert.deepEqual(await connection.invoke({ method: 'details', args }, undefined, context), { args, context });
    await connection.close();
});

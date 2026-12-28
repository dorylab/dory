import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authorizeCall, type DriverCall } from '@getdory/app-protocol';
import { createSnapshotSqlSource, createSqlSource, sqlSourceResult } from '../../lib/apps/sql-source';
import { normalizeSqlConsoleResultSnapshot } from '../../lib/client/sql-console-result-snapshot';
import { buildExplorerObjectPath } from '../../lib/explorer/build-path';

const input = { sessionId: 'plugin:run', tabId: 'tab', connectionId: 'app_demo', database: 'demo', sqlText: 'SELECT 1', startedAt: Date.now() };
const result = {
    columns: [
        { name: 'a', type: 'Int64' },
        { name: 'a', type: 'String' },
    ],
    rows: [[null, 'NULL']],
    truncated: true,
};
const { signal } = new AbortController();

test('Explorer uses the authorized app route including escaped names and keeps normal connections on path segments', () => {
    const params = { organization: 'org', connectionId: 'app_demo' };
    const table = { database: 'a+b', objectKind: 'table' as const, name: 'sales & orders' };
    const url = new URL(buildExplorerObjectPath(params, table), 'http://localhost');
    assert.equal(url.pathname, '/org/app_demo/explorer');
    assert.deepEqual(Object.fromEntries(url.searchParams), { database: table.database, table: table.name });
    assert.match(buildExplorerObjectPath({ ...params, previewPath: '/org/apps/dev/test/tree' }, table), /^\/org\/apps\/dev\/test\/tree\?/);
    assert.equal(buildExplorerObjectPath({ ...params, connectionId: 'normal' }, table), '/org/normal/explorer/database/a%2Bb/table/sales%20%26%20orders');
});

test('driver metadata and short scan pages retain database, page offset and cancellation signal', async () => {
    const calls: DriverCall[] = [];
    const source = createSqlSource('app_demo', 'session', async (call, passed) => {
        assert.equal(passed, signal);
        calls.push(call);
        if (call.method === 'listDatabases') return [{ database: 'demo' }];
        assert.ok('database' in call.params && call.params.database === 'demo');
        if (call.method === 'listTables') return ['orders'];
        if (call.method === 'describeTable') return [{ name: 'id', type: 'UInt64', nullable: false }];
        assert.equal(call.method, 'scan');
        return { rows: [{ id: call.params.offset }], hasMore: call.params.offset === 100, nextOffset: Number(call.params.offset) + 1 };
    });
    assert.deepEqual(await source.databases(signal), [{ label: 'demo', value: 'demo' }]);
    assert.equal((await source.tables('demo', signal))[0].name, 'orders');
    assert.deepEqual(await source.columns('demo', 'orders', signal), [{ columnName: 'id', columnType: 'UInt64', nullable: false }]);
    assert.deepEqual(await source.preview('demo', 'orders', 100, 201, signal), { rows: [{ id: 100 }, { id: 101 }], more: false });
    assert.deepEqual(calls[3], { method: 'scan', params: { database: 'demo', table: 'orders', offset: 100, limit: 200 } });
    const broken = createSqlSource('app_demo', 'session', async () => ({ rows: [], hasMore: true }));
    await assert.rejects(broken.preview('demo', 'orders', 0, 1, signal), /INVALID_RESPONSE/);
});

test('native console sends only the scoped SQL request, honors driver ceiling and validates result shape', async () => {
    const source = createSqlSource('app_demo', 'session', async (call, passed) => {
        assert.equal(passed, signal);
        assert.deepEqual(call, { method: 'executeSql', params: { sql: 'SELECT 1', database: 'demo', limit: 1000 } });
        assert.throws(() => authorizeCall({ capabilities: ['sql.execute'], methods: [] }, call, false), /FORBIDDEN/);
        assert.throws(() => authorizeCall({ capabilities: ['data.scan'], methods: [] }, call, true), /FORBIDDEN/);
        return result;
    });
    const data = await source.execute(input.sqlText, input.database, 5000, signal);
    const snapshot = normalizeSqlConsoleResultSnapshot(sqlSourceResult(input, data));
    assert.equal(snapshot?.session.status, 'success');
    assert.equal(snapshot?.resultSets[0].limited, true);
    assert.deepEqual(snapshot?.resultSets[0].previewRows, [{ a: null, 'a (2)': 'NULL' }]);
    const regular = normalizeSqlConsoleResultSnapshot(sqlSourceResult({ ...input, sessionId: 'server' }, data));
    assert.ok(!regular?.resultSets.some(item => item.status === 'success'));
    const bad = createSqlSource('app_demo', 'session', async () => ({ ...result, rows: [[1]] }));
    await assert.rejects(bad.execute('SELECT 1', 'demo', 1, signal));
});

test('native SQL results retain driver failures and cancellations without a server result ID', () => {
    const failed = normalizeSqlConsoleResultSnapshot(sqlSourceResult(input, undefined, 'rejected'));
    assert.equal(failed?.resultSets[0].errorMessage, 'rejected');
    assert.equal(failed?.session.status, 'error');
    assert.equal(normalizeSqlConsoleResultSnapshot(sqlSourceResult(input, undefined, 'cancelled', true))?.session.status, 'canceled');
});

test('native snapshot SQL pins versions per tab and returns typed inline rows with the host limit', async () => {
    const calls: DriverCall[] = [];
    const pinned = (tabId: string) => [
        { table: 'records', version: tabId === 'tab' ? 2 : 5 },
        { table: 'tags', version: 3 },
    ];
    const source = createSnapshotSqlSource(
        'app_demo',
        'session',
        async (call, passed) => {
            assert.equal(passed, signal);
            assert.equal(call.method, 'invoke');
            assert.equal(call.params.method, 'querySnapshotSql');
            calls.push(call);
            return {
                sources: call.params.args.tables,
                columns: ['id', 'id'],
                columnTypes: ['BIGINT', 'VARCHAR'],
                rows: [['9007199254740993', null]],
                more: true,
            };
        },
        pinned,
    );
    const sql = 'SELECT a.id, b.id FROM records a JOIN tags b USING (id)';
    const result = await source.execute(sql, '', 1, signal, 'tab');
    const snapshot = normalizeSqlConsoleResultSnapshot(sqlSourceResult({ ...input, database: '', sqlText: sql }, result));
    assert.deepEqual(result.columns, [
        { name: 'id', type: 'BIGINT' },
        { name: 'id', type: 'VARCHAR' },
    ]);
    assert.equal(snapshot?.resultSets[0].limited, true);
    assert.deepEqual(snapshot?.resultSets[0].previewRows, [{ id: '9007199254740993', 'id (2)': null }]);
    await source.execute(sql, null, 5000, signal, 'other');
    assert.deepEqual(calls, [
        { method: 'invoke', params: { method: 'querySnapshotSql', args: { sql, tables: pinned('tab'), limit: 1 } } },
        { method: 'invoke', params: { method: 'querySnapshotSql', args: { sql, tables: pinned('other'), limit: 1000 } } },
    ]);
});

test('snapshot SQL rejects missing pins and live database operations without dispatching', async () => {
    const source = createSnapshotSqlSource(
        'app_demo',
        'session',
        async () => assert.fail('unexpected driver call'),
        tabId => (tabId === 'tab' ? [{ table: 'records', version: 2 }] : []),
    );
    await assert.rejects(source.execute(input.sqlText, '', null, signal), /INVALID_REQUEST/);
    await assert.rejects(source.execute(input.sqlText, '', null, signal, 'missing'), /INVALID_REQUEST/);
    await assert.rejects(source.execute(input.sqlText, 'live', null, signal, 'tab'), /INVALID_REQUEST/);
    await assert.rejects(source.preview('', 'records', 0, 10, signal), /FORBIDDEN/);
    await assert.rejects(source.execute(input.sqlText, '', null, AbortSignal.abort(), 'tab'), { name: 'AbortError' });
});

test('snapshot SQL handles older host responses, validates versions and rows, and retains host failures', async () => {
    const sources = [{ table: 'records', version: 2 }];
    const legacy = { sources, columns: [''], rows: [[1]], more: false };
    const run = (reply: unknown) =>
        createSnapshotSqlSource(
            'app_demo',
            'session',
            async () => reply,
            () => sources,
        ).execute(input.sqlText, '', 1, signal, 'tab');
    assert.deepEqual(await run(legacy), { columns: [{ name: 'column_1', type: 'UNKNOWN' }], rows: [[1]], truncated: false });
    for (const invalid of [{ sources: [{ table: 'records', version: 3 }] }, { rows: [[1, 2]] }, { rows: [[1], [2]] }, { columnTypes: [] }]) {
        await assert.rejects(run({ ...legacy, ...invalid }), /INVALID_RESPONSE/);
    }
    await assert.rejects(run(Promise.reject(Error('DRIVER_TIMEOUT'))), /DRIVER_TIMEOUT/);
    await assert.rejects(run(Promise.reject(Error('INVALID_REQUEST'))), /SQL_ERROR/);
});

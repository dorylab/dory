import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { REMOTE_SQL_TIMEOUT_MS, authorizeCall, grantedDriverFeatures, isRemoteConsolePage } from '@getdory/app-protocol';
import { DriverHost } from '../src/runtime/host.ts';
import { DriverRuntime, remoteSqlRequest } from '../src/runtime/index.ts';

const features = { capabilities: ['catalog.databases', 'catalog.list', 'schema.read', 'data.scan', 'sql.execute', 'sql.write'], methods: [] };
const reader = grantedDriverFeatures(features, true, false);
const request = (sql, props = {}) => ({ method: 'executeSql', params: { sql, ...props } });

test('a console read grant accepts a complete analytic statement and rejects unsupported syntax', () => {
    const parse = sql => remoteSqlRequest(reader, authorizeCall(reader, request(sql), true).params);
    for (const sql of [
        'SELECT 1;',
        'select count(*) as total FROM "Q1"."order lines"',
        "SELECT id FROM contracts WHERE state = 'active' ORDER BY id LIMIT 10 OFFSET 2",
        'SHOW DATABASES',
        'DESCRIBE "t.with.dot"',
    ]) {
        assert.equal(parse(sql).readOnly, true);
    }
    for (const sql of ['DELETE FROM contracts', 'SELECT 1; SELECT 2', "SELECT nextval('seq')", 'SELECT * FROM numbers(2)', 'WITH t AS (SELECT 1) SELECT * FROM t']) {
        assert.throws(() => parse(sql), /SQL_READ_ONLY/);
    }
    assert.throws(() => authorizeCall(features, request('SELECT 1')), /FORBIDDEN/);
    assert.throws(() => authorizeCall(reader, request('SELECT 1', { readOnly: false }), true));
    assert.throws(() => authorizeCall(grantedDriverFeatures(features, false, true), request('SELECT 1'), true), /FORBIDDEN/);
    assert.throws(() => authorizeCall({ capabilities: ['catalog.list'], methods: [] }, { method: 'listTables', params: { database: 'new' } }), /FORBIDDEN/);
});

test('remote driver process receives authorized SQL, scoped catalog calls and cancellation', async t => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'remote-driver-'));
    const manifest = JSON.parse(await readFile(new URL('../../../tests/fixtures/apps/memory/dory.composed.manifest.json', import.meta.url)));
    manifest.driver = { ...manifest.driver, ...features, fields: [{ key: 'remote', kind: 'remote', required: true }] };
    manifest.workspace.views.push({ id: 'sql', builtin: 'dory.sql-console' });
    await mkdir(join(root, 'driver'));
    await writeFile(
        join(root, manifest.driver.entry),
        `
        const features = ${JSON.stringify(features)};
        exports.hello = () => ({ protocolVersion: 1, ...features });
        exports.test = () => {};
        exports.open = ({remote}) => ({
            capabilities: () => features,
            listDatabases: () => [{database: remote.database}],
            listTables: ({database}) => [database + '.orders'],
            describeTable: () => [{name: 'id', type: 'INTEGER'}],
            scan: ({database}) => ({rows: [{database}], hasMore: false, nextOffset: 1}),
            async executeSql({sql, readOnly}, signal) {
                if (sql.endsWith('slow')) await new Promise(resolve => signal.addEventListener('abort', resolve, {once:true}));
                signal.throwIfAborted();
                return {columns: [{name:'readOnly',type:'BOOLEAN'}], rows:[[readOnly]], truncated:false};
            },
            close() {}
        });
    `,
    );
    const bootstrap = new URL('../../../apps/web/dist-scripts/app-host/driver.mjs', import.meta.url);
    const runtime = new DriverRuntime(
        () => {},
        (_root, entry) => {
            const child = fork(bootstrap, [entry], { cwd: root, execArgv: [], env: {}, silent: true, serialization: 'advanced' });
            return {
                pid: child.pid,
                once: (event, cb) => child.once(event === 'exit' ? 'close' : event, cb),
                on: (event, cb) => child.on(event, cb),
                postMessage: message => child.send(message),
                kill: () => child.kill('SIGKILL'),
            };
        },
    );
    t.after(async () => {
        await runtime.stop();
        await rm(root, { recursive: true, force: true });
    });
    const remote = { endpoint: 'https://test.invalid', username: 'user', password: 'dummy', database: 'finance' };
    for (const [id, write] of [
        ['reader', false],
        ['writer', true],
    ]) {
        const session = { manifest, ...(await runtime.open(root, manifest, remote, id, 'org', true, write)) };
        assert.equal(isRemoteConsolePage(session, 'notes'), false);
        assert.equal(isRemoteConsolePage(session, 'dory.sql-console'), true);
        assert.equal(session.capabilities.includes('sql.write'), write);
    }
    const sql = (id, statement, console = true) => runtime.call(id, 'sql', request(statement), console);
    assert.deepEqual(await runtime.call('reader', 'db', { method: 'listDatabases', params: {} }), [{ database: 'finance' }]);
    assert.deepEqual(await runtime.call('reader', 'tbl', { method: 'listTables', params: { database: 'sales' } }), ['sales.orders']);
    assert.deepEqual((await runtime.call('reader', 'scan', { method: 'scan', params: { database: 'sales', table: 'orders' } })).rows, [{ database: 'sales' }]);
    assert.deepEqual((await sql('reader', 'SELECT 1')).rows, [[true]]);
    assert.deepEqual((await sql('writer', 'SELECT a, count(*) AS n FROM t GROUP BY a', 'workSqlRead')).rows, [[true]]);
    await assert.rejects(sql('writer', 'DELETE FROM t', 'workSqlRead'), /SQL_READ_ONLY/);
    await assert.rejects(sql('writer', 'SELECT 1; DROP TABLE t', 'workSqlRead'), /SQL_READ_ONLY/);
    await assert.rejects(sql('writer', 'DELETE FROM t', false), /FORBIDDEN/);
    await assert.rejects(sql('reader', 'DELETE FROM t'), /SQL_READ_ONLY/);
    assert.deepEqual((await sql('writer', 'DELETE FROM t')).rows, [[false]]);
    for (const [id, statement, expected] of [
        ['reader', 'SELECT * FROM slow', /CANCELLED/],
        ['writer', 'DELETE FROM slow', /SQL_OUTCOME_UNKNOWN/],
    ]) {
        const stopped = assert.rejects(sql(id, statement), expected);
        runtime.cancel(id, 'sql');
        await stopped;
    }
});

test('warehouse deadline cancels one query and preserves other sessions in the driver process', async t => {
    const root = fileURLToPath(new URL('../../../tests/fixtures/apps/memory/', import.meta.url));
    const manifest = JSON.parse(await readFile(join(root, 'dory.manifest.json')));
    const events = new EventEmitter();
    const messages = [];
    const child = Object.assign(events, {
        pid: 1,
        kill() {
            assert.fail('SQL deadline killed the shared driver');
        },
        postMessage(message) {
            messages.push(message);
            const result = message.method === 'hello' ? features : message.method === 'listTables' ? ['orders'] : undefined;
            if (result) queueMicrotask(() => events.emit('message', { ...message, result }));
        },
    });
    const host = new DriverHost(
        root,
        manifest.driver,
        () => child,
        () => assert.fail('Unexpected driver exit'),
    );
    events.emit('spawn');
    await host.ready;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const [method, params, error] of [
        ['executeSql', { sql: 'select 1', readOnly: true }, /QUERY_TIMEOUT/],
        ['executeSql', { sql: 'delete from t', readOnly: false }, /SQL_OUTCOME_UNKNOWN/],
        ['invoke', { method: 'sqlRead_history', args: {} }, /QUERY_TIMEOUT/],
        ['invoke', { method: 'sqlWrite_copy', args: {} }, /SQL_OUTCOME_UNKNOWN/],
    ]) {
        const expected = assert.rejects(host.send('slow', method, params), error);
        const query = messages.at(-1);
        t.mock.timers.tick(REMOTE_SQL_TIMEOUT_MS - 1);
        assert.equal(messages.at(-1), query);
        t.mock.timers.tick(1);
        await expected;
        assert.equal(messages.at(-1).method, 'cancel');
        assert.equal(messages.at(-1).requestId, query.requestId);
        assert.deepEqual(await host.send('other', 'listTables'), ['orders']);
    }
});

test('analytic readers accept complete SELECTs and fail closed for unknown or mutating syntax', () => {
    const parse = (sql, dialect = 'postgres') => remoteSqlRequest(reader, authorizeCall(reader, request(sql), true).params, true, dialect);
    for (const sql of [
        'SELECT c.id, SUM(o.amount) AS total FROM customers AS c LEFT JOIN orders AS o ON o.customer = c.id GROUP BY c.id HAVING SUM(o.amount)>1 ORDER BY total DESC',
        'WITH x AS (SELECT id FROM t), y AS (SELECT * FROM x) SELECT ROW_NUMBER() OVER (PARTITION BY region ORDER BY id) AS n FROM y',
        'SELECT SUM(amount) OVER (ORDER BY day), DENSE_RANK() OVER (ORDER BY amount DESC) FROM "shop"."orders";',
    ])
        assert.equal(parse(sql).readOnly, true);
    assert.equal(parse('SELECT `order` FROM `detail`', 'mysql').readOnly, true);
    assert.equal(parse('SELECT * FROM tpch.tiny.orders OFFSET 20 ROWS LIMIT 5', 'trino').readOnly, true);
    for (const sql of [
        'SELECT 1; DELETE FROM t',
        'SELECT 1 /* hidden */',
        'SELECT * FROM t FOR UPDATE',
        'SELECT a INTO new_table FROM t',
        "WITH t AS (SELECT nextval('seq')) SELECT * FROM t",
        'WITH x AS (UPDATE t SET a=1 RETURNING a) SELECT * FROM x',
        'SELECT row_number() OVER (ORDER BY f(id)) FROM t',
        'SELECT a FROM t JOIN u ON t.id=f(u.id)',
        'SELECT * FROM t WHERE id IN (SELECT id FROM u)',
        'SELECT * FROM t; SELECT 1',
        'SELECT pg_sleep(1)',
    ])
        assert.throws(() => parse(sql), /SQL_READ_ONLY/);
});

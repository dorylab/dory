import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { authorizeCall, grantedDriverFeatures, manifestSchema } from '@getdory/app-protocol';
import { pluginCall, pluginInfo, pluginWriteInput, runPluginCall } from '../src/work-agent.ts';

const old = JSON.parse(readFileSync(new URL('../../../tests/fixtures/apps/memory/dory.manifest.json', import.meta.url)));
const method = 'workWrite_add';
const work = [
    { method, description: 'Add a note' },
    { method: 'findNote', description: 'Look up a note' },
];
const driver = { ...old.driver, methods: ['internal', 'findNote', method], work };
const manifest = manifestSchema.parse({ ...old, driver });
const source = { id: 'app_one', name: 'one', driverId: driver.id, appId: old.id, configVersion: 2 };
const connectionId = source.id;
const { revision } = pluginInfo(source, manifest, true);

test('existing data sources gain only standard reads and custom methods must opt in', async () => {
    const describe = { operation: 'describe', connectionId };
    const skip = async () => assert.fail('unexpected driver call');
    const legacy = await runPluginCall(describe, source, old, old.driver, true, skip);
    assert.deepEqual(legacy.write, []);
    assert.ok(legacy.read.some(m => m.method === 'scan'));
    const restricted = await runPluginCall(describe, source, manifest, grantedDriverFeatures(driver, true, false), true, skip);
    assert.deepEqual(restricted.write, []);
    assert.ok(restricted.read.some(m => m.method === 'findNote'));
    assert.ok(!restricted.read.some(m => m.method === 'internal'));
    for (const name of ['internal', 'executeSql', 'querySnapshotSql', 'sqlWrite_add', 'browserSession']) {
        await assert.rejects(
            runPluginCall({ operation: 'read', connectionId, call: pluginCall(name, name === 'executeSql' ? '{"sql":"SELECT 1"}' : '{}') }, source, manifest, driver, true, skip),
            /FORBIDDEN/,
        );
    }
    for (const name of ['scan', 'executeSql', 'sqlWrite_add', 'browserSession', 'listDatabases']) {
        assert.throws(() => manifestSchema.parse({ ...old, driver: { ...driver, methods: [name], work: [{ method: name, description: 'reserved' }] } }));
    }
    assert.throws(() => manifestSchema.parse({ ...old, driver: { ...driver, work: [] } }));
    assert.throws(() => pluginCall('scan', '{"table":"t","limit":51}'));
    assert.throws(() => pluginCall(method, '{}'));
    assert.throws(() => pluginCall('findNote', '{}', true));
    const result = await runPluginCall({ operation: 'read', connectionId, call: pluginCall('findNote') }, source, manifest, driver, true, async () => ['x'.repeat(50000)]);
    assert.equal(result.truncated, true);
});

test('writes require a current grant, opt-in, matching revision and the private invocation context', async () => {
    const call = pluginCall(method, '{"id":1}', true);
    const input = { operation: 'write', connectionId, revision, call };
    const skip = async () => assert.fail('unexpected driver call');
    assert.throws(() => authorizeCall(driver, call), /FORBIDDEN/);
    assert.throws(() => authorizeCall(driver, call, true), /FORBIDDEN/);
    await assert.rejects(runPluginCall({ ...input, operation: 'read' }, source, manifest, driver, true, skip), /FORBIDDEN/);
    await assert.rejects(runPluginCall(input, source, manifest, driver, false, skip), /FORBIDDEN/);
    await assert.rejects(runPluginCall(input, source, manifest, { ...driver, methods: [] }, true, skip), /FORBIDDEN/);
    await assert.rejects(runPluginCall(input, { ...source, configVersion: 3 }, manifest, driver, true, skip), /FORBIDDEN/);
    await assert.rejects(runPluginCall(input, source, { ...manifest, version: '99.1.0' }, driver, true, skip), /FORBIDDEN/);
    assert.deepEqual(await runPluginCall(input, source, manifest, driver, true, async () => ({ affected: 1, other: 'private' })), { affected: 1 });
});

test('a new notes plugin can verify its own writes with only a paired read method', async () => {
    const verifier = 'workVerify_add';
    const features = { ...driver, methods: [...driver.methods, verifier] };
    const app = manifestSchema.parse({ ...old, driver: features });
    const info = pluginInfo(source, app, true);
    const input = { operation: 'verify', connectionId, revision: info.revision, call: pluginCall(method, '{"id":2}', true) };
    const calls = [];
    const invoke = async call => {
        calls.push(call);
        return { verdict: 'matched' };
    };
    const description = await runPluginCall({ operation: 'describe', connectionId }, source, app, features, true, invoke);
    assert.ok(!JSON.stringify(description).includes(verifier));
    assert.deepEqual(await runPluginCall(input, source, app, features, true, invoke), { verdict: 'matched' });
    assert.deepEqual(calls, [{ method: 'invoke', params: { method: verifier, args: { id: 2 } } }]);
    assert.throws(() => pluginCall(verifier));
    assert.throws(() => manifestSchema.parse({ ...old, driver: { ...features, work: [...work, { method: verifier, description: 'private' }] } }));
    assert.throws(() => manifestSchema.parse({ ...old, driver: { ...features, methods: [...features.methods, 'workVerify_missing'] } }));
    await assert.rejects(runPluginCall(input, source, app, features, false, invoke), /FORBIDDEN/);
    await assert.rejects(runPluginCall(input, source, app, driver, true, invoke), /FORBIDDEN/);
    await assert.rejects(runPluginCall({ ...input, revision }, source, app, features, true, invoke), /FORBIDDEN/);
    await assert.rejects(runPluginCall({ ...input, call: pluginCall('findNote') }, source, app, features, true, invoke), /FORBIDDEN/);
    await assert.rejects(runPluginCall(input, source, app, features, true, async () => ({ verdict: 'matched', private: 'secret' })));
    assert.deepEqual(await runPluginCall({ ...input, revision }, source, manifest, driver, true, invoke), { verdict: 'inconclusive' });
    assert.equal(calls.length, 1);
});

function records(snapshot = false) {
    const capabilities = [...old.driver.capabilities, 'data.query', 'data.insert', 'data.update', 'data.delete', ...(snapshot ? ['data.snapshots'] : [])];
    const app = manifestSchema.parse({ ...old, driver: { ...old.driver, capabilities, methods: [] } });
    const { revision } = pluginInfo(source, app, true);
    return (operation, call, invoke, write = true) => runPluginCall({ operation, connectionId, revision, call }, source, app, app.driver, write, invoke);
}

test('standard write hints distinguish one record from its array fields on both driver models', async () => {
    assert.match(pluginWriteInput.shape.args.description, /one JSON object, never an array/);
    for (const snapshot of [false, true]) {
        const { write } = await records(snapshot)('describe', undefined, () => assert.fail('unexpected driver call'));
        const hints = Object.fromEntries(write.map(({ method, description }) => [method, description]));
        for (const method of ['insert', 'update']) {
            assert.match(hints[method], /one JSON object, never an array/);
            assert.match(hints[method], /"vector":\[1,2\]/);
        }
        assert.match(hints.insert, snapshot ? /omit id/ : /new unique ID/);
        assert.doesNotMatch(hints.delete, /values/);
    }
});

test('a driver without Work hooks gets query, approval-gated changes and read-only verification', async () => {
    const run = records();
    const skip = () => assert.fail('unexpected driver call');
    const offered = await run('describe', undefined, skip);
    assert.ok(offered.read.some(m => m.method === 'query'));
    assert.deepEqual(
        offered.write.map(m => m.method),
        ['insert', 'update', 'delete'],
    );
    assert.deepEqual((await run('describe', undefined, skip, false)).write, []);
    const insert = pluginCall('insert', JSON.stringify({ table: 'notes', id: '1', values: { text: 'a' } }), true);
    const remove = pluginCall('delete', JSON.stringify({ table: 'notes', id: '1', version: 2 }), true);
    await assert.rejects(run('read', insert, skip), /FORBIDDEN/);
    await assert.rejects(run('write', insert, skip, false), /FORBIDDEN/);
    await assert.rejects(run('verify', insert, skip, false), /FORBIDDEN/);
    assert.deepEqual(
        await run('write', insert, call => {
            assert.deepEqual(call, insert);
            return { affected: 1 };
        }),
        { affected: 1 },
    );
    const read =
        (rows, hasMore = false) =>
        call => {
            assert.deepEqual(call, { method: 'query', params: { table: 'notes', id: '1', limit: 1 } });
            return { rows, hasMore };
        };
    const note = { id: '1', values: { text: 'a', private: 'do not expose' } };
    assert.deepEqual(await run('verify', insert, read([note])), { verdict: 'matched' });
    assert.deepEqual(await run('verify', insert, read([{ ...note, values: { text: 'b' } }])), { verdict: 'mismatch' });
    assert.deepEqual(await run('verify', remove, read([note])), { verdict: 'mismatch' });
    assert.deepEqual(await run('verify', remove, read([])), { verdict: 'matched' });
    assert.deepEqual(await run('verify', remove, read([], true)), { verdict: 'inconclusive' });
    assert.deepEqual(await run('verify', remove, read([{ ...note, id: 'other' }])), { verdict: 'inconclusive' });
    await assert.rejects(run('verify', remove, () => ({ rows: [] })));
});

test('snapshot comparison requires adjacent versions, a complete page and a unique candidate', async () => {
    const run = records(true);
    const insert = pluginCall('insert', JSON.stringify({ table: 'notes', version: 1, values: { score: 1.8 } }), true);
    const verify = (rows, version = 2, hasMore = false) =>
        run('verify', insert, call => {
            if (call.method === 'describeTable') return [{ name: 'score', type: 'Float32' }];
            assert.equal(call.method, 'query');
            return call.params.version ? { rows: [], version: 1, total: 0, hasMore: false } : { rows, total: 1, version, hasMore };
        });
    const row = { id: '1', values: { score: Math.fround(1.8) } };
    assert.deepEqual(await verify([row]), { verdict: 'matched' });
    assert.deepEqual(await verify([row], 3), { verdict: 'inconclusive' });
    assert.deepEqual(await verify([row], 2, true), { verdict: 'inconclusive' });
    assert.deepEqual(await verify([row, { ...row, id: '2' }]), { verdict: 'inconclusive' });
});

test('a matching snapshot candidate cannot stand in for a different record', async () => {
    const run = records(true);
    const update = pluginCall('update', JSON.stringify({ table: 'notes', version: 1, id: '7', values: { text: 'new' } }), true);
    const oldRow = { id: '7', values: { text: 'old' } };
    const candidate = { id: '8', values: { text: 'new' } };
    const verify = (remaining, previous = []) =>
        run('verify', update, call => {
            if (call.method === 'describeTable') return [{ name: 'text', type: 'Utf8' }];
            assert.equal(call.method, 'query');
            const { id, version } = call.params;
            const rows = id === '7' ? (version === 1 ? [oldRow] : remaining) : version === 1 ? previous : [candidate];
            return { rows, total: 2, version: version ?? 2, hasMore: false };
        });
    assert.deepEqual(await verify([]), { verdict: 'matched' });
    assert.deepEqual(await verify([oldRow]), { verdict: 'inconclusive' });
    assert.deepEqual(await verify([], [{ ...candidate, id: '9' }]), { verdict: 'inconclusive' });
});

test('Work SQL requires live access and read grammar even for owners, retaining aliases and precise values', async () => {
    const read = { method: 'sqlRead_report', description: 'Bound aggregate' };
    const warehouse = {
        ...old,
        minHostVersion: '0.45.0',
        driver: { ...old.driver, methods: [read.method], reads: [read], capabilities: [...old.driver.capabilities, 'sql.execute', 'sql.write'] },
    };
    const app = manifestSchema.parse(warehouse);
    for (const patch of [
        { minHostVersion: '0.44.0' },
        { driver: { ...warehouse.driver, capabilities: old.driver.capabilities } },
        { driver: { ...warehouse.driver, reads: undefined, work: [read] } },
        { driver: { ...warehouse.driver, methods: ['sqlWrite_exec'], reads: [{ ...read, method: 'sqlWrite_exec' }] } },
    ])
        assert.throws(() => manifestSchema.parse({ ...warehouse, ...patch }));
    const run = (call, rights = true, invoke = () => assert.fail('not authorized')) =>
        runPluginCall({ connectionId, operation: call ? 'read' : 'describe', call }, source, app, grantedDriverFeatures(app.driver, rights, true), true, invoke);
    const offered = await run();
    assert.ok(offered.read.some(r => r.method === 'executeSql'));
    assert.ok(offered.read.some(r => r.method === read.method));
    assert.ok(!(await run(undefined, false)).read.some(r => [read.method, 'executeSql'].includes(r.method)));
    const query = sql => pluginCall('executeSql', JSON.stringify({ sql }));
    await assert.rejects(run(query('SELECT 1'), false), /FORBIDDEN/);
    await assert.rejects(run(pluginCall(read.method), false), /FORBIDDEN/);
    for (const text of ['SELECT f(a) FROM t', 'DELETE FROM t', 'SELECT a FROM t GROUP BY a; UPDATE t SET a=1', 'SELECT 1 --']) {
        await assert.rejects(run(query(text)), /SQL_READ_ONLY/);
    }
    const page = {
        columns: [
            { name: 'x', type: 'BIGINT' },
            { name: 'x', type: 'TEXT' },
        ],
        rows: [['9223372036854775809', null]],
        truncated: false,
    };
    const full = await run(query('SELECT a AS x,b AS x FROM t'), true, () => page);
    assert.deepEqual(full.data.rows, [{ x: '9223372036854775809', x_2: null }]);
    assert.equal(full.data.scope, 'complete');
    assert.equal((await run(query('SELECT * FROM t LIMIT 1'), true, () => page)).data.scope, 'partial');
    assert.equal((await run(query('SELECT * FROM t'), true, () => ({ ...page, truncated: true }))).data.scope, 'partial');
    await assert.rejects(run(query('SELECT * FROM t'), true, () => ({ ...page, affectedRows: 1 })));
});

test('analytic SQL is an explicit, versioned opt-in for read-only remote sources', async () => {
    const warehouse = {
        ...old,
        apiVersion: 2,
        minHostVersion: '0.46.0',
        driver: {
            ...old.driver,
            fields: [{ key: 'host', kind: 'text', label: 'Host', required: true }],
            capabilities: [...old.driver.capabilities, 'catalog.databases', 'sql.execute'],
            analyticDialect: 'trino',
        },
    };
    const app = manifestSchema.parse(warehouse);
    assert.throws(() => manifestSchema.parse({ ...warehouse, minHostVersion: '0.45.0' }));
    assert.throws(() => manifestSchema.parse({ ...warehouse, driver: { ...warehouse.driver, capabilities: [...warehouse.driver.capabilities, 'sql.write'] } }));
    const run = (sql, rights = true) =>
        runPluginCall(
            { connectionId, operation: 'read', call: pluginCall('executeSql', JSON.stringify({ sql })) },
            source,
            app,
            grantedDriverFeatures(app.driver, rights, false),
            true,
            async () => ({ columns: [{ name: 'n', type: 'BIGINT' }], rows: [[42]], truncated: false }),
        );
    const query =
        'WITH sales AS (SELECT c.region, SUM(o.amount) AS total FROM lake.shop.orders o JOIN crm.main.customers c ON c.id = o.customer GROUP BY c.region) SELECT RANK() OVER (ORDER BY total DESC) AS n FROM sales';
    assert.equal((await run(query)).data.rows[0].n, 42);
    await assert.rejects(run(query, false), /FORBIDDEN/);
    await assert.rejects(run('WITH t AS (DELETE FROM orders RETURNING id) SELECT * FROM t'), /SQL_READ_ONLY/);
});

test('opt-in notes planner and verifier are bound to the manifest, permissions and revision', async () => {
    const mutations = { approval: 'always', verify: 'checkNote', batch: { planner: 'selectNotes', description: 'Preview an archive operation.' } };
    const app = manifestSchema.parse({
        ...old,
        minHostVersion: '0.46.2',
        driver: { ...old.driver, capabilities: [...old.driver.capabilities, 'data.query', 'data.update'], methods: ['checkNote', 'selectNotes'], mutations },
    });
    const info = pluginInfo(source, app, true);
    const run = (operation, call, invoke, allowed = true, rev = info.revision) =>
        runPluginCall({ operation, connectionId, revision: rev, call }, source, app, app.driver, allowed, invoke);
    const deny = () => assert.fail('unexpected driver call');
    assert.equal(info.mutations.approval, 'always');
    assert.notEqual(info.revision, pluginInfo(source, { ...app, driver: { ...app.driver, mutations: { ...mutations, approval: 'inherit' } } }, true).revision);
    const { read } = await run('describe', undefined, deny);
    assert.ok(read.some(r => r.method === 'prepareBatch'));
    assert.ok(!read.some(r => app.driver.methods.includes(r.method)));
    assert.ok(!(await run('describe', undefined, deny, false)).read.some(r => r.method === 'prepareBatch'));
    const args = { plan: { action: 'archive', ids: ['memo'] } };
    const plan = pluginCall('selectNotes', JSON.stringify(args));
    await assert.rejects(run('read', plan, deny), /FORBIDDEN/);
    await assert.rejects(run('plan', plan, deny, false), /FORBIDDEN/);
    await assert.rejects(run('plan', plan, deny, true, revision), /FORBIDDEN/);
    await assert.rejects(run('plan', pluginCall('checkNote', JSON.stringify(args)), deny), /FORBIDDEN/);
    const page = { mutation: { method: 'update', table: 'notes', values: { archived: true } }, items: [{ id: 'memo', version: 1 }], cursor: null };
    assert.deepEqual(
        await run('plan', plan, async call => {
            assert.deepEqual(call, plan);
            return page;
        }),
        page,
    );
    await assert.rejects(
        run('plan', plan, async () => ({ ...page, mutation: { method: 'delete', table: 'notes' } })),
        /FORBIDDEN/,
    );
    const params = { table: 'notes', id: 'memo', version: 1, values: { archived: true } };
    const update = pluginCall('update', JSON.stringify(params), true);
    assert.deepEqual(
        await run('verify', update, async call => {
            assert.deepEqual(call, { method: 'invoke', params: { method: 'checkNote', args: { ...params, method: 'update' } } });
            return { verdict: 'matched' };
        }),
        { verdict: 'matched' },
    );
    await assert.rejects(run('verify', update, async () => ({ verdict: 'matched', note: 'private' })));
    for (const bad of [
        { ...mutations, verify: 'unknown' },
        { ...mutations, verify: 'selectNotes' },
    ]) {
        assert.equal(manifestSchema.safeParse({ ...app, driver: { ...app.driver, mutations: bad } }).success, false);
    }
    assert.equal(manifestSchema.safeParse({ ...app, minHostVersion: '0.46.1' }).success, false);
});

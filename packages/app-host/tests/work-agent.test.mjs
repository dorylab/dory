import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { authorizeCall, grantedDriverFeatures, manifestSchema } from '@getdory/app-protocol';
import { pluginCall, pluginInfo, runPluginCall } from '../src/work-agent.ts';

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
        await assert.rejects(runPluginCall({ operation: 'read', connectionId, call: pluginCall(name) }, source, manifest, driver, true, skip), /FORBIDDEN/);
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

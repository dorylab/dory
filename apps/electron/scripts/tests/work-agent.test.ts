import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { pluginCall, pluginInfo } from '@dory/app-host/work-agent';
import { manifestSchema } from '@getdory/app-protocol';
import { runDesktopAgent } from '../../main/apps/work-agent.js';

function setup() {
    const sample = JSON.parse(readFileSync(new URL('../../../../tests/fixtures/apps/memory/dory.manifest.json', import.meta.url), 'utf8'));
    const method = 'workWrite_insert';
    const features = { ...sample.driver, methods: [method, 'workVerify_insert'], work: [{ method, description: 'Add a single note' }] };
    const manifest = manifestSchema.parse({ ...sample, driver: features });
    const installed = { manifest, root: '/plugin' };
    const connection = { id: 'app_notes', name: 'Notes', driverId: 'notes', appId: manifest.id, appName: manifest.name, configVersion: 1 };
    const info = pluginInfo(connection, manifest, true);
    const calls: unknown[] = [];
    let opened = 0;
    let closed = 0;
    const host: Parameters<typeof runDesktopAgent>[0] = {
        sqlRead: true,
        sqlWrite: true,
        organizationId: 'org',
        store: {
            list: () => [connection, { ...connection, appId: 'missing.app' }],
            resolve: () => ({ connection: { ...connection }, directory: '/private/path' }),
        },
        manager: {
            get(id) {
                if (id !== connection.appId) throw Error('APP_MISSING');
                return installed;
            },
        },
        config: entry => entry.directory!,
        drivers: {
            open: async (_root, _manifest, target) => {
                opened++;
                assert.equal(target, '/private/path');
                return features;
            },
            close: async () => {
                closed++;
            },
            call: async (_session, _id, call, context) => {
                calls.push(context);
                if (call.method === 'invoke' && call.params.method === 'workVerify_insert') {
                    assert.deepEqual(call.params.args, { title: 'test' });
                    return { verdict: 'matched' };
                }
                return call.method === 'invoke' ? { affected: 1 } : ['notes'];
            },
            cancel: () => {},
        },
        reauthorize: async () => {},
    };
    const send = (plugin: unknown) => runDesktopAgent(host, { plugin }, new AbortController().signal);
    const write = { operation: 'write', connectionId: connection.id, revision: info.revision, call: pluginCall(method, '{"title":"test"}', true) };
    return { host, connection, info, send, write, calls, counts: () => [opened, closed] };
}

test('discovery skips unavailable apps and exposes only public connection metadata', async () => {
    const { send, info, counts } = setup();
    assert.deepEqual(await send({ operation: 'list' }), [info]);
    assert.deepEqual(counts(), [0, 0]);
});

test('the private write context is issued only for authorized plugin writes', async () => {
    const { send, host, write, calls, counts } = setup();
    host.sqlRead = false;
    await assert.rejects(send(write), /FORBIDDEN/);
    host.sqlRead = true;
    host.sqlWrite = false;
    await assert.rejects(send(write), /FORBIDDEN/);
    assert.deepEqual(counts(), [0, 0]);
    host.sqlWrite = true;
    await assert.rejects(send({ ...write, operation: 'read' }), /FORBIDDEN/);
    await assert.rejects(send({ ...write, revision: '0'.repeat(64) }), /FORBIDDEN/);
    assert.deepEqual(await send({ ...write, operation: 'read', call: pluginCall('listTables') }), { data: ['notes'] });
    assert.deepEqual(await send(write), { affected: 1 });
    assert.deepEqual(await send({ ...write, operation: 'verify' }), { verdict: 'matched' });
    assert.deepEqual(calls, [undefined, { workWrite: true }, undefined]);
    assert.deepEqual(counts(), [5, 5]);
});

test('a changed connection blocks execution and revoked access discards results', async () => {
    const { send, host, write, connection, counts, calls } = setup();
    let checks = 0;
    host.reauthorize = async () => {
        if (++checks === 2) connection.configVersion++;
    };
    await assert.rejects(send(write), /SESSION_CLOSED/);
    assert.deepEqual(calls, []);
    host.reauthorize = async () => {
        if (++checks === 5) throw Error('FORBIDDEN');
    };
    await assert.rejects(send({ connectionId: connection.id, operation: 'read', call: pluginCall('listTables') }), /FORBIDDEN/);
    assert.deepEqual(calls, [undefined]);
    assert.deepEqual(counts(), [2, 2]);
});

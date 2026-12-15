import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { DevelopmentHost } from '../../apps/electron/main/apps/development.ts';
import { decodeBuild, connectDevelopment } from '../../apps/electron/main/apps/development-wire.ts';
import { pair, socketDirectory } from '../../packages/app-kit/src/desktop.mjs';

const manifest = JSON.parse(await readFile('tests/fixtures/apps/extension/dory.manifest.json', 'utf8'));
const assets = { '/index.html': Buffer.from('<p>Ready</p>').toString('base64') };
const first = { type: 'build', project: process.cwd(), manifest, assets, revision: 1 };

test('only valid completed static builds may be mounted', () => {
    assert.equal(decodeBuild(first).assets.get('/index.html').toString(), '<p>Ready</p>');
    for (const patch of [
        { project: '.' },
        { revision: -1 },
        { manifest: { ...manifest, apiVersion: 2 } },
        { assets: {} },
        ...['/.env', '/assets/../config', '/app.js?secret', '/a\\b', '/a//x', 'file:///x'].map(name => ({ assets: { ...assets, [name]: 'AAAA' } })),
    ])
        assert.throws(() => decodeBuild({ ...first, ...patch }));
});

test('development attaches only to an owner-private socket', async t => {
    await assert.rejects(connectDevelopment('../../name', {}), /INVALID_REQUEST/);
    const id = randomUUID();
    const file = (await socketDirectory()) + '/' + id + '.sock';
    const server = createServer();
    t.after(() => server.close());
    server.listen(file);
    await once(server, 'listening');
    await chmod(file, 0o666);
    await assert.rejects(connectDevelopment(id, {}), /FORBIDDEN/);
});

async function project(t) {
    const events = [];
    const sources = new Map();
    const host = new DevelopmentHost(
        {
            mountDevelopment(get) {
                const origin = 'dory-app://' + randomUUID();
                sources.set(origin, get);
                return { origin, release: () => sources.delete(origin) };
            },
        },
        e => events.push(e),
    );
    let stopped = false;
    const cli = await pair({
        root: process.cwd(),
        scheme: 'dory',
        snapshot: () => first,
        onStop: () => {
            stopped = true;
        },
        onBrowser: () => {},
    });
    const id = new URL(cli.url).searchParams.get('session');
    t.after(() => {
        host.shutdown();
        cli.close();
    });
    host.bind('user:team');
    host.attach(id);
    async function until(condition) {
        for (let i = 0; i < 200; i++) {
            if (condition()) return;
            await wait(10);
        }
        throw Error('Missing development event ' + JSON.stringify(events));
    }
    await until(() => events.length);
    const calls = [];
    const api = host.api(
        async (request, manifest, grant) => {
            calls.push({ request, grant });
            if (request.action === 'open') return { sessionId: 'ext_' + randomUUID(), manifest, connection: { id: request.connectionId }, capabilities: [], methods: [] };
        },
        () => {},
        true,
    );
    return { host, id, cli, api, sources, until, events, calls, stopped: () => stopped };
}
test('approval pins the revision, hot updates retain state, manifest changes need fresh approval', async t => {
    const { api, id, cli, sources, until, events, calls, stopped } = await project(t);
    await assert.rejects(api.open(id, 'events'), /SESSION_CLOSED/);
    await assert.rejects(api.approve(id, 2), /CONFLICT/);
    await api.approve(id, 1);
    await assert.rejects(api.open(id, 'wrong'), /FORBIDDEN/);
    const { sessionId, origin } = await api.open(id, 'events');
    assert.equal(calls[0].request.connectionId, 'sample_' + calls[0].grant.id);
    const run = call => api.connectionCall(sessionId, randomUUID(), call);
    await assert.rejects(run({ method: 'query', params: { sql: 'SELECT 1' } }));
    await assert.rejects(api.call(sessionId, 'a', { method: 'scan', params: { table: 'other' } }), /FORBIDDEN/);
    await run({ method: 'saveViewState', params: { state: { search: 'abc' } } });
    cli.send({ ...first, revision: 2, assets: { '/index.html': 'YWJj' }, update: { type: 'dory:refresh', revision: 2, css: true, js: false } });
    await until(() => events.at(-1).type === 'hot');
    assert.equal(sources.get(origin)().get('/index.html').toString(), 'abc');
    assert.deepEqual(await run({ method: 'getViewState', params: {} }), { search: 'abc' });
    await api.clearStorage(sessionId);
    assert.deepEqual(await api.storage(sessionId), {});
    cli.send({ ...first, revision: 3, manifest: { ...manifest, id: 'test.another' } });
    await until(() => sources.size === 0);
    assert.equal((await api.list())[0].status, 'pending');
    await assert.rejects(api.storage(sessionId), /SESSION_CLOSED/);
    await api.approve(id, 3);
    await api.open(id, 'events');
    assert.notEqual(calls.at(-1).grant.id, calls[0].grant.id);
    await api.stop(id);
    await until(stopped);
    assert.equal(sources.size, 0);
    assert.deepEqual(await api.list(), []);
});
test('reconfiguration, principal change and CLI disconnect revoke outstanding access', async t => {
    const { host, api, id, cli, until, sources, calls } = await project(t);
    await api.approve(id, 1);
    const { sessionId } = await api.open(id, 'events');
    await api.configure(id, null, true);
    await assert.rejects(api.storage(sessionId), /SESSION_CLOSED/);
    await api.open(id, 'events');
    assert.equal(calls.at(-1).grant.reader, true);
    assert.notEqual(calls.at(-1).grant.id, calls[0].grant.id);
    cli.close();
    await until(() => sources.size === 0);
    assert.deepEqual(await api.list(), []);
    const other = await project(t);
    await other.api.approve(other.id, 1);
    await other.api.open(other.id, 'events');
    other.host.bind('user:other-team');
    assert.equal(other.sources.size, 0);
    assert.deepEqual(await other.api.list(), []);
    host.shutdown();
});

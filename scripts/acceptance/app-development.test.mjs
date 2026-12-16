import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { chmod, readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { createArtifact, serializeArtifact } from '@dory/app-runtime';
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

async function project(t, initial = first) {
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
        snapshot: () => initial,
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
        initial.backend ? {} : undefined,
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

const backendManifest = {
    ...manifest,
    backend: {
        runtime: 'javascript',
        abiVersion: 1,
        entry: 'backend/index.js',
        contract: 'backend/contract.json',
        methods: { compute: { views: ['events'], permissions: ['http.request', 'kv.write'], services: ['sample'] } },
        services: { sample: { title: 'Sample', authentication: 'none', operations: { read: { method: 'GET', path: '/read' } } } },
    },
};
const sampleHandler = `async (ctx,n) => {
    if (n === 0) { for(;;) {} }
    await ctx.kv.set('value', n);
    return n + await ctx.http.request('sample', 'read');
}`;
function candidate(revision, { response = 2, handler = sampleHandler, minimum = 0 } = {}) {
    const contract = { contractVersion: 1, methods: { compute: { input: { type: 'integer', minimum }, output: { type: 'integer' } } } };
    const code = 'globalThis.__doryBackend={default:{handlers:{compute:' + handler + '}}}';
    const backend = createArtifact(backendManifest, code, contract, { sample: { read: { response } } });
    return { ...first, revision, manifest: backendManifest, backend, buildDurationMs: 120, update: { type: 'dory:refresh', revision, js: true, css: false } };
}
test('development wire verifies raw bytes, methods, ABI and normalized artifact digests', () => {
    const initial = candidate(1);
    const wire = { ...initial, backend: serializeArtifact(initial.backend) };
    assert.equal(decodeBuild(wire).diagnostics.backendDigest, initial.backend.digest);
    for (const patch of [
        { backend: { code: sampleHandler, contract: initial.backend.contract } },
        { backendDigest: '0'.repeat(64) },
        { contractDigest: '0'.repeat(64) },
        { backend: { ...wire.backend, mocks: {} } },
        { backend: { ...wire.backend, abiVersion: 2 } },
        { manifest },
        { assets: { ...assets, '/backend/index.js': 'YWJj' } },
        { assets: { ...assets, '/app.js.map': 'YWJj' } },
    ])
        assert.throws(() => decodeBuild({ ...wire, ...patch }));
});

test('handler and mock changes cancel old work without replacing the page, failed probes retain the last build and contract changes revoke the session', async t => {
    const { api, id, cli, sources, until, events } = await project(t, candidate(1));
    await api.approve(id, 1);
    const { sessionId, origin } = await api.open(id, 'events');
    const invoke = input => api.backendCall(sessionId, randomUUID(), { method: 'compute', viewId: 'events', input, stream: false });
    assert.equal(await invoke(3), 5);
    const pending = assert.rejects(invoke(0), /CANCELLED|SESSION_CLOSED/);
    await wait(50);
    cli.send(candidate(2, { response: 4 }));
    await until(() => events.some(event => event.type === 'hot' && event.revision === 2));
    await pending;
    const hot = events.find(event => event.type === 'hot');
    assert.equal(hot.update.js, false);
    assert.equal(hot.diagnostics.buildDurationMs, 120);
    assert.equal(hot.diagnostics.backendDigest, candidate(2, { response: 4 }).backend.digest);
    assert.equal((await api.storage(sessionId)).backend['kv:value'].value, 3);
    assert.ok(sources.has(origin));
    assert.equal(await invoke(3), 7);
    cli.send(candidate(3, { handler: '()=>9' }));
    await until(() => events.some(event => event.type === 'hot' && event.revision === 3));
    assert.equal(await invoke(3), 9);
    cli.send(candidate(4, { handler: 'invalid syntax' }));
    await until(() => events.some(event => event.type === 'error'));
    assert.equal((await api.list())[0].revision, 3);
    assert.equal(await invoke(3), 9);
    cli.send(candidate(5, { minimum: 1 }));
    await until(() => events.some(event => event.type === 'reload'));
    assert.ok(!sources.has(origin));
    await assert.rejects(invoke(3), /SESSION_CLOSED/);
    assert.equal((await api.list())[0].contract.methods.compute.input.minimum, 1);
});

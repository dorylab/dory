// node --test scripts/acceptance/backend-gateway.test.mjs
// Exercise the Web transport without a listening server. Only login lookup,
// role/DB providers and the private App Host are fixtures. The real Next handlers,
// session registry, authorization, service policy and Web client run in-process.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { NextRequest } from 'next/server.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const origin = 'https://workspace.test';
const endpoint = '/api/apps/backend';
const identity = { organizationId: 'org', userId: 'alice' };
const headers = { 'content-type': 'application/json', origin, 'x-dory-organization-id': 'org', 'x-dory-user-id': 'alice' };
const call = { method: 'events', input: {}, viewId: 'events', stream: true };
const manifest = JSON.parse(await readFile(join(root, 'tests/fixtures/apps/extension/dory.manifest.json')));
manifest.backend = {
    runtime: 'javascript',
    abiVersion:1,
    entry: 'backend/index.js',
    contract: 'backend/contract.json',
    methods: {
        events: { views: ['events'], permissions: ['schema.read'] },
        change: { views: ['events'], permissions: ['config.write'] },
    },
};

async function loadGateway() {
    const providers = new Map([
        ['@dory/database', 'export const getDBService=async()=>state.db;'],
        ['@dory/drivers/connection-app/sample', 'export function createAppSample(){throw Error()}'],
        ['@/lib/auth/session', 'export const getSessionFromRequest=async()=>state.login;'],
        ['../authz', 'export const resolveOrganizationAccess=async()=>state.access;'],
        ['@/lib/server/authz', 'export const resolveOrganizationAccess=async()=>state.access;'],
        ['./host', 'export const getAppHost=async()=>state.host;'],
        ['../ensure-connection', 'export const ensureConnection=async()=>({});'],
        ['../sql-audit', 'export const runWithSqlAudit=(_,fn)=>fn();'],
        ['@/app/config/app', "export const X_CONNECTION_ID_KEY='x-dory-connection-id';"],
    ]);
    const result = await build({
        absWorkingDir: root,
        stdin: {
            contents: `
            export { POST as backendPost } from './apps/web/app/api/apps/backend/route.ts';
            export { extensionsPost } from './apps/web/lib/server/apps/extension-api.ts';
            export { abortCalls } from './apps/web/lib/server/apps/backend-activity.ts';
            export { serverAppsClient } from './apps/web/lib/apps/http.ts';
            export { state } from 'fixtures';
        `,
            resolveDir: root,
        },
        tsconfig: 'apps/web/tsconfig.json',
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node24',
        write: false,
        define: {
            'process.platform': '"linux"',
            'process.env.DORY_RUNTIME': '"web"',
            'process.env.DORY_APPS_ENABLED': '"true"',
            'process.env.BETTER_AUTH_URL': JSON.stringify(origin),
        },
        plugins: [
            {
                name: 'fixture-providers',
                setup(builder) {
                    builder.onResolve({ filter: /.*/ }, ({ path }) => {
                        if (path === 'next/server') return { path: createRequire(import.meta.url).resolve('next/server.js'), external: true };
                        if (path === 'fixtures' || providers.has(path)) return { path, namespace: 'fixtures' };
                    });
                    builder.onLoad({ filter: /.*/, namespace: 'fixtures' }, ({ path }) => ({
                        contents: path === 'fixtures' ? 'export const state={};' : "import {state} from 'fixtures';" + providers.get(path),
                    }));
                },
            },
        ],
    });
    const directory = await mkdtemp(join(tmpdir(), 'dory-gateway-'));
    try {
        const file = join(directory, 'entry.mjs');
        await writeFile(file, result.outputFiles[0].contents);
        return await import(pathToFileURL(file));
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}
const { backendPost, extensionsPost, abortCalls, serverAppsClient, state } = await loadGateway();

function setup(t, fragment = false) {
    const audits = [];
    const app = { enabled: true, manifest, activationId: 'activation' };
    const policy = { enabled: true, approved: [], revision: 'revision' };
    const connection = { id: 'source', type: 'duckdb', name: 'Sample', configVersion: 1 };
    state.login = { user: { id: 'alice' }, session: { id: 'login', activeOrganizationId: 'org' } };
    state.access = { ...identity, isMember: true, sourceScope: null, permissions: { connection: { read: true, update: false }, workspace: { read: true }, data: { read: true } } };
    state.db = {
        connections: { getById: async (org, id) => (org === 'org' && id === 'source' ? { connection } : null) },
        apps: { listViews: async () => [{ name: 'View' }], backend: { policy: async () => policy, audit: async (scope, entry) => audits.push({ scope, entry }) } },
    };
    state.host = {
        list: async () => ({ installed: [app] }),
        backend: t.mock.fn(async () => {
            throw Error('Unexpected execution');
        }),
    };
    const client = serverAppsClient('org', 'alice', false);
    t.mock.method(globalThis, 'fetch', async (path, init) => {
        assert.equal(init.credentials, 'same-origin');
        assert.equal(init.redirect, 'error');
        const req = new NextRequest(origin + path, { ...init, headers: { ...init.headers, origin } });
        if (path === '/api/apps/extensions') return extensionsPost(req);
        assert.equal(path, endpoint);
        const response = await backendPost(req);
        if (response.ok) {
            assert.equal(response.headers.get('content-type'), 'application/x-ndjson');
            assert.equal(response.headers.get('x-accel-buffering'), 'no');
            assert.equal(response.headers.get('cache-control'), 'no-store');
            if (fragment) {
                // Fetch can split UTF-8 code points as well as NDJSON records.
                const split = new TransformStream({
                    transform(bytes, writer) {
                        for (let i = 0; i < bytes.length; i++) writer.enqueue(bytes.subarray(i, i + 1));
                    },
                });
                return new Response(response.body.pipeThrough(split), { headers: response.headers });
            }
        }
        return response;
    });
    const open = async () => (await client.openExtension(connection.id, manifest.id, 'events')).sessionId;
    return { client, open, app, connection, policy, audits };
}

test('gateway rejects misbound identities, cross-origin requests and malformed input before running a worker', async t => {
    setup(t);
    const payload = { sessionId: 'ext_missing', requestId: 'test', call };
    async function deny(status, error, extra = {}, body = JSON.stringify(payload)) {
        const res = await backendPost(new NextRequest(origin + endpoint, { method: 'POST', headers: { ...headers, ...extra }, body }));
        assert.equal(res.status, status);
        assert.deepEqual(await res.json(), { error });
    }
    for (const invalid of [
        { origin: 'https://other.test' },
        { 'sec-fetch-site': 'cross-site' },
        { 'content-type': 'text/plain' },
        { 'x-dory-user-id': 'bob' },
        { 'x-dory-organization-id': 'another' },
    ])
        await deny(403, 'FORBIDDEN', invalid);
    for (const body of [
        '{',
        JSON.stringify({ ...payload, organizationId: 'another' }),
        JSON.stringify({ ...payload, call: { ...call, viewId: undefined } }),
        JSON.stringify({ ...payload, call: { ...call, sql: 'SELECT 1' } }),
    ])
        await deny(400, 'INVALID_REQUEST', {}, body);
    await deny(400, 'INVALID_REQUEST', { 'content-length': String(8 * 1024 * 1024) });
    state.login.user.isAnonymous = true;
    await deny(401, 'UNAUTHORIZED');
    state.login = undefined;
    await deny(401, 'UNAUTHORIZED');
    assert.equal(state.host.backend.mock.callCount(), 0);
});

test('Web client consumes progress, Unicode chunks and final result, nested calls and audit stay scoped', async t => {
    const { open, client, audits } = setup(t, true);
    const sid = await open();
    const expected = [
        { type: 'progress', seq: 0, value: 0.2 },
        { type: 'chunk', seq: 1, value: '日志\n🧭' },
    ];
    const events = [];
    state.host.backend = async (request, ctx) => {
        assert.equal(request.session.sessionId, sid);
        assert.equal(request.activation, 'activation');
        assert.deepEqual(await ctx.operation('views.list', []), [{ name: 'View' }]);
        for (const event of expected) {
            await ctx.check();
            await ctx.event(event);
        }
        return { answer: 'sample-only' };
    };
    const result = await client.backendCall(sid, 'ok', call, async event => {
        await setImmediate();
        events.push(event);
    });
    assert.deepEqual(events, expected);
    assert.deepEqual(result, { answer: 'sample-only' });
    await setImmediate();
    assert.equal(audits.length, 1);
    assert.equal(audits[0].scope.userId, 'alice');
    assert.equal(audits[0].scope.organizationId, 'org');
    assert.equal(audits[0].entry.code, 'OK');
    assert.ok(audits[0].entry.bytes > 0);
    assert.doesNotMatch(JSON.stringify(audits), /sample-only|日志/);
    await client.close(sid);
});

test('forged session, wrong page, undeclared action and read-only writes never reach the App Host', async t => {
    const { open, client } = setup(t);
    const sid = await open();
    await assert.rejects(client.backendCall('ext_unknown', 'bad', call), /SESSION_CLOSED/);
    await assert.rejects(client.backendCall(sid, 'bad', { ...call, viewId: 'other' }), /SESSION_CLOSED/);
    await assert.rejects(client.backendCall(sid, 'bad', { ...call, method: 'unlisted' }), /FORBIDDEN/);
    await assert.rejects(client.backendCall(sid, 'bad', { ...call, method: 'change' }), /FORBIDDEN/);
    assert.equal(state.host.backend.mock.callCount(), 0);
    state.host.backend = async () => {
        throw Error('private-token-should-stay-in-host');
    };
    await assert.rejects(client.backendCall(sid, 'bad', call), { message: 'BACKEND_EXECUTION' });
    await client.close(sid);
});

test('login, membership, policy, connection and activation are rechecked before final delivery', async t => {
    for (const [reason, mutate] of [
        [/SESSION_CLOSED/, () => (state.login.session.id = 'replaced')],
        [/FORBIDDEN/, () => (state.access.isMember = false)],
        [/SESSION_CLOSED/, ({ policy }) => (policy.revision = 'new-grant')],
        [/SESSION_CLOSED/, ({ connection }) => connection.configVersion++],
        [/SESSION_CLOSED/, ({ app }) => (app.activationId = 'updated')],
        [/SESSION_CLOSED/, ({ app }) => (app.enabled = false)],
    ]) {
        const fixture = setup(t);
        const sid = await fixture.open();
        state.host.backend = async () => {
            mutate(fixture);
            return 'must-not-escape';
        };
        await assert.rejects(fixture.client.backendCall(sid, 'revoked', call), reason);
        state.login.session.id = 'login';
        await fixture.client.close(sid);
    }
});

for (const action of ['cancel', 'revoke']) {
    test('in-flight ' + action + ' aborts the worker and releases the request id', { timeout: 5000 }, async t => {
        const { open, client } = setup(t);
        const sid = await open();
        const started = Promise.withResolvers();
        state.host.backend = async (_, ctx) => {
            started.resolve(ctx.signal);
            await new Promise(resolve => ctx.signal.addEventListener('abort', resolve, { once: true }));
            throw Error('CANCELLED');
        };
        const pending = client.backendCall(sid, 'live', call);
        const signal = await started.promise;
        abortCalls(manifest.id, { organizationId: 'other' });
        assert.equal(signal.aborted, false);
        if (action === 'cancel') await client.cancel(sid, 'live');
        else abortCalls(manifest.id, { ...identity, connectionId: 'source' });
        await assert.rejects(pending, /CANCELLED/);
        assert.equal(signal.aborted, true);
        await setImmediate();
        state.host.backend = async () => 42;
        assert.equal(await client.backendCall(sid, 'live', call), 42);
        await client.close(sid);
    });
}

// node --import tsx --test scripts/acceptance/backend-services.test.mjs
// Set BACKEND_TEST_PG to exercise the same cases in a disposable PostgreSQL database.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import { AppBackendRepository } from '../../packages/database/src/postgres/impl/apps/backend.ts';
import { addressScope, approveOrigin, selectAddress, serviceJson, serviceOrigin, serviceStream } from '../../packages/app-host/src/backend-http.ts';
import { backendSecrets, backendServices, manageBackend } from '../../apps/web/lib/server/apps/backend-services.ts';

const schema = async provider =>
    (
        await Promise.all(
            ['0066_app_backend', '0067_backend_consent_id', '0068_backend_policy'].map(tag =>
                readFile(new URL('../../packages/database/src/' + provider + '/migrations/' + tag + '.sql', import.meta.url), 'utf8'),
            ),
        )
    ).join('\n') + '\nCREATE TABLE organization_ai_providers(id text PRIMARY KEY);\n' +
    await readFile(new URL('../../packages/database/src/' + provider + '/migrations/0071_retrieval_models.sql', import.meta.url), 'utf8');
const signal = new AbortController().signal;
async function database(t) {
    const migration = await schema('pglite');
    assert.equal(migration, await schema('postgres'));
    if (process.env.BACKEND_TEST_PG) {
        const name = 'backend_' + randomUUID().replaceAll('-', '');
        const pool = new Pool({ connectionString: process.env.BACKEND_TEST_PG, options: '-c search_path=' + name });
        await pool.query('CREATE SCHEMA ' + name);
        t.after(async () => {
            await pool.query('DROP SCHEMA ' + name + ' CASCADE');
            await pool.end();
        });
        await pool.query(migration);
        return new AppBackendRepository(postgres(pool));
    }
    const pglite = new PGlite();
    t.after(() => pglite.close());
    await pglite.exec(migration);
    return new AppBackendRepository(drizzle(pglite));
}

test('policy excludes local, metadata, reserved, mixed DNS and stale private addresses', async () => {
    for (const ip of [
        '::1',
        '0.0.0.0',
        '127.1.2.3',
        '169.254.169.254',
        '169.254.170.2',
        '100.100.100.200',
        '168.63.129.16',
        'fd00:ec2::254',
        '::ffff:127.0.0.1',
        'fe80::1',
        '2001:db8::42',
        '2002:abcd::123',
        '64:ff9b::1',
        '224.0.0.1',
    ])
        assert.throws(() => addressScope(ip), /FORBIDDEN/, ip);
    for (const ip of ['10.1.0.1', '172.16.0.1', '192.168.0.2', 'fd11:2233::1']) assert.equal(addressScope(ip), 'private');
    for (const ip of ['8.8.8.8', '2001:4860:4860::8888']) assert.equal(addressScope(ip), 'public');
    for (const origin of [
        'http://service.dev',
        'https://user@service.dev',
        'https://service.dev/?q=3',
        'https://service.dev/path',
        'https://service.dev#hash',
        'https://0177.0.0.1',
    ])
        assert.throws(() => serviceOrigin(origin));
    assert.equal(serviceOrigin('https://api.example.org:4443/'), 'https://api.example.org:4443');
    await assert.rejects(approveOrigin('https://10.1.0.1', false, signal), /FORBIDDEN/);
    assert.deepEqual(await approveOrigin('https://10.1.0.1', true, signal), ['10.1.0.1']);
    assert.throws(() => selectAddress([{ address: '10.1.0.2' }], ['10.1.0.1']), /FORBIDDEN/);
    assert.throws(() => selectAddress([{ address: '8.8.8.8' }, { address: '192.168.0.1' }], []), /FORBIDDEN/);
    assert.equal(selectAddress([{ address: '10.1.0.1' }], ['10.1.0.1']), '10.1.0.1');
});

test('encrypted credentials require a persistent server or Desktop key', () => {
    assert.throws(() => backendSecrets(undefined), /CREDENTIALS_UNAVAILABLE/);
    const master = randomBytes(32).toString('base64');
    const secret = 'sample-secret';
    const sealed = backendSecrets(master).encrypt(secret);
    assert(!sealed.includes(secret));
    assert.equal(backendSecrets(master).decrypt(sealed), secret);
    assert.throws(() => backendSecrets(randomBytes(32).toString('base64')).decrypt(sealed), /CREDENTIALS_UNAVAILABLE/);
});

test('scoped backend state, grants and audit', async t => {
    const backend = await database(t);
    const origin = 'https://8.8.8.8';
    const manifest = {
        id: 'example.notes',
        publisher: 'example',
        type: 'connection',
        permissions: ['schema.read'],
        backend: {
            methods: { ask: { permissions: ['http.request', 'data.export'], services: ['model'] } },
            services: { model: { authentication: 'bearer', title: 'Model API', operations: { ask: { method: 'POST', path: '/v1/generate' } } } },
        },
    };
    const base = {
        organizationId: 'org',
        userId: 'reader',
        connectionId: 'conn',
        manifest,
        db: { apps: { backend } },
        runtime: 'web',
        signal,
        check: async () => {},
        admin: false,
        platformAdmin: false,
        canEdit: false,
        secrets: backendSecrets(randomBytes(32).toString('base64')),
    };
    const reader = backendServices(base);
    const editor = backendServices({ ...base, userId: 'editor', canEdit: true });
    const admin = { ...base, userId: 'administrator', canEdit: true, admin: true };
    const platform = { ...base, userId: 'platform', platformAdmin: true };
    const request = (actor, action, options = {}) => manageBackend(actor, { action, service: 'model', ...options });
    await t.test('server storage approval belongs to the organization and cannot survive permission expansion or revocation', async () => {
        const app = { ...manifest, backend: { ...manifest.backend, methods: { save: { permissions: ['kv.write'] }, read: { permissions: ['schema.read'] } } } };
        const save = backendServices({ ...base, manifest: app });
        await save.authorize('read');
        await assert.rejects(save.authorize('save'), /FORBIDDEN/);
        const command = { action: 'policy', enabled: true, revision: null };
        await assert.rejects(manageBackend({ ...base, manifest: app }, command), /FORBIDDEN/);
        const approved = await manageBackend({ ...admin, manifest: app }, command);
        await assert.rejects(manageBackend({ ...admin, manifest: app }, command), /CONFLICT/);
        const stamp = await save.authorize('save');
        await assert.rejects(backendServices({ ...base, manifest: app, organizationId: 'elsewhere' }).authorize('save'), /FORBIDDEN/);
        await assert.rejects(
            backendServices({ ...base, manifest: { ...app, backend: { ...app.backend, methods: { save: { permissions: ['kv.write', 'config.read'] } } } } }).authorize('save'),
            /FORBIDDEN/,
        );
        await manageBackend({ ...admin, manifest: app }, { ...command, enabled: false, revision: approved.policy.revision });
        await assert.rejects(save.authorize('save', stamp), /FORBIDDEN/);
        await assert.rejects(save.authorize('read'), /FORBIDDEN/);
        await backend.uninstall(manifest.id);
    });
    await t.test('individual KV handles null, TTL, exact prefixes, independent scope dimensions and cancellation', async () => {
        await reader.call('kv.set', ['favorite_1', { record: 'hello' }]);
        await reader.call('kv.set', ['favorite%2', null]);
        assert.deepEqual(await reader.call('kv.list', ['favorite_']), ['favorite_1']);
        assert.deepEqual(await reader.call('kv.list', ['favorite%']), ['favorite%2']);
        assert.deepEqual(await reader.call('kv.get', ['favorite_1']), { record: 'hello' });
        for (const delta of [{ userId: 'other' }, { organizationId: 'other' }, { connectionId: 'other' }, { manifest: { ...manifest, id: 'other.app' } }]) {
            assert.equal(await backendServices({ ...base, ...delta }).call('kv.get', ['favorite_1']), null);
        }
        await reader.call('kv.set', ['temp', 1, { ttlMs: 1 }]);
        await new Promise(res => setTimeout(res, 10));
        assert.equal(await reader.call('kv.get', ['temp']), null);
        await reader.call('kv.delete', ['favorite%2']);
        assert.deepEqual(await reader.call('kv.list', []), ['favorite_1']);
        const aborted = backendServices({ ...base, signal: AbortSignal.abort() });
        await assert.rejects(aborted.call('kv.set', ['favorite_1', 42]));
        assert.deepEqual(await reader.call('kv.get', ['favorite_1']), { record: 'hello' });
        await assert.rejects(reader.call('kv.set', ['large', 'x'.repeat(256 * 1024)]), /MESSAGE_TOO_LARGE/);
    });
    await t.test('shared config requires edit + CAS and applies namespace quota atomically', async () => {
        assert.deepEqual(await editor.call('config.get', ['theme']), { version: 0, value: null });
        await assert.rejects(reader.call('config.set', ['theme', 1, { expectedVersion: 0 }]), /FORBIDDEN/);
        const writes = await Promise.allSettled([1, 2].map(value => editor.call('config.set', ['theme', value, { expectedVersion: 0 }])));
        assert.equal(writes.filter(x => x.status === 'fulfilled').length, 1);
        assert.equal(writes.find(x => x.status === 'rejected').reason.message, 'CONFLICT');
        assert.equal((await reader.call('config.get', ['theme'])).version, 1);
        assert.deepEqual(await backendServices({ ...base, connectionId: 'other' }).call('config.get', ['theme']), { version: 0, value: null });
        const entries = await Promise.allSettled([1, 2, 3, 4, 5].map(i => editor.call('config.set', ['large' + i, 'x'.repeat(225000), { expectedVersion: 0 }])));
        assert.equal(entries.filter(x => x.status === 'fulfilled').length, 4);
        assert.equal(entries.find(x => x.status === 'rejected').reason.message, 'QUOTA_EXCEEDED');
    });
    await t.test('platform destination, admin binding and per-user approval are independent and revocable', async () => {
        const secret = 'a-very-private-fake-token';
        await assert.rejects(request(admin, 'allow', { origin, privateNetwork: false }), /FORBIDDEN/);
        await assert.rejects(request(platform, 'bind', { origin, secret }), /FORBIDDEN/);
        await assert.rejects(request(admin, 'bind', { origin, secret }), /FORBIDDEN/);
        await request(platform, 'allow', { origin, privateNetwork: false });
        const state = await request(admin, 'bind', { origin, secret });
        assert(!JSON.stringify(state).includes(secret));
        const { bindingId } = state.services[0];
        const ref = { bindingId };
        await assert.rejects(request(base, 'approve', ref), /FORBIDDEN/);
        await assert.rejects(request(base, 'grant', ref), /FORBIDDEN/);
        await request(admin, 'grant', ref);
        await assert.rejects(reader.call('http.request', ['model', 'ask', { body: {} }]), /FORBIDDEN/);
        await assert.rejects(reader.call('http.request', ['model', 'undeclared', {}]), /FORBIDDEN/);
        await assert.rejects(reader.call('http.request', ['model', 'ask', { url: 'https://example.org' }]));
        await request(base, 'approve', ref);
        assert.deepEqual(await reader.status(), { model: true });
        assert.deepEqual(await editor.status(), { model: false });
        assert.deepEqual(await backendServices({ ...base, connectionId: 'other' }).status(), { model: false });
        const changed = structuredClone(manifest);
        changed.backend.services.model.operations.ask.path = '/v2/generate';
        assert.deepEqual(await backendServices({ ...base, manifest: changed }).status(), { model: false });
        assert.deepEqual(await backendServices({ ...base, manifest: { ...manifest, permissions: ['schema.read', 'data.read'] } }).status(), { model: false });
        const stamp = await reader.authorize('ask');
        await assert.rejects(reader.authorize('missing'), /FORBIDDEN/);
        await assert.rejects(editor.authorize('ask', stamp), /FORBIDDEN/);
        assert.equal(await reader.authorize('ask', stamp), stamp);
        await request(base, 'withdraw');
        await assert.rejects(reader.authorize('ask', stamp), /FORBIDDEN/);
        assert.deepEqual(await reader.status(), { model: false });
        await request(base, 'approve', ref);
        await assert.rejects(reader.authorize('ask', stamp), /SESSION_CLOSED/);
        const renewed = await reader.authorize('ask');
        assert.notEqual(renewed, stamp);
        await request(admin, 'revoke');
        await request(admin, 'grant', ref);
        assert.deepEqual(await reader.status(), { model: false });
        await request(base, 'approve', ref);
        await assert.rejects(reader.authorize('ask', renewed), /SESSION_CLOSED/);
        await request(admin, 'bind', { origin, secret });
        await assert.rejects(request(base, 'approve', ref), /CONFLICT/);
        assert.deepEqual(await reader.status(), { model: false });
        await backend.uninstall(manifest.id);
        assert.equal((await manageBackend(base, { action: 'status' })).services[0].origin, null);
        assert.deepEqual(await reader.call('kv.get', ['favorite_1']), { record: 'hello' });
    });
    await t.test('admin cannot purge another user KV, audit contains only metadata', async () => {
        await manageBackend(admin, { action: 'purge' });
        await assert.rejects(manageBackend(base, { action: 'purge', shared: true }), /FORBIDDEN/);
        await reader.audit({ requestId: 'test', method: 'ask', durationMs: 13, bytes: 154, code: 'OK', raw: 'DO_NOT_LOG' });
        const status = await manageBackend(base, { action: 'status' });
        assert(status.usage.personal > 0 && status.usage.shared > 0);
        assert.equal(status.activity.length, 1);
        assert(!JSON.stringify(status).includes('DO_NOT_LOG'));
        assert.equal((await manageBackend(admin, { action: 'status' })).activity.length, 0);
        await manageBackend(base, { action: 'purge' });
        assert.equal(await reader.call('kv.get', ['favorite_1']), null);
    });
});

test('HTTPS transport pins the peer, checks permission before sending, rejects redirects and suppresses reflected credentials', async t => {
    let statusCode = 200,
        peer = '8.8.8.8',
        calls = 0;
    let chunks = ['{"count":', '2}'];
    let checks = 0;
    const input = {
        origin: 'https://8.8.8.8',
        privateAddresses: [],
        operation: { method: 'POST', path: '/v1/generate' },
        body: { message: 'hello' },
        secret: 'sample-api-key',
        signal,
        check: async () => {
            checks++;
        },
    };
    const transport = t.mock.method(https, 'request', (options, callback) => {
        assert.equal(options.hostname, '8.8.8.8');
        assert.equal(options.path, '/v1/generate');
        assert.equal(options.headers.Authorization, 'Bearer sample-api-key');
        assert.equal(options.agent, false);
        assert.equal(options.rejectUnauthorized, true);
        assert.equal(options.headers.Cookie, undefined);
        const req = new EventEmitter();
        req.end = body => {
            assert.equal(body.toString(), '{"message":"hello"}');
            calls++;
            const response = Readable.from(chunks.map(chunk => Buffer.from(chunk)));
            callback(Object.assign(response, { statusCode, headers: {} }));
        };
        req.destroy = error => req.emit('error', error);
        queueMicrotask(() => {
            const socket = Object.assign(new EventEmitter(), { remoteAddress: peer, authorized: true });
            req.emit('socket', socket);
            socket.emit('secureConnect');
        });
        return req;
    });
    syncBuiltinESMExports();
    t.after(() => {
        transport.mock.restore();
        syncBuiltinESMExports();
    });
    assert.deepEqual(await serviceJson(input), { count: 2 });
    assert.equal(calls, 1);
    assert.ok(checks >= 3);
    peer = '10.1.0.1';
    await assert.rejects(serviceJson(input), /SERVICE_UNAVAILABLE/);
    peer = '8.8.8.8';
    let approved = true;
    await assert.rejects(
        serviceJson({
            ...input,
            check: async () => {
                if (!approved) throw Error('FORBIDDEN');
                approved = false;
            },
        }),
        /SERVICE_UNAVAILABLE/,
    );
    assert.equal(calls, 1);
    statusCode = 302;
    await assert.rejects(serviceJson(input), /SERVICE_UNAVAILABLE/);
    assert.equal(calls, 2);
    statusCode = 200;
    chunks = ['{"echo":"sample-', 'api-', 'key"}'];
    await assert.rejects(serviceJson(input), /FORBIDDEN/);
    chunks = ['{"echo":"sample-api-\\u006bey"}'];
    await assert.rejects(serviceJson(input), /SERVICE_UNAVAILABLE/);
    chunks = ['event: 1\n', 'data: ok\n', '\n'];
    const stream = serviceStream({ ...input, operation: { ...input.operation, stream: true } });
    let body = '';
    for await (const chunk of stream) body += chunk;
    assert.equal(body, chunks.join(''));
    await assert.rejects(serviceJson({ ...input, signal: AbortSignal.abort(Error('CANCELLED')) }), /CANCELLED/);
    assert.equal(calls, 5);
});

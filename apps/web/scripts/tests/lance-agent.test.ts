import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AppContext } from '../../lib/server/apps/service';
import { discoverDirectories } from '../../lib/server/apps/directory';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { readServerLance, checkLanceScope, executeLanceRead } = await import('../../lib/server/apps/lance-agent');

const scope = { organizationId: 'org', userId: 'user' };
const permissions = { connection: { read: true }, workspace: { read: true }, work: { read: true }, data: { read: true } };
const access = { ...scope, isMember: true, sourceScope: null, permissions };
const input = { operation: 'query', table: 'samples', connectionId: 'app_one', workId: 'work' } as const;
const ctx = {
    ...scope,
    runtime: 'desktop',
    access,
    actor: { scopes: ['connections:read', 'query:read'], metadata: { allowedConnectionIds: ['app_one'] } },
} as unknown as Parameters<typeof checkLanceScope>[0];

test('source policy, actor, run and retrieval grants must intersect', () => {
    checkLanceScope(ctx, input);
    assert.throws(() => checkLanceScope(ctx, input, ['app_other']), /denied/);
    assert.throws(() => checkLanceScope(ctx, { ...input, connectionId: 'app_other' }), /denied/);
    assert.throws(() => checkLanceScope({ ...ctx, access: { ...ctx.access, sourceScope: { read: [], write: [] } } }, input), /denied/);
    const metadataOnly = { ...ctx, actor: { ...ctx.actor, scopes: ['connections:read'] } };
    checkLanceScope(metadataOnly, { ...input, operation: 'describe' });
    assert.throws(() => checkLanceScope(metadataOnly, input), /denied/);
    assert.throws(() => checkLanceScope(metadataOnly, { ...input, operation: 'compare_search' }), /denied/);
});

test('scoped web lease closes on success and discards a result if access is revoked during retrieval', async t => {
    const previous = process.env.DORY_APP_DATA_ROOT;
    const root = await realpath(await mkdtemp(join(tmpdir(), 'lance-agent-')));
    t.after(async () => {
        if (previous === undefined) delete process.env.DORY_APP_DATA_ROOT;
        else process.env.DORY_APP_DATA_ROOT = previous;
        await rm(root, { force: true, recursive: true });
    });
    process.env.DORY_APP_DATA_ROOT = root;
    await mkdir(join(root, 'samples'));
    const mount = [...(await discoverDirectories()).values()].find(item => item.label === 'samples')!;
    const source = {
        id: 'app_one',
        appId: 'dory.lancedb-studio',
        driverId: 'lancedb',
        organizationId: scope.organizationId,
        handle: mount.handle,
        grantId: 'grant',
        configVersion: 1,
    };
    let closed = 0;
    let revoke = false;
    let permitted = true;
    let session: unknown;
    const app = {
        loginId: 'mcp-session',
        admin: false,
        scope,
        db: { get: async () => source, directory: async () => source },
        resolveAccess: async () => (permitted ? access : null),
        host: {
            open: async ({ connection, fingerprint }: { connection: unknown; fingerprint: string }) =>
                (session = { connection, fingerprint, sessionId: 's', manifest: { id: source.appId }, methods: ['describeSnapshot', 'queryRows'], capabilities: ['data.scan'] }),
            session: async () => session,
            close: async () => {
                closed++;
            },
            call: async (_scope: unknown, _session: string, _request: string, call: { params: { method: string } }) => {
                if (call.params.method === 'describeSnapshot')
                    return { version: 2, latest: 2, total: 1, fields: [{ name: 'id', type: 'Int32', kind: 'scalar' }], indexes: [], versions: [], tags: [] };
                assert.equal(call.params.method, 'queryRows');
                if (revoke) permitted = false;
                return { rows: [{ rowId: '0', row: { id: 5 } }] };
            },
        },
    } as unknown as AppContext;
    const signal = new AbortController().signal;
    const result = await readServerLance(app, input, signal);
    assert.equal(result.data.rowCount, 1);
    assert.equal(closed, 1);
    revoke = true;
    await assert.rejects(readServerLance(app, input, signal), /FORBIDDEN/);
    assert.ok(closed >= 2);
});

test('Desktop replay is private, expiring and contains no parameters in its URL', async t => {
    const runtime = process.env.DORY_RUNTIME;
    process.env.DORY_RUNTIME = 'desktop';
    t.after(() => {
        if (runtime === undefined) delete process.env.DORY_RUNTIME;
        else process.env.DORY_RUNTIME = runtime;
    });
    const descriptors = ['connected', 'send'].map(key => [key, Object.getOwnPropertyDescriptor(process, key)] as const);
    t.after(() => {
        for (const [key, descriptor] of descriptors)
            if (descriptor) Object.defineProperty(process, key, descriptor);
            else Reflect.deleteProperty(process, key);
    });
    const saved: unknown[][] = [];
    const request = { ...input, operation: 'search', mode: 'fts', text: 'private query', textColumn: 'name' } as const;
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
    Object.defineProperty(process, 'send', {
        configurable: true,
        value: ({ id }: { id: string }) =>
            queueMicrotask(() =>
                process.emit(
                    'message',
                    { type: 'dory:lance-result', id, result: { data: { version: 7 }, replay: { table: 'samples', version: 7, text: request.text } } },
                    undefined,
                ),
            ),
    });
    const services = { db: { apps: { backend: { write: async (...args: unknown[]) => saved.push(args) } } } } as unknown as typeof ctx.services;
    const data = await executeLanceRead({ ...ctx, services }, request);
    assert.equal(saved.length, 1);
    assert.deepEqual(saved[0][0], { ...scope, appId: 'dory.lancedb-studio', connectionId: 'app_one' });
    assert.equal(saved[0][1], false);
    assert.deepEqual(saved[0][4], { ttlMs: 3600000 });
    assert.ok('replayUrl' in data);
    const url = new URL(String(data.replayUrl));
    assert.match(url.searchParams.get('path') ?? '', /^\/org\/app_one\/apps\/datasets\?replay=[a-f0-9-]{36}$/);
    assert.ok(!JSON.stringify(data).includes(request.text));
});

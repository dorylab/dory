import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { DBService } from '@dory/database';
import { organizationPermissionMap, organizationStatements } from '@dory/shared/types/organization';
import { resolveProjectSelection } from '@dory/shared/utils/work-project';
import type { OrganizationAccess } from '@/lib/server/authz/types';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

test('Work discovers authorized live plugins alongside native sources and rechecks manual and project selections', async t => {
    const runtime = process.env.DORY_RUNTIME;
    const descriptors = ['connected', 'send'].map(key => [key, Object.getOwnPropertyDescriptor(process, key)] as const);
    t.after(() => {
        if (runtime === undefined) delete process.env.DORY_RUNTIME;
        else process.env.DORY_RUNTIME = runtime;
        for (const [key, descriptor] of descriptors)
            if (descriptor) Object.defineProperty(process, key, descriptor);
            else Reflect.deleteProperty(process, key);
    });
    process.env.DORY_RUNTIME = 'desktop';
    const { listWorkSources } = await import('@/lib/server/work-sources');
    const access: OrganizationAccess = {
        organizationId: 'org',
        userId: 'user',
        organization: null,
        source: 'local',
        isMember: true,
        role: 'owner',
        sourceScope: null,
        permissions: organizationPermissionMap(organizationStatements),
    };
    let nativeCalls = 0;
    const db = {
        connections: {
            async list() {
                nativeCalls++;
                return [{ connection: { id: 'native', name: 'Sales', type: 'sqlite', database: 'main' } }];
            },
        },
    } as unknown as DBService;
    const plugin = { id: 'app_custom', name: 'Events', driverId: 'custom', appId: 'example.custom', revision: 'a'.repeat(64), writable: true };
    let installed = true;
    let pluginCalls = 0;
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
    Object.defineProperty(process, 'send', {
        configurable: true,
        value: ({ id, type, input, userId, organizationId }: { id: string; type: string; input: unknown; userId: string; organizationId: string }) => {
            pluginCalls++;
            assert.equal(type, 'dory:plugin-request');
            assert.equal(userId, access.userId);
            assert.equal(organizationId, access.organizationId);
            assert.deepEqual(input, { operation: 'list' });
            queueMicrotask(() => process.emit('message', { type: 'dory:plugin-result', id, result: installed ? [plugin] : [] }, undefined));
        },
    });
    const native = { id: 'native', name: 'Sales', type: 'sqlite', defaultDatabase: 'main' };
    const source = { id: plugin.id, name: plugin.name, type: plugin.driverId, plugin: true, defaultDatabase: null };
    assert.deepEqual(await listWorkSources(db, access), [native, source]);
    assert.deepEqual(await listWorkSources(db, access, []), []);
    assert.deepEqual(await listWorkSources(db, access, ['native']), [native]);
    assert.equal(pluginCalls, 1);
    const selection = resolveProjectSelection({ name: 'Project', instructions: '', connectionIds: [plugin.id], knowledgeModelIds: [], databasesByConnection: {} });
    assert.deepEqual(await listWorkSources(db, access, selection.connectionIds), [source]);
    assert.equal(nativeCalls, 2);
    assert.deepEqual(await listWorkSources(db, { ...access, sourceScope: { read: ['native'], write: [] } }), [native]);
    assert.deepEqual(await listWorkSources(db, { ...access, isMember: false }), []);
    installed = false;
    assert.deepEqual(await listWorkSources(db, access, [plugin.id]), []);
});

test('self-hosted Work opens short-lived plugin leases and rechecks access around driver calls', async t => {
    const { mkdtemp, mkdir, realpath, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { discoverDirectories } = await import('@/lib/server/apps/directory');
    const { serverPlugin } = await import('@/lib/server/apps/work-agent');
    const { pluginCall, pluginInfo } = await import('@dory/app-host/work-agent');
    const { manifestSchema } = await import('@getdory/app-protocol');
    const { readFile } = await import('node:fs/promises');
    const previous = process.env.DORY_APP_DATA_ROOT;
    const root = await realpath(await mkdtemp(join(tmpdir(), 'work-app-')));
    t.after(async () => {
        if (previous === undefined) delete process.env.DORY_APP_DATA_ROOT;
        else process.env.DORY_APP_DATA_ROOT = previous;
        await rm(root, { recursive: true, force: true });
    });
    process.env.DORY_APP_DATA_ROOT = root;
    await mkdir(join(root, 'notes'));
    const mount = [...(await discoverDirectories()).values()].find(item => item.label === 'notes')!;
    const fixture = JSON.parse(await readFile(new URL('../../../../tests/fixtures/apps/memory/dory.manifest.json', import.meta.url), 'utf8'));
    const method = 'workWrite_add';
    const driver = { ...fixture.driver, methods: [method], work: [{ method, description: 'add a note' }] };
    const manifest = manifestSchema.parse({ ...fixture, driver });
    const scope = { organizationId: 'org', userId: 'user' };
    const connection = { ...scope, id: 'app_notes', name: 'Notes', appId: manifest.id, driverId: driver.id, configVersion: 1, grantId: 'g', handle: mount.handle };
    const access = { ...scope, isMember: true, sourceScope: { read: [connection.id], write: [connection.id] }, permissions: organizationPermissionMap(organizationStatements) };
    let session: unknown;
    let closeCount = 0;
    const operations: boolean[] = [];
    let revoke = false;
    const app = {
        db: { get: async () => connection, directory: async () => connection, list: async () => [connection], directories: async () => [connection] },
        host: {
            list: async () => ({ installed: [{ manifest, enabled: true }] }),
            open: async ({ fingerprint }: { fingerprint: string }) =>
                (session = { sessionId: 's', connection, manifest, fingerprint, methods: driver.methods, capabilities: driver.capabilities }),
            session: async () => session,
            close: async () => {
                closeCount++;
            },
            call: async (_scope: unknown, _id: string, _request: string, _call: unknown, write: boolean) => {
                operations.push(write);
                if (revoke) access.sourceScope.read = [];
                return write ? { affected: 1 } : ['notes'];
            },
        },
        scope,
        loginId: 'work',
        admin: false,
        resolveAccess: async () => access,
    } as unknown as import('@/lib/server/apps/service').AppContext;
    const signal = new AbortController().signal;
    const info = pluginInfo(connection, manifest, true);
    assert.deepEqual(await serverPlugin(app, { operation: 'list' }, signal), [info]);
    const read = { operation: 'read' as const, connectionId: connection.id, call: pluginCall('listTables') };
    const write = { operation: 'write' as const, connectionId: connection.id, revision: info.revision, call: pluginCall(method, '{}', true) };
    assert.deepEqual(await serverPlugin(app, read, signal), { data: ['notes'] });
    assert.deepEqual(await serverPlugin(app, write, signal), { affected: 1 });
    assert.equal(closeCount, 2);
    access.sourceScope.write = [];
    await assert.rejects(serverPlugin(app, write, signal));
    revoke = true;
    await assert.rejects(serverPlugin(app, read, signal), /FORBIDDEN/);
    assert.deepEqual(operations, [false, true, false]);
    assert.ok(closeCount >= 3);
});

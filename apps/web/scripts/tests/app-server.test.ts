import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import type { AppHost, ServerSession } from '@dory/app-host/client';
import { isStudio, studioRead, studioChange } from '@dory/drivers/studio';
import {
    authorizeCall,
    callSchema,
    grantedDriverFeatures,
    manifestSchema,
    type AppSession,
    type AppSnapshot,
    type DirectoryOverview,
    type PluginConnection,
} from '@getdory/app-protocol';
import { PostgresAppsRepository } from '@dory/database/postgres/impl/apps';
import { PostgresOrganizationsRepository } from '@dory/database/postgres/impl/organization';
import type { PostgresDBClient } from '@dory/shared';

import migrations from '../../../../packages/database/src/pglite/migrations.json' with { type: 'json' };
import { discoverDirectories, resolveDirectory } from '../../lib/server/apps/directory';
import { isSameOrigin, requests } from '../../lib/server/apps/requests';
import { handleAppRequest, type AppContext } from '../../lib/server/apps/service';
import { handleAppUpload } from '../../lib/server/apps/imports';
import { isPlatformAdmin } from '../../lib/server/platform-admin';

test('Work Studio changes stay private and are bound to a single record', () => {
    const source = { connectionId: 'app_test', driver: 'mongodb', table: 'dory_work.orders' };
    const update = { ...source, operation: 'update', version: 'a'.repeat(64), id: 'D1001', values: { status: 'paid' } };
    assert.ok(studioChange.safeParse(update).success);
    const method = 'workWrite_update';
    const call = { method: 'invoke', params: { method, args: {} } };
    const features = { methods: [method], capabilities: [] };
    assert.throws(() => authorizeCall(features, call), /FORBIDDEN/);
    assert.deepEqual(authorizeCall(features, call, false, true), call);
    assert.equal(studioChange.safeParse({ ...update, version: undefined }).success, false);
    assert.equal(isStudio({ appId: 'local.mongodb-studio', driverId: 'mongodb' }), false);
    assert.equal(callSchema.safeParse({ method: 'approvedStudioChange', params: update }).success, false);
    for (const request of Object.values(requests)) assert.equal(request.safeParse({ action: 'approvedStudioChange', input: update }).success, false);
    for (const input of [
        { ...update, id: undefined },
        { ...update, values: { _id: 'D1002' } },
        { ...update, values: { $unset: 'status' } },
        { ...update, filter: {} },
        { ...update, table: 'admin.users' },
        { ...update, driver: 'elasticsearch', id: '../_bulk' },
        { ...update, driver: 'lancedb', id: '1' },
        { ...update, driver: 'lancedb', id: '1 OR true', version: 2 },
    ])
        assert.equal(studioChange.safeParse(input).success, false);
    for (const options of [{ limit: 21 }, { filter: { $where: 'true' } }, { filter: { amount: { $gt: 1 } } }, { sql: 'select 1' }]) {
        assert.equal(studioRead.safeParse({ ...source, operation: 'query', ...options }).success, false);
    }
});

const appId = 'dory.sample';
const manifest = manifestSchema.parse({
    schemaVersion: 2,
    apiVersion: 1,
    type: 'datasource',
    id: appId,
    name: 'Sample app',
    publisher: 'dory',
    version: '1.0.0',
    driver: {
        id: 'sample',
        name: 'Sample',
        entry: 'driver/index.cjs',
        fields: [{ key: 'directory', kind: 'directory', required: true }],
        capabilities: ['catalog.list'],
        methods: [],
    },
    ui: { root: 'frontend/out', entry: '/' },
    workspace: {
        mode: 'composed',
        defaultView: 'items',
        views: [
            { id: 'items', title: 'Items', path: '/items/' },
            { id: 'sql', builtin: 'dory.sql-console' },
        ],
    },
});

function restore(name: string, value: string | undefined) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

test('only verified email or explicit ID permits platform management and app routes reject foreign origins and arbitrary paths', () => {
    const previous = { ids: process.env.DORY_PLATFORM_ADMIN_IDS, emails: process.env.DORY_PLATFORM_ADMIN_EMAILS, origin: process.env.BETTER_AUTH_URL };
    try {
        process.env.DORY_PLATFORM_ADMIN_EMAILS = ' admin@Dory.Example ';
        process.env.DORY_PLATFORM_ADMIN_IDS = 'platform';
        const user = { id: 'user', email: 'admin@dory.example', emailVerified: false };
        assert.equal(isPlatformAdmin({ user }), false);
        assert.equal(isPlatformAdmin({ user: { ...user, emailVerified: true } }), true);
        assert.equal(isPlatformAdmin({ user: { ...user, id: 'platform' } }), true);
        assert.equal(isPlatformAdmin({ user: { ...user, id: 'platform', isAnonymous: true } }), false);
        process.env.BETTER_AUTH_URL = 'https://dory.example';
        const request = (origin: string, site = 'same-origin') => new Request('http://localhost:3000/api/apps', { headers: { origin, 'sec-fetch-site': site } });
        assert.equal(isSameOrigin(request('https://dory.example')), true);
        assert.equal(isSameOrigin(request('https://foreign.example')), false);
        assert.equal(isSameOrigin(request('null')), false);
        assert.equal(isSameOrigin(request('https://dory.example', 'cross-site')), false);
        assert.equal(requests.connections.safeParse({ action: 'testConnection', appId, handle: '../../etc' }).success, false);
        const save = { action: 'saveConnection', input: { appId, name: 'Sample', handle: 'a'.repeat(64), tags: 'blue', environment: 'dev' } };
        assert.equal(requests.connections.safeParse(save).success, true);
        assert.equal(requests.connections.safeParse({ ...save, input: { ...save.input, tags: 'invalid' } }).success, false);
        assert.equal(requests.imports.safeParse({ action: 'startImport', kind: 'folder', path: '/home/app' }).success, false);
        assert.equal(requests.imports.safeParse({ action: 'approveImport', token: randomUUID() }).success, false);
        assert.equal(requests.imports.safeParse({ action: 'setNativeTrust', enabled: 'true' }).success, false);
        assert.equal(requests.manage.safeParse({ action: 'rollback', appId, nativeApproved: true }).success, true);
        assert.equal(requests.manage.safeParse({ action: 'install', appId, nativeApproved: true }).success, false);
        assert.equal(requests.sessions.safeParse({ action: 'open', id: 'app_1', organizationId: 'other' }).success, false);
        assert.equal(requests.state.safeParse({ action: 'setState', sessionId: '1', viewId: 'items', state: { data: 'x'.repeat(65536) } }).success, false);
    } finally {
        restore('DORY_PLATFORM_ADMIN_EMAILS', previous.emails);
        restore('DORY_PLATFORM_ADMIN_IDS', previous.ids);
        restore('BETTER_AUTH_URL', previous.origin);
    }
});

test('managed directories reject aliases, nesting and overlap with host installation storage', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dory-mount-')));
    try {
        await mkdir(join(root, 'a'));
        await mkdir(join(root, 'b'));
        await symlink(join(root, 'a'), join(root, 'alias'));
        await symlink(join(root, 'a'), join(root, 'b', 'nested'));
        const mounted = await discoverDirectories(root, join(root, '..', 'host'));
        assert.equal((await discoverDirectories(root, join(root, 'host'))).size, 0);
        assert.deepEqual([...mounted.values()].map(item => item.label).sort(), ['a', 'b']);
        const handle = [...mounted.values()].find(item => item.label === 'b')!.handle;
        await assert.rejects(resolveDirectory(handle, true, mounted), /INVALID_DIRECTORY/);
        await assert.rejects(resolveDirectory('a', true, mounted), /INVALID_DIRECTORY/);
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test('server connections follow source permissions, isolate view state and revoke access on directory transfer', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dory-grant-')));
    const previous = process.env.DORY_APP_DATA_ROOT;
    process.env.DORY_APP_DATA_ROOT = root;
    // The optional PostgreSQL URL must target a fresh disposable test database.
    const pg = process.env.DORY_TEST_APPS_DATABASE ? new Pool({ connectionString: process.env.DORY_TEST_APPS_DATABASE }) : null;
    const local = pg ? null : await PGlite.create();
    try {
        await mkdir(join(root, 'items'));
        if (pg) await migrate(drizzlePg(pg), { migrationsFolder: '../../packages/database/src/postgres/migrations' });
        else for (const migration of migrations) await local!.exec(migration.sql.join('\n'));
        const seed = `
            INSERT INTO "user"(id,name,email,email_verified) VALUES ('owner','Owner','owner@example.test',true),('member','Member','member@example.test',true);
            INSERT INTO organizations(id,name,owner_user_id) VALUES ('a','A','owner'),('b','B','owner');
            INSERT INTO members(id,organization_id,user_id,role) VALUES ('1','a','owner','owner'),('2','a','member','member'),('3','b','owner','owner');
        `;
        if (pg) await pg.query(seed);
        else await local!.exec(seed);
        const database = (pg ? drizzlePg(pg) : drizzle(local!)) as unknown as PostgresDBClient;
        const db = new PostgresAppsRepository(database);
        const orgs = new PostgresOrganizationsRepository();
        await orgs.init(database);
        let session: ServerSession | null = null;
        let calls = 0;
        const unexpected = async () => {
            throw new Error('Unexpected host invocation');
        };
        const host: AppHost = {
            async list() {
                return { installed: [{ manifest, enabled: true }], platform: 'linux', arch: 'x64' };
            },
            async open({ connection, fingerprint }) {
                session = { sessionId: 's', manifest, origin: '/dory-app/sample', capabilities: ['catalog.list'], methods: [], connection, fingerprint };
                return session;
            },
            async session() {
                if (!session) throw new Error('SESSION_CLOSED');
                return session;
            },
            async close() {
                session = null;
            },
            async revoke({ connectionId }) {
                if (session?.connection.id === connectionId) session = null;
            },
            async test({ directory }) {
                assert.equal(directory, join(root, 'items'));
            },
            async call() {
                calls++;
                return ['items'];
            },
            approvedStudioChange: unexpected,
            manage: unexpected,
            startImport: unexpected,
            importChunk: unexpected,
            prepareImport: unexpected,
            approveImport: unexpected,
            cancelImport: unexpected,
            setNativeTrust: unexpected,
            probe: unexpected,
            catalog: unexpected,
            catalogSnapshot: unexpected,
            catalogScreenshot: unexpected,
            catalogMedia: unexpected,
            cancel: unexpected,
            asset: unexpected,
        };
        const owner: AppContext = { db, host, scope: { organizationId: 'a', userId: 'owner' }, admin: false, loginId: 'session-a', resolveAccess: orgs.resolveAccess.bind(orgs) };
        const admin = { ...owner, admin: true, scope: { ...owner.scope, userId: 'platform' } };
        const member = { ...owner, scope: { ...owner.scope, userId: 'member' } };
        const list = (ctx: AppContext) => handleAppRequest(ctx, { action: 'list' }) as Promise<AppSnapshot>;
        await assert.rejects(handleAppRequest(owner, { action: 'install', appId }), /FORBIDDEN/);
        const probe = { token: randomUUID(), appId, version: manifest.version, paths: ['/'], apiVersion: manifest.apiVersion };
        const actions: string[] = [];
        const localDeveloper = { ...member, localDevelopment: true };
        const installer: AppContext = {
            ...localDeveloper,
            host: {
                ...host,
                async list(actor) {
                    assert.equal(actor, member.scope.userId);
                    return { installed: [], platform: 'darwin', arch: 'arm64', probe, nativeTrust: true };
                },
                async manage(action, id, actor) {
                    assert.deepEqual([id, actor], [appId, member.scope.userId]);
                    actions.push(action);
                },
                async probe(actor, token, success) {
                    assert.deepEqual([actor, token, success], [member.scope.userId, probe.token, true]);
                },
            },
        };
        const snapshot = await list(installer);
        assert.equal(snapshot.capabilities?.canManageApps, true);
        assert.equal(snapshot.capabilities?.canManageDirectories, true);
        assert.equal((await list(member)).capabilities?.canManageDirectories, false);
        assert.equal(snapshot.nativeTrust, true);
        assert.deepEqual(snapshot.probe, probe);
        await handleAppRequest(installer, { action: 'install', appId });
        await handleAppRequest(installer, { action: 'probe', token: probe.token, success: true });
        await assert.rejects(handleAppRequest({ ...installer, resolveAccess: async () => null }, { action: 'install', appId }), /FORBIDDEN/);
        await assert.rejects(handleAppRequest({ ...localDeveloper, resolveAccess: async () => null }, { action: 'admin' }), /FORBIDDEN/);
        const operations = ['update', 'enable', 'disable', 'uninstall', 'rollback', 'cancel'];
        for (const action of operations) {
            const request = requests.manage.parse({ action, appId });
            await assert.rejects(handleAppRequest(member, request), /FORBIDDEN/);
            await handleAppRequest(installer, request);
        }
        assert.deepEqual(actions, ['install', ...operations]);
        const gallery = { appId, sha256: 'a'.repeat(64), index: 1, url: 'https://example.org/a.png' };
        const catalogContext = {
            ...owner,
            host: {
                ...host,
                catalogSnapshot: async (mode: string) => {
                    assert.equal(mode, 'cached');
                    return null;
                },
                catalogMedia: async (revision?: number, force?: boolean) => {
                    assert.equal(revision, 4);
                    assert.equal(force, true);
                    return [];
                },
                catalogScreenshot: async (input: typeof gallery) => {
                    assert.deepEqual(input, gallery);
                    return 'image';
                },
            },
        };
        const catalog = (body: unknown) => handleAppRequest(catalogContext, requests.catalog.parse(body));
        assert.equal(await catalog({ action: 'catalogSnapshot', mode: 'cached' }), null);
        assert.deepEqual(await catalog({ action: 'catalogMedia', revision: 4, force: true }), []);
        assert.equal(await catalog({ action: 'catalogScreenshot', input: gallery }), 'image');
        assert.equal(requests.catalog.safeParse({ action: 'catalogScreenshot', input: { ...gallery, index: -1 } }).success, false);
        const token = randomUUID();
        for (const actor of [owner, member]) {
            await assert.rejects(handleAppRequest(actor, { action: 'startImport', kind: 'folder' }), /FORBIDDEN/);
            await assert.rejects(handleAppRequest(actor, { action: 'prepareImport', token }), /FORBIDDEN/);
            await assert.rejects(handleAppRequest(actor, { action: 'approveImport', token, nativeApproved: true }), /FORBIDDEN/);
            await assert.rejects(handleAppRequest(actor, { action: 'cancelImport', token }), /FORBIDDEN/);
            await assert.rejects(handleAppRequest(actor, { action: 'setNativeTrust', enabled: true }), /FORBIDDEN/);
            await assert.rejects(handleAppUpload(actor, Buffer.alloc(0)), /FORBIDDEN/);
        }
        const importScope = { ...installer.scope, loginId: createHash('sha256').update(installer.loginId).digest('hex') };
        const writesReceived: string[] = [];
        const uploading: AppContext = {
            ...installer,
            host: {
                ...host,
                async startImport(kind, actor) {
                    assert.equal(kind, 'folder');
                    assert.deepEqual(actor, importScope);
                    return token;
                },
                async importChunk(id, path, offset, bytes, actor) {
                    assert.equal(id, token);
                    assert.deepEqual(actor, importScope);
                    writesReceived.push([path, offset, Buffer.from(bytes).toString()].join(':'));
                },
                async approveImport(id, nativeApproved, actor) {
                    assert.equal(id, token);
                    assert.equal(nativeApproved, true);
                    assert.deepEqual(actor, importScope);
                },
            },
        };
        assert.equal(await handleAppRequest(uploading, { action: 'startImport', kind: 'folder' }), token);
        const packet = (path: string, payload: string) =>
            Buffer.from(
                JSON.stringify({
                    token,
                    parts: [
                        { path: 'dory.manifest.json', offset: 0, bytes: 2 },
                        { path, offset: 0, bytes: 1 },
                    ],
                }) +
                    '\n' +
                    payload,
            );
        for (const path of ['frontend/out/../secret', '/tmp/index.html', 'driver/.env', 'src/index.js']) {
            await assert.rejects(handleAppUpload(uploading, packet(path, '{}!')), /INVALID_REQUEST/);
        }
        await assert.rejects(handleAppUpload(uploading, packet('frontend/out/index.html', '{}')), /INVALID_REQUEST/);
        assert.equal(writesReceived.length, 0);
        await assert.rejects(handleAppUpload({ ...uploading, resolveAccess: async () => null }, packet('frontend/out/index.html', '{}!')), /FORBIDDEN/);
        await handleAppUpload(uploading, packet('frontend/out/index.html', '{}!'));
        assert.deepEqual(writesReceived, ['dory.manifest.json:0:{}', 'frontend/out/index.html:0:!']);
        await handleAppRequest(uploading, { action: 'approveImport', token, nativeApproved: true });
        await assert.rejects(handleAppRequest(owner, { action: 'admin' }), /FORBIDDEN/);
        const { directories } = (await handleAppRequest(localDeveloper, { action: 'admin' })) as DirectoryOverview;
        const { handle } = directories[0];
        assert.ok(!JSON.stringify(directories).includes(root));
        const grant = { action: 'assign' as const, appId, handle, organizationId: 'a', label: 'Inventory', version: 0 };
        await assert.rejects(handleAppRequest(member, grant), /FORBIDDEN/);
        const writes = await Promise.allSettled([handleAppRequest(localDeveloper, grant), handleAppRequest(localDeveloper, grant)]);
        assert.equal(writes.filter(write => write.status === 'fulfilled').length, 1);
        const conflict = writes.find(write => write.status === 'rejected');
        assert.match(String(conflict?.reason), /CONFLICT/);
        const input = { name: 'Inventory', appId, handle, environment: 'prod' as const, tags: 'blue' as const };
        const connection = (await handleAppRequest(owner, { action: 'saveConnection', input })) as PluginConnection;
        const id = connection.id;
        assert.equal(connection.tags, 'blue');
        assert.equal((await list(owner)).connections[0].tags, 'blue');
        assert.equal((await list(owner)).connections[0].environment, 'prod');
        assert.equal((await list(member)).connections.length, 0);
        assert.equal((await list(localDeveloper)).connections.length, 0);
        await assert.rejects(handleAppRequest(localDeveloper, { action: 'open', id }), /FORBIDDEN/);
        assert.equal((await list(admin)).connections.length, 0);
        await assert.rejects(handleAppRequest(admin, { action: 'open', id }), /FORBIDDEN/);
        await assert.rejects(handleAppRequest(member, { action: 'testConnection', appId, handle }), /FORBIDDEN/);
        await assert.rejects(handleAppRequest(member, { action: 'preview', organizationId: 'b' }), /FORBIDDEN/);
        await orgs.changeSourceAccess('a', 'owner', { action: 'createTag', name: 'Permitted' });
        const [tag] = (await orgs.sourceDirectory('a')).tags;
        await orgs.changeSourceAccess('a', 'owner', { action: 'assignTags', connectionId: id, tagIds: [tag.id] });
        await orgs.changeSourceAccess('a', 'owner', {
            action: 'policy',
            role: 'member',
            policy: { mode: 'rules', rules: [{ level: 'read', connectionIds: [], environments: ['prod'], tagIds: [tag.id] }] },
        });
        const [shared] = (await list(member)).connections;
        assert.equal(shared.id, id);
        assert.equal(shared.directory, undefined);
        await assert.rejects(handleAppRequest(member, { action: 'saveConnection', input: { ...input, id } }), /FORBIDDEN/);
        await handleAppRequest(member, { action: 'open', id });
        const read = { action: 'call' as const, sessionId: 's', requestId: 'r', call: { method: 'listTables' as const, params: {} } };
        await assert.rejects(handleAppRequest({ ...member, loginId: 'session-b' }, read), /SESSION_CLOSED/);
        assert.equal(session, null);
        await handleAppRequest(member, { action: 'open', id });
        assert.deepEqual(await handleAppRequest(member, read), ['items']);
        await assert.rejects(handleAppRequest(member, { ...read, call: { method: 'invoke', params: { method: 'hidden', args: {} } } }), /FORBIDDEN/);
        await assert.rejects(handleAppRequest(member, { action: 'getState', sessionId: 's', viewId: 'sql' }), /FORBIDDEN/);
        await handleAppRequest(member, { action: 'setState', sessionId: 's', viewId: 'items', state: { offset: 50 } });
        const state = { action: 'getState' as const, sessionId: 's', viewId: 'items' };
        assert.deepEqual(await handleAppRequest(member, state), { offset: 50 });
        await orgs.changeSourceAccess('a', 'owner', { action: 'assignTags', connectionId: id, tagIds: [] });
        await assert.rejects(handleAppRequest(member, read), /FORBIDDEN/);
        assert.equal(calls, 1);
        assert.equal(session, null);
        await handleAppRequest(owner, { action: 'open', id });
        assert.deepEqual(await handleAppRequest(owner, state), {});
        await handleAppRequest(admin, { ...grant, version: 1, label: 'Renamed' });
        assert.deepEqual(await handleAppRequest(owner, read), ['items']);
        await handleAppRequest(admin, { ...grant, version: 2, organizationId: 'b' });
        assert.equal(session, null);
        assert.equal((await list(owner)).connections[0].available, false);
        const runtime = process.env.DORY_RUNTIME;
        try {
            process.env.DORY_RUNTIME = 'docker';
            assert.equal((await list(owner)).capabilities?.canManageApps, true);
            assert.equal((await list(member)).capabilities?.canManageApps, false);
            const overview = (await handleAppRequest(owner, { action: 'admin' })) as DirectoryOverview;
            assert.deepEqual(
                overview.organizations.map(org => org.id),
                ['a'],
            );
            assert.ok(!overview.directories.some(row => row.handle === handle));
            await assert.rejects(handleAppRequest(owner, { ...grant, version: 3 }), /FORBIDDEN/);
            await assert.rejects(handleAppRequest(owner, { ...grant, version: 3, organizationId: null }), /FORBIDDEN/);
            const other = { ...owner, scope: { ...owner.scope, organizationId: 'b' } };
            await assert.rejects(handleAppRequest(other, { ...grant, version: 3 }), /FORBIDDEN/);
            await handleAppRequest(other, { ...grant, version: 3, organizationId: 'b', label: 'Renamed' });
        } finally {
            if (runtime === undefined) delete process.env.DORY_RUNTIME;
            else process.env.DORY_RUNTIME = runtime;
        }
        await handleAppRequest(admin, { ...grant, version: 4 });
        await assert.rejects(handleAppRequest(owner, { action: 'open', id }), /INVALID_DIRECTORY/);
        const rebound = (await handleAppRequest(owner, { action: 'saveConnection', input: { ...input, id, environment: 'staging', tags: null } })) as PluginConnection;
        assert.equal(rebound.id, id);
        assert.equal(rebound.configVersion, 2);
        assert.equal(rebound.tags, null);
        assert.equal((await list(owner)).connections[0].environment, 'staging');
        assert.equal((await list(owner)).connections[0].tags, null);
        await handleAppRequest(owner, { action: 'open', id });
        await handleAppRequest(owner, { action: 'removeConnection', id });
        assert.equal(session, null);
        assert.deepEqual(await db.list('a'), []);
        assert.equal(manifest.type, 'datasource');
        // A team-specific mount is available directly in New Data Source. Testing does not claim it.
        const scopedPath = join(root, '.teams', 'a', 'team-data');
        await mkdir(scopedPath, { recursive: true });
        const scopedOwner = { ...owner, host: { ...host, test: async ({ directory }: Parameters<AppHost['test']>[0]) => assert.equal(directory, scopedPath) } };
        const otherTeam = { ...owner, scope: { ...owner.scope, organizationId: 'b' } };
        const options = { action: 'list' as const, appId };
        const mounts = (await handleAppRequest(owner, options)) as { handle: string; label: string }[];
        const selected = mounts.find(item => item.label === 'team-data')!;
        assert.ok(selected);
        assert.ok(!JSON.stringify(mounts).includes(root));
        assert.deepEqual(await handleAppRequest(otherTeam, options), []);
        const check = { action: 'testConnection' as const, handle: selected.handle, appId };
        await handleAppRequest(scopedOwner, check);
        assert.equal(await db.directory('a', selected.handle), undefined);
        await assert.rejects(handleAppRequest(otherTeam, check), /FORBIDDEN/);
        await assert.rejects(handleAppRequest(member, check), /FORBIDDEN/);
        const localSave = { action: 'saveConnection' as const, input: { appId, name: 'Team database', handle: selected.handle } };
        const localConnection = (await handleAppRequest(scopedOwner, localSave)) as PluginConnection;
        assert.equal(localConnection.directory?.handle, selected.handle);
        assert.equal((await db.directory('a', selected.handle))?.organizationId, 'a');
        await assert.rejects(handleAppRequest(otherTeam, localSave), /FORBIDDEN/);
        await handleAppRequest(owner, { action: 'open', id: localConnection.id });
        await handleAppRequest(owner, { action: 'removeConnection', id: localConnection.id });

        const managedManifest = manifestSchema.parse({
            ...manifest,
            apiVersion: 2,
            driver: { ...manifest.driver, fields: [{ key: 'uri', kind: 'password', label: 'URI', required: true }] },
        });
        host.list = async () => ({ installed: [{ manifest: managedManifest, enabled: true }], platform: 'linux', arch: 'x64' });
        const secret = randomUUID();
        const remote = { uri: secret };
        host.test = async input => {
            assert.deepEqual(input.remote, remote);
        };
        const prev = process.env.DS_SECRET_KEY;
        try {
            process.env.DS_SECRET_KEY = createHash('sha256').update(randomUUID()).digest('base64');
            const create = { action: 'assignRemote' as const, appId, organizationId: 'a', version: 0, label: 'Test', remote };
            await assert.rejects(handleAppRequest(owner, create), /FORBIDDEN/);
            const testSource = { action: 'testRemote' as const, appId, organizationId: 'a', remote };
            await assert.rejects(handleAppRequest(member, testSource), /FORBIDDEN/);
            await handleAppRequest(localDeveloper, testSource);
            await handleAppRequest(localDeveloper, create);
            const [resource] = (await db.directories('a')).filter(d => d.handle.startsWith('remote:'));
            const ref = resource.handle;
            assert.ok(!JSON.stringify(await handleAppRequest(admin, { action: 'admin' })).includes(secret));
            assert.ok(!(await db.remoteCredential('a', ref, appId, resource.grantId))?.includes(secret));
            assert.equal(await db.remoteCredential('b', ref, appId, resource.grantId), undefined);
            const saved = (await handleAppRequest(owner, { action: 'saveConnection', input: { ...input, handle: ref } })) as PluginConnection;
            assert.ok(!JSON.stringify(await handleAppRequest(owner, { action: 'open', id: saved.id })).includes(secret));
            const network = { tls: { caCertificateContent: randomUUID() } };
            await assert.rejects(handleAppRequest(admin, { ...create, network }), /INVALID_REQUEST/);
            const httpManifest = manifestSchema.parse({
                ...manifest,
                apiVersion: 2,
                driver: { ...manifest.driver, httpEndpoint: 'uri', fields: [{ key: 'uri', kind: 'text', label: 'Endpoint', required: true }] },
            });
            host.list = async () => ({ installed: [{ manifest: httpManifest, enabled: true }], platform: 'linux', arch: 'x64' });
            host.test = async request => {
                assert.deepEqual(request.remote, remote);
                assert.deepEqual(request.network, network);
            };
            const open = host.open;
            const checkNetwork: AppHost['open'] = async request => {
                assert.deepEqual(request.network, network);
                return open(request);
            };
            host.open = checkNetwork;
            const directTest = requests.connections.parse({ action: 'testConnection', appId, fields: remote, network });
            await assert.rejects(handleAppRequest(member, directTest), /FORBIDDEN/);
            await handleAppRequest(owner, directTest);
            const directSave = requests.connections.parse({ action: 'saveConnection', input: { appId, name: 'Direct', fields: remote, network } });
            await assert.rejects(handleAppRequest(member, directSave), /FORBIDDEN/);
            const direct = (await handleAppRequest(owner, directSave)) as PluginConnection;
            const persisted = await db.get('a', direct.id);
            assert.equal(persisted.handle, null);
            assert.ok(persisted.remoteSecret);
            assert.ok(!JSON.stringify([direct, persisted, await list(owner)]).includes(secret));
            assert.ok(!JSON.stringify(persisted).includes(network.tls.caCertificateContent));
            assert.equal(await db.get('b', direct.id), undefined);
            const rename = requests.connections.parse({
                action: 'saveConnection',
                input: { appId, name: 'Direct 2', id: direct.id, metadataOnly: true, configVersion: direct.configVersion },
            });
            await handleAppRequest(owner, rename);
            await assert.rejects(handleAppRequest(owner, rename), /CONFLICT/);
            assert.equal((await db.get('a', direct.id)).remoteSecret, persisted.remoteSecret);
            await handleAppRequest(owner, { action: 'open', id: direct.id });
            await handleAppRequest(owner, { action: 'removeConnection', id: direct.id });
            assert.equal(await db.get('a', direct.id), undefined);
            const updated = { ...create, handle: ref, version: 1, network };
            assert.ok(requests.directories.safeParse(updated).success);
            host.open = open;
            await handleAppRequest(owner, { action: 'open', id: saved.id });
            host.open = checkNetwork;
            await handleAppRequest(localDeveloper, updated);
            assert.equal(session, null);
            const openedRemote = await handleAppRequest(owner, { action: 'open', id: saved.id });
            assert.ok(!JSON.stringify(openedRemote).includes(network.tls.caCertificateContent));
            const legacyCopy = (await handleAppRequest(owner, { action: 'saveConnection', input: { ...input, handle: ref } })) as PluginConnection;
            const converted = (await handleAppRequest(owner, {
                action: 'saveConnection',
                input: { appId, id: legacyCopy.id, name: 'Converted', fields: remote, network },
            })) as PluginConnection;
            assert.equal((await db.get('a', converted.id)).handle, null);
            assert.equal((await db.get('a', saved.id)).handle, ref);
            host.open = open;
            await handleAppRequest(localDeveloper, { ...create, handle: ref, organizationId: null, version: 2, remote: undefined });
            assert.equal(session, null);
            await assert.rejects(handleAppRequest(owner, { action: 'open', id: saved.id }), /INVALID_DIRECTORY/);
            await handleAppRequest(owner, { action: 'open', id: converted.id });
            await handleAppRequest(owner, { action: 'removeConnection', id: converted.id });
        } finally {
            restore('DS_SECRET_KEY', prev);
        }

        const remoteId = 'local.remote-example';
        assert.ok(manifest.type === 'datasource');
        const remoteManifest = manifestSchema.parse({
            ...manifest,
            id: remoteId,
            driver: { ...manifest.driver, fields: [{ key: 'remote', kind: 'remote', required: true }], capabilities: ['catalog.list', 'sql.execute', 'sql.write'] },
        });
        assert.ok(remoteManifest.type === 'datasource');
        const remoteHost: AppHost = {
            ...host,
            async list() {
                return { installed: [{ manifest: remoteManifest, enabled: true }], platform: 'linux', arch: 'x64' };
            },
            async test({ directory, organizationId, appId }) {
                assert.equal(organizationId, 'a');
                assert.equal(appId, remoteId);
                assert.ok(directory && typeof directory !== 'string');
                assert.equal(directory.password, 'private-password');
            },
            async open(input) {
                assert.ok(input.directory && typeof input.directory !== 'string');
                assert.equal(input.directory.password, 'private-password');
                const base = await host.open(input);
                session = {
                    ...base,
                    ...grantedDriverFeatures(remoteManifest.driver, input.sqlRead, input.sqlWrite),
                    manifest: remoteManifest,
                    page: input.page,
                    fingerprint: input.fingerprint,
                };
                return session;
            },
        };
        const ctx = { ...owner, host: remoteHost };
        const previousKey = process.env.DS_SECRET_KEY;
        try {
            process.env.DS_SECRET_KEY = Buffer.alloc(32, 1).toString('base64');
            const location = { endpoint: 'https://example.test', username: 'test', database: 'default' };
            const draft = { name: 'Remote', appId: remoteId, remote: { ...location, password: 'private-password' } };
            const record = (await handleAppRequest(ctx, { action: 'saveConnection', input: draft })) as PluginConnection;
            assert.deepEqual(record.remote, location);
            assert.doesNotMatch(JSON.stringify(await db.get('a', record.id)), /private-password/);
            assert.doesNotMatch(JSON.stringify(await list(ctx)), /remoteSecret|private-password/);
            assert.equal(await db.get('b', record.id), undefined);
            const openConsole = { action: 'open' as const, id: record.id, viewId: 'dory.sql-console' };
            const query = { ...read, call: { method: 'executeSql' as const, params: { sql: 'SELECT 1', limit: 1000 } } };
            const remoteMember = { ...member, host: remoteHost };
            await handleAppRequest(ctx, { ...openConsole, viewId: 'items' });
            await assert.rejects(handleAppRequest(ctx, query), /FORBIDDEN/);
            await assert.rejects(handleAppRequest(remoteMember, openConsole), /FORBIDDEN/);
            const setGrant = (level: 'read' | 'write') =>
                orgs.changeSourceAccess('a', 'owner', {
                    action: 'policy',
                    role: 'member',
                    policy: { mode: 'rules', rules: [{ level, connectionIds: [record.id], environments: [], tagIds: [] }] },
                });
            await setGrant('write');
            const writable = (await handleAppRequest(remoteMember, openConsole)) as AppSession;
            assert.ok(writable.capabilities.includes('sql.write'));
            await setGrant('read');
            await assert.rejects(handleAppRequest(remoteMember, query), /SESSION_CLOSED/);
            const limited = (await handleAppRequest(remoteMember, openConsole)) as AppSession;
            assert.ok(limited.capabilities.includes('sql.execute'));
            assert.ok(!limited.capabilities.includes('sql.write'));
            await handleAppRequest(remoteMember, query);
            await handleAppRequest(ctx, { action: 'testConnection', appId: remoteId, id: record.id, handle: location });
            await assert.rejects(
                handleAppRequest(ctx, { action: 'testConnection', appId: remoteId, id: record.id, handle: { ...location, endpoint: 'https://different.example' } }),
                /CREDENTIALS_UNAVAILABLE/,
            );
            await assert.rejects(handleAppRequest({ ...member, host: remoteHost }, { action: 'testConnection', appId: remoteId, id: record.id, handle: location }), /FORBIDDEN/);
            const renamed = (await handleAppRequest(ctx, { action: 'saveConnection', input: { ...draft, name: 'Renamed', id: record.id, remote: location } })) as PluginConnection;
            assert.equal(renamed.configVersion, 2);
            assert.equal(session, null);
            await handleAppRequest(ctx, { action: 'removeConnection', id: record.id });
        } finally {
            restore('DS_SECRET_KEY', previousKey);
        }
    } finally {
        restore('DORY_APP_DATA_ROOT', previous);
        await pg?.end();
        await local?.close();
        await rm(root, { recursive: true, force: true });
    }
});

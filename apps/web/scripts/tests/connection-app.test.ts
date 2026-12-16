import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { drizzle as pgDrizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { manifestSchema, type AppSession, type ConnectionCall, type ConnectionAppView, type AppPage, type AppBuckets } from '@getdory/app-protocol';
import { PostgresAppsRepository } from '@dory/database/postgres/impl/apps';
import { PostgresConnectionsRepository } from '@dory/database/postgres/impl/connections';
import type { PostgresDBClient } from '@dory/shared';
import { getOrganizationPermissionMap } from '@dory/shared/types/organization';
import migrations from '../../../../packages/database/src/pglite/migrations.json' with { type: 'json' };
import { fixture, start } from '../../../../packages/drivers/scripts/tests/connection-app-fixture';
import manifestJson from '../../../../tests/fixtures/apps/extension/dory.manifest.json';
import { backendExtension, handleExtension } from '../../lib/server/apps/extensions';

test('signed extensions share only authorized bindings and keep personal state across reinstall', async t => {
    const pg = process.env.DORY_TEST_EXTENSION_DATABASE ? new Pool({ connectionString: process.env.DORY_TEST_EXTENSION_DATABASE }) : null;
    const local = pg ? null : await PGlite.create();
    t.after(async () => {
        await pg?.end();
        await local?.close();
    });
    if (pg) await migrate(pgDrizzle(pg), { migrationsFolder: '../../packages/database/src/postgres/migrations' });
    else for (const migration of migrations) await local!.exec(migration.sql.join('\n'));
    const seed = `
    INSERT INTO "user"(id,name,email,email_verified) VALUES ('owner','Owner','a@example.test',true),('reader','Reader','b@example.test',true);
    INSERT INTO organizations(id,name,owner_user_id) VALUES ('a','A','owner'),('b','B','owner');
    INSERT INTO connections(id,organization_id,name,type,engine,updated_at) VALUES ('c1','a','One','duckdb','duckdb',now()),('c2','a','Two','duckdb','duckdb',now()),('c3','b','Three','duckdb','duckdb',now()),('c4','a','Four','mysql','mysql',now()),('c5','device-only','Five','duckdb','duckdb',now());
    `;
    if (pg) await pg.query(seed);
    else await local!.exec(seed);
    const database = (pg ? pgDrizzle(pg) : drizzle(local!)) as unknown as PostgresDBClient;
    const apps = new PostgresAppsRepository(database);
    // A signed-in Desktop workspace can exist only in its device snapshot.
    const localScope = { organizationId: 'device-only', connectionId: 'c5', appId: 'test.inspector' };
    await apps.saveViewState(localScope, 'desktop-user', 'menu:events', { lastViewId: 'example' });
    assert.deepEqual(await apps.viewState(localScope, 'desktop-user', 'menu:events'), { lastViewId: 'example' });
    const repository = new PostgresConnectionsRepository();
    const { connection, config } = await fixture(t, 'duckdb');
    config.source.schema = 'main';
    const manifest = manifestSchema.parse(manifestJson);
    assert.equal(manifest.type, 'connection');
    const app = { enabled: true, activationId: 'v1', manifest };
    let allowed = true;
    const make = (userId: string, organizationId = 'a'): Parameters<typeof handleExtension>[0] => ({
        db: { apps, connections: { getById: (org, id) => repository.getById(org, id, database) } },
        userId,
        organizationId,
        loginId: userId + '-login',
        signal: new AbortController().signal,
        connection: async () => connection,
        installed: async () => app,
        audit: (_id, _app, _method, fn) => fn(),
        access: async () => {
            const permissions = getOrganizationPermissionMap(userId === 'owner' ? 'owner' : 'member');
            if (userId !== 'owner') permissions.sql.read = false;
            return { userId, organizationId, permissions, organization: null, role: null, isMember: allowed, sourceScope: null, source: 'local' };
        },
    });
    const owner = make('owner'),
        reader = make('reader'),
        other = make('owner', 'b');
    const open = (ctx: typeof owner, connectionId = 'c1') => handleExtension(ctx, { action: 'open', appId: manifest.id, viewId: 'events', connectionId }) as Promise<AppSession>;
    const invoke = (ctx: typeof owner, session: AppSession, call: ConnectionCall) =>
        handleExtension(ctx, { action: 'call', sessionId: session.sessionId, requestId: randomUUID(), call });
    await t.test('Desktop development uses private demo events and one explicitly selected live table', async () => {
        const desktop = { ...owner, installed: undefined };
        const id = randomUUID();
        const installed = await open(desktop, 'c1').catch(() => null);
        assert.equal(installed, null);
        const localSession = (await handleExtension(desktop, { action: 'open', connectionId: 'c1', appId: manifest.id, viewId: 'events' }, manifest)) as AppSession;
        const validate = (page: string, loginId: string) => backendExtension({ ...desktop, loginId }, localSession.sessionId, page, randomUUID(), new AbortController());
        await assert.rejects(validate('other', desktop.loginId), /SESSION_CLOSED/);
        await assert.rejects(validate('events', 'another-login'), /SESSION_CLOSED/);
        const localCheck = await validate('events', desktop.loginId);
        await localCheck.check();
        await handleExtension(desktop, { action: 'close', sessionId: localSession.sessionId });
        await assert.rejects(localCheck.check(), /SESSION_CLOSED/);
        localCheck.release();
        const startDev = { action: 'open', viewId: 'events', appId: manifest.id, connectionId: 'sample_' + id } as const;
        const grant = { id, reader: true };
        await assert.rejects(handleExtension(owner, startDev, manifest, grant), /FORBIDDEN/);
        const demo = (await handleExtension(desktop, startDev, manifest, grant)) as AppSession;
        assert.deepEqual(demo.capabilities, ['schema.read', 'data.read', 'data.aggregate']);
        const range = { from: Date.now() - 900000, to: Date.now() };
        const histogram = (await invoke(desktop, demo, { method: 'aggregate', params: { viewId: id, kind: 'histogram', ...range } })) as AppBuckets;
        assert.equal(
            histogram.buckets.reduce((sum, b) => sum + b.count, 0),
            10000,
        );
        const liveGrant = { id: randomUUID(), reader: false, config };
        await assert.rejects(handleExtension({ ...reader, installed: undefined }, { ...startDev, connectionId: 'c1' }, manifest, liveGrant), /FORBIDDEN/);
        const live = (await handleExtension(desktop, { ...startDev, connectionId: 'c1' }, manifest, liveGrant)) as AppSession;
        assert(!live.capabilities.includes('views.manage'));
        const query = { viewId: liveGrant.id, from: start, to: start + 10000 };
        const result = (await invoke(desktop, live, { method: 'query', params: query })) as AppPage;
        assert(result.rows.length > 0);
        await assert.rejects(invoke(desktop, live, { method: 'query', params: { ...query, viewId: id } }), /CONFLICT/);
        await assert.rejects(invoke(desktop, live, { method: 'describeTable', params: { ...config.source, table: 'other' } }), /FORBIDDEN/);
        await assert.rejects(invoke(desktop, live, { method: 'createView', params: { name: 'invalid', config } }), /FORBIDDEN/);
        await assert.rejects(invoke(other, live, { method: 'listViews', params: {} }), /SESSION_CLOSED/);
        assert.deepEqual(await apps.listViews({ organizationId: 'a', connectionId: 'c1', appId: manifest.id }), []);
        for (const current of [demo, live]) await handleExtension(desktop, { action: 'close', sessionId: current.sessionId });
    });
    const editor = await open(owner);
    assert.ok(editor.capabilities.includes('views.manage'));
    assert.ok(editor.capabilities.includes('workspace.openSqlConsole'));
    assert.deepEqual(editor.methods, []);
    assert.equal('path' in editor.connection, false);
    await assert.rejects(open(owner, 'c4'), /INCOMPATIBLE/);
    await assert.rejects(open(other), /FORBIDDEN/);
    const execute = async (sql: string) => {
        if (pg) await pg.query(sql);
        else await local!.exec(sql);
    };
    await execute("UPDATE connections SET last_check_at=now(), updated_at=now() WHERE id='c1'");
    assert.deepEqual(await invoke(owner, editor, { method: 'listViews', params: {} }), []);
    const saved = (await invoke(owner, editor, { method: 'createView', params: { config, name: 'Logs' } })) as ConnectionAppView;
    const session = await open(reader);
    assert.deepEqual(session.capabilities, ['schema.read', 'data.read', 'data.aggregate']);
    const list = { method: 'listViews', params: {} } as const;
    assert.deepEqual(await invoke(reader, session, list), [saved]);
    assert.deepEqual(await invoke(owner, await open(owner, 'c2'), list), []);
    assert.deepEqual(await invoke(other, await open(other, 'c3'), list), []);
    await assert.rejects(invoke(owner, session, list), /SESSION_CLOSED/);
    await assert.rejects(invoke({ ...reader, loginId: 'different' }, session, list), /SESSION_CLOSED/);
    const params = { viewId: saved.id, from: start, to: start + 2500000, keyword: 'timeout' };
    for (const call of [
        { method: 'preview', params: config.source },
        { method: 'describeTable', params: { ...config.source, table: 'other' } },
        { method: 'openSqlConsole', params },
        { method: 'updateView', params: saved },
        { method: 'removeView', params: saved },
    ] as ConnectionCall[])
        await assert.rejects(invoke(reader, session, call), /FORBIDDEN/);
    assert.equal(((await invoke(reader, session, { method: 'query', params })) as AppPage).rows.length, 100);
    assert.equal(
        ((await invoke(reader, session, { method: 'aggregate', params: { ...params, kind: 'histogram' } })) as AppBuckets).buckets.reduce((sum, b) => sum + b.count, 0),
        1000,
    );
    await assert.rejects(invoke(reader, session, { method: 'query', params: { ...params, viewId: randomUUID() } }), /CONFLICT/);
    // Even the owner must not receive operations omitted by the publisher.
    const limited: typeof owner = {
        ...owner,
        installed: async () => ({ ...app, manifest: { ...manifest, permissions: ['schema.read', 'data.read'] } }),
    };
    const viewer = await open(limited);
    assert.deepEqual(viewer.capabilities, ['schema.read', 'data.read']);
    assert.deepEqual(await invoke(limited, viewer, list), [saved]);
    await invoke(limited, viewer, { method: 'describeTable', params: config.source });
    const denied: ConnectionCall[] = [
        { method: 'listDatabases', params: {} },
        { method: 'listTables', params: { database: config.source.database } },
        { method: 'preview', params: config.source },
        { method: 'createView', params: { name: 'Forbidden', config } },
        { method: 'updateView', params: saved },
        { method: 'removeView', params: { id: saved.id, version: saved.version } },
        { method: 'aggregate', params: { ...params, kind: 'histogram' } },
        { method: 'openSqlConsole', params },
    ];
    for (const call of denied) await assert.rejects(invoke(limited, viewer, call), /FORBIDDEN/);
    assert.match(String(await invoke(owner, editor, { method: 'openSqlConsole', params })), /^SELECT/);
    const read = { method: 'getViewState', params: { viewId: saved.id } } as const;
    const state = { keyword: 'timeout', columns: ['message'] };
    await invoke(reader, session, { method: 'saveViewState', params: { viewId: saved.id, state } });
    assert.deepEqual(await invoke(owner, editor, read), {});
    assert.deepEqual(await invoke(reader, session, read), state);
    await assert.rejects(invoke(limited, editor, list), /SESSION_CLOSED/);
    app.activationId = 'reinstalled';
    await assert.rejects(invoke(reader, session, list), /SESSION_CLOSED/);
    const again = await open(reader);
    assert.deepEqual(await invoke(reader, again, read), state);
    const current = await open(owner);
    await invoke(owner, current, { method: 'updateView', params: { ...saved, name: 'Renamed' } });
    await assert.rejects(invoke(owner, current, { method: 'updateView', params: saved }), /CONFLICT/);
    allowed = false;
    await assert.rejects(invoke(reader, again, list), /SESSION_CLOSED/);
    allowed = true;
    await invoke(owner, current, { method: 'removeView', params: { id: saved.id, version: saved.version + 1 } });
    assert.deepEqual(await invoke(owner, current, list), []);
    assert.deepEqual(await apps.viewState({ organizationId: 'a', connectionId: 'c1', appId: manifest.id }, 'reader', saved.id), {});
    await execute('UPDATE connections SET options=\'{"mode":"changed"}\' WHERE id=\'c1\'');
    await assert.rejects(invoke(owner, current, list), /SESSION_CLOSED/);
    assert.equal(Number((await connection.query<{ n: string }>('SELECT count(*) as n FROM events')).rows[0].n), 10000);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appEntry, manifestSchema, type AppSession, type Features, type Manifest } from '@getdory/app-protocol';
import { restoreViewState, viewTarget, workspaceTable } from '../../lib/apps/workspace';
import { allowsConnectionPath, appMenuViews, canUseConnectionApp, connectionAppPath } from '../../lib/apps/navigation';
import { pageCapability } from '../../lib/organization/feature-navigation';
import extension from '../../../../tests/fixtures/apps/extension/dory.manifest.json';
import full from '../../../../tests/fixtures/apps/memory/dory.manifest.json';
import composed from '../../../../tests/fixtures/apps/memory/dory.composed.manifest.json';

const manifest = manifestSchema.parse(full);
const { workspace } = manifestSchema.parse(composed);
const features: Features = { capabilities: ['catalog.list', 'schema.read', 'data.scan'], methods: ['countPinned'] };

const connection = { id: 'app_123', appName: manifest.name, appId: manifest.id, driverId: 'notes', name: 'Scratch', configVersion: 1 };
const session: AppSession = { ...features, connection, manifest, sessionId: 'test', origin: 'dory-app://example' };

test('open the installed default page without assuming a SQL route', () => {
    const path = appEntry('my team', connection, { manifest, enabled: true });
    assert.equal(path, '/my%20team/app_123/apps/notes');
    assert.ok(allowsConnectionPath(path, connection.id, true));
    assert.equal(pageCapability(path, connection.id), 'data.read');
    assert.equal(pageCapability('/team/apps'), 'workspace.read');
    assert.equal(pageCapability('/team/db/sql-console', 'db'), 'sql.read');
});

test('plugin URLs cannot mount server-backed or management pages', () => {
    for (const route of ['sql-console', 'privileges', 'import', 'chatbot', 'apps', 'apps/notes/extra', 'apps/dory.explorer', 'explorer/database/example']) {
        assert.ok(!allowsConnectionPath('/team/app_123/' + route, 'app_123', true));
    }
    for (const route of ['apps/notes', 'explorer']) {
        assert.ok(allowsConnectionPath('/team/app_123/' + route, 'app_123', true));
        assert.ok(!allowsConnectionPath('/team/app_123/' + route, 'app_123', false));
    }
    assert.ok(!allowsConnectionPath('/team/db/apps/notes', 'db', true));
    assert.ok(allowsConnectionPath('/team/db/sql-console', 'db', false));
});

test('full and composed menus honor manifest order and negotiated capabilities', () => {
    assert.deepEqual(
        appMenuViews(manifest.workspace, features).map(v => v.id),
        ['notes', 'history', 'explorer'],
    );
    assert.deepEqual(
        appMenuViews(workspace, features).map(v => v.id),
        ['notes', 'history', 'explorer'],
    );
    assert.deepEqual(
        appMenuViews(workspace, { ...features, capabilities: ['catalog.list'] }).map(v => v.id),
        ['notes', 'history'],
    );
});

test('SQL menu requires an explicit binding, a negotiated capability and permission', () => {
    const sql: Manifest['workspace'] = { ...workspace, views: [...workspace.views, { id: 'query', builtin: 'dory.sql-console' }] };
    const capable: Features = { ...features, capabilities: [...features.capabilities, 'sql.query'] };
    assert.ok(!appMenuViews(sql, features, true).some(v => v.id === 'query'));
    assert.ok(!appMenuViews(sql, capable, false).some(v => v.id === 'query'));
    assert.ok(!appMenuViews(workspace, capable, true).some(v => v.id === 'query'));
    assert.ok(appMenuViews(sql, capable, true).some(v => v.id === 'query'));
});

test('full and composed modes remain distinct and menus honor the supplied order', () => {
    assert.equal(manifest.workspace.mode, 'full');
    assert.equal(workspace.mode, 'composed');
    const reordered = { ...workspace, views: [...workspace.views].reverse() };
    assert.deepEqual(
        appMenuViews(reordered, features).map(view => view.id),
        ['explorer', 'history', 'notes'],
    );
});

test('sidebar, SDK and Explorer share the table and retain a path-only active item', () => {
    const table = '商品 + foo/b&c?#%';
    for (const [id, suffix] of [
        ['notes', 'apps/notes'],
        ['history', 'apps/history'],
        ['explorer', 'explorer'],
        ['dory.explorer', 'explorer'],
    ]) {
        const { pathname, url } = viewTarget('my team', session, id, table);
        assert.equal(pathname, '/my%20team/app_123/' + suffix);
        assert.equal(new URL(url, 'http://localhost').searchParams.get('table'), table);
        assert.equal(viewTarget('my team', session, id).url, pathname);
    }
    assert.throws(() => viewTarget('org', session, 'undeclared'), /FORBIDDEN/);
    assert.throws(() => viewTarget('org', { ...session, capabilities: [] }, 'explorer'), /FORBIDDEN/);
    assert.equal(viewTarget('org', { ...session, connection: { ...connection, id: 'app_456' } }, 'notes').url, '/org/app_456/apps/notes');
});

test('only the same table restores view-specific record, page and scroll state', () => {
    const saved = { table: 'products', mode: 'gallery', offset: 50, selected: 62, scroll: 300 };
    assert.deepEqual(restoreViewState(saved, null), saved);
    assert.deepEqual(restoreViewState(saved, 'products'), saved);
    assert.deepEqual(restoreViewState(saved, 'categories'), { table: 'categories' });
    assert.deepEqual(restoreViewState({}, 'products'), { table: 'products' });
    for (const value of ['', null, ['products'], 1, 'a'.repeat(1025)]) assert.equal(workspaceTable(value), undefined);
});

test('the connection extension namespace is disjoint from built-ins and app-owned connections', () => {
    const path = '/team/db/apps/test.inspector/events';
    assert.ok(allowsConnectionPath(path, 'db', true));
    assert.equal(pageCapability(path, 'db'), 'data.read');
    assert.ok(!allowsConnectionPath(path, 'db', false));
    assert.ok(!allowsConnectionPath(path, 'other', true));
    assert.ok(!allowsConnectionPath(path + '/child', 'db', true));
    assert.ok(!allowsConnectionPath('/team/db/apps/explorer/events', 'db', true));
    assert.ok(!allowsConnectionPath('/team/app_1/apps/test.inspector/events', 'app_1', true));
});

test('connection apps can open only supported and readable sources within the organization', () => {
    const app = manifestSchema.parse(extension);
    const db = { id: 'db', type: 'duckdb', organizationId: 'org' } as const;
    const access = { organizationId: 'org', sourceScope: { read: [db.id], write: [] } };
    assert.ok(canUseConnectionApp(app, db, access));
    assert.ok(canUseConnectionApp(app, db, { ...access, sourceScope: null }));
    assert.ok(!canUseConnectionApp(app, db, { organizationId: 'org' }));
    assert.ok(!canUseConnectionApp(app, { ...db, id: 'hidden' }, access));
    assert.ok(!canUseConnectionApp(app, { ...db, organizationId: 'other' }, access));
    assert.ok(!canUseConnectionApp(app, { ...db, type: 'mysql' }, access));
    assert.ok(!canUseConnectionApp(manifest, db, access));
});

test('App Center and SDK navigation use the same connection app route', () => {
    const app = manifestSchema.parse(extension);
    assert.equal(app.type, 'connection');
    const current: AppSession = {
        ...session,
        manifest: app,
        capabilities: ['schema.read', 'data.read'],
        methods: [],
        connection: { ...connection, id: 'db', driverId: 'duckdb', appId: app.id, appName: app.name },
    };
    const path = connectionAppPath('some org', 'db', app);
    assert.equal(path, '/some%20org/db/apps/test.inspector/events');
    assert.equal(viewTarget('some org', current, 'events').url, path);
    for (const view of ['notes', 'dory.explorer', 'dory.sql-console']) assert.throws(() => viewTarget('some org', current, view), /FORBIDDEN/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appEntry, getAvailableBuiltinViews, hasSnapshotConsole, manifestSchema, type AppSession, type Features, type Manifest } from '@getdory/app-protocol';
import { initialWorkspaceTarget, menuTarget, restoreViewState, sidebarNavigation, viewTarget, workspaceEntry, workspaceTable } from '../../lib/apps/workspace';
import { allowsConnectionPath, appMenuViews, canUseConnectionApp, connectionAppPath, isAppCenterPath } from '../../lib/apps/navigation';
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
    for (const route of ['sql-console/extra', 'privileges', 'import', 'chatbot', 'apps', 'apps/notes/extra', 'apps/dory.explorer', 'explorer/database/example']) {
        assert.ok(!allowsConnectionPath('/team/app_123/' + route, 'app_123', true));
    }
    for (const route of ['apps/notes', 'explorer', 'sql-console']) {
        assert.ok(allowsConnectionPath('/team/app_123/' + route, 'app_123', true));
        assert.ok(!allowsConnectionPath('/team/app_123/' + route, 'app_123', false));
    }
    assert.ok(!allowsConnectionPath('/team/db/apps/notes', 'db', true));
    assert.ok(allowsConnectionPath('/team/db/sql-console', 'db', false));
});

test('full menus keep manifest order while composed menus promote available built-ins', () => {
    assert.deepEqual(
        appMenuViews(manifest.workspace, features).map(v => v.id),
        ['notes', 'history', 'explorer'],
    );
    assert.deepEqual(
        appMenuViews(workspace, features).map(v => v.id),
        ['explorer', 'notes', 'history'],
    );
    assert.deepEqual(
        appMenuViews(workspace, { ...features, capabilities: ['catalog.list'] }).map(v => v.id),
        ['notes', 'history'],
    );
});

test('the Overview landing page comes first without promoting optional pages or unavailable tools', () => {
    const menu: Manifest['workspace'] = {
        mode: 'composed',
        defaultView: 'overview',
        views: [
            { id: 'explorer', builtin: 'dory.explorer' },
            { id: 'overview', path: '/', title: 'Overview' },
            { id: 'stage', path: '/stage/', title: 'Stage' },
            { id: 'query', builtin: 'dory.sql-console' },
        ],
    };
    const capable: Features = { ...features, capabilities: [...features.capabilities, 'sql.execute'] };
    assert.deepEqual(appMenuViews(menu, capable, true).map(v => v.id), ['overview', 'query', 'explorer', 'stage']);
    assert.deepEqual(appMenuViews(menu, capable).map(v => v.id), ['overview', 'explorer', 'stage']);
    assert.deepEqual(appMenuViews({ ...menu, defaultView: 'stage' }, capable).map(v => v.id), ['explorer', 'overview', 'stage']);
});

test('sidebar links retain scoped navigation without retaining a live driver session', () => {
    const active: AppSession = { ...session, manifest: manifestSchema.parse(composed) };
    const navigation = sidebarNavigation(active);
    assert.equal('sessionId' in navigation, false);
    assert.equal('origin' in navigation, false);
    assert.equal('backend' in navigation, false);
    for (const view of navigation.views) {
        assert.deepEqual(menuTarget('team', navigation, view, 'orders', undefined, undefined, 'demo'), viewTarget('team', active, view.id, 'orders', undefined, undefined, 'demo'));
    }
    const restricted = sidebarNavigation({ ...active, capabilities: ['catalog.list'] });
    assert.deepEqual(restricted.views.map(view => view.id), ['notes', 'history']);
});

test('SQL menu requires an explicit binding, a negotiated capability and permission', () => {
    const sql: Manifest['workspace'] = { ...workspace, views: [...workspace.views, { id: 'query', builtin: 'dory.sql-console' }] };
    const capable: Features = { ...features, capabilities: [...features.capabilities, 'sql.query'] };
    assert.ok(!appMenuViews(sql, features, true).some(v => v.id === 'query'));
    assert.ok(!appMenuViews(sql, capable, false).some(v => v.id === 'query'));
    assert.ok(!appMenuViews(workspace, capable, true).some(v => v.id === 'query'));
    const linked: AppSession = { ...session, ...capable, manifest: manifestSchema.parse({ ...session.manifest, workspace: sql }) };
    assert.throws(() => viewTarget('org', linked, 'query'), /FORBIDDEN/);
    const live = { ...linked, methods: ['describeSnapshot', 'snapshotSqlPage', 'querySnapshotSql'] };
    const menu = (current: AppSession) => {
        const items = appMenuViews(current.manifest.workspace, current, hasSnapshotConsole(current));
        assert.deepEqual(
            items.flatMap(v => ('builtin' in v ? [v.builtin] : [])),
            getAvailableBuiltinViews(current),
        );
        return items.map(view => view.id);
    };
    assert.deepEqual(menu(live), ['query', 'explorer', 'notes', 'history']);
    assert.deepEqual(
        sql.views.map(view => view.id),
        ['notes', 'history', 'explorer', 'query'],
    );
    assert.equal(appEntry('org', connection, { manifest: live.manifest, enabled: true }), '/org/app_123/apps/notes');
    assert.equal(workspaceEntry('/org/app_123/apps/notes', live.manifest), '/org/app_123/apps/notes?launch=true');
    assert.equal(workspaceEntry('/org/app_123/apps/notes', manifest), '/org/app_123/apps/notes');
    assert.equal(initialWorkspaceTarget('org', live, 'notes'), '/org/app_123/sql-console');
    assert.equal(initialWorkspaceTarget('org', live, 'notes', 'sample'), '/org/apps/dev/sample/query');
    assert.equal(initialWorkspaceTarget('org', live, 'history'), null);
    assert.equal(initialWorkspaceTarget('org', { ...live, capabilities: features.capabilities }, 'notes'), null);
    assert.equal(initialWorkspaceTarget('org', linked, 'notes'), null);
    assert.equal(initialWorkspaceTarget('org', { ...live, manifest: manifestSchema.parse({ ...live.manifest, workspace: { ...sql, mode: 'full' } }) }, 'notes'), null);
    for (const method of live.methods) {
        const partial = { ...live, methods: live.methods.filter(m => m !== method) };
        assert.deepEqual(menu(partial), ['explorer', 'notes', 'history']);
        assert.throws(() => viewTarget('org', partial, 'query'), /FORBIDDEN/);
    }
    assert.deepEqual(menu({ ...live, capabilities: features.capabilities }), ['explorer', 'notes', 'history']);
    assert.deepEqual(menu({ ...live, capabilities: ['catalog.list', 'sql.query'] }), ['notes', 'history']);
    assert.deepEqual(menu({ ...live, capabilities: ['data.scan', 'sql.query'] }), ['notes', 'history']);
    assert.deepEqual(menu({ ...live, capabilities: ['catalog.list', 'data.scan', 'sql.query'] }), ['query', 'notes', 'history']);
    assert.equal(viewTarget('org', live, 'dory.sql-console', 'a & b', undefined, 3).url, '/org/app_123/sql-console?table=a+%26+b&version=3');
    assert.equal(viewTarget('org', live, 'query', 'images', 'local', 4).url, '/org/apps/dev/local/query?table=images&version=4');
    assert.throws(() => viewTarget('org', { ...live, capabilities: ['data.scan'] }, 'query'), /FORBIDDEN/);
});

test('composition preserves the order of app pages without changing the manifest', () => {
    assert.equal(manifest.workspace.mode, 'full');
    assert.equal(workspace.mode, 'composed');
    const [notes, history, explorer] = workspace.views;
    const reordered = { ...workspace, views: [history, explorer, notes] };
    assert.deepEqual(
        appMenuViews(reordered, features).map(view => view.id),
        ['explorer', 'history', 'notes'],
    );
    assert.deepEqual(
        reordered.views.map(view => view.id),
        ['history', 'explorer', 'notes'],
    );
});

test('App Center does not also highlight while using a development or installed workspace', () => {
    const center = '/org/apps';
    assert.ok(isAppCenterPath(center, center));
    assert.ok(isAppCenterPath(center + '/', center));
    for (const id of ['notes', 'dory.explorer']) {
        assert.ok(!isAppCenterPath(viewTarget('org', session, id, 'images', 'project').pathname, center));
        assert.ok(!isAppCenterPath(viewTarget('org', session, id).pathname, center));
    }
    assert.ok(!isAppCenterPath('/org/apps/dev/project/query', center));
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

test('remote Explorer links preserve separate database and table names', () => {
    const target = viewTarget('team', session, 'dory.explorer', 'order.history', undefined, undefined, 'sales.a & b');
    const url = new URL(target.url, 'https://dory.test');
    assert.equal(url.searchParams.get('database'), 'sales.a & b');
    assert.equal(url.searchParams.get('table'), 'order.history');
});

test('standalone workspace navigation stays under App Center without selecting a data source', () => {
    const run: AppSession = { ...session, standalone: true, manifest: manifestSchema.parse({ ...full, workspace: { ...workspace, standalone: true } }) };
    const root = '/my%20team/apps/run/' + run.manifest.id;
    assert.equal(viewTarget('my team', run, 'notes').pathname, root + '/notes');
    assert.equal(viewTarget('my team', run, 'history').pathname, root + '/history');
    const explorer = viewTarget('my team', run, 'dory.explorer', 'items');
    assert.equal(explorer.url, root + '/explorer?table=items');
    assert.equal(isAppCenterPath(explorer.pathname, '/my%20team/apps'), false);
    assert.throws(() => viewTarget('my team', run, 'missing'), /FORBIDDEN/);
});

test('a native-only remote workspace opens Explorer directly and has no local sidebar item', () => {
    const workspace = {
        mode: 'composed',
        defaultView: 'explorer',
        views: [
            { id: 'sql-console', builtin: 'dory.sql-console' },
            { id: 'explorer', builtin: 'dory.explorer' },
        ],
    };
    const driver = {
        ...full.driver,
        fields: [{ key: 'endpoint', label: 'Endpoint', kind: 'text', required: true }],
        capabilities: ['catalog.list', 'catalog.databases', 'data.scan', 'schema.read', 'sql.execute'],
    };
    const app = { ...full, apiVersion: 2, driver, workspace };
    const native = manifestSchema.parse(app);
    if (native.type !== 'datasource') throw Error();
    assert.equal(workspaceEntry(appEntry('my team', connection, { manifest: native, enabled: true }), native), '/my%20team/app_123/explorer');
    assert.deepEqual(
        appMenuViews(native.workspace, native.driver, true).map(view => view.id),
        ['sql-console', 'explorer'],
    );
    assert.deepEqual(
        appMenuViews(native.workspace, native.driver, false).map(view => view.id),
        ['explorer'],
    );
    for (const patch of [{ defaultView: 'sql-console' }, { mode: 'full' }, { views: [...workspace.views, ...full.workspace.views] }])
        assert.throws(() => manifestSchema.parse({ ...app, workspace: { ...workspace, ...patch } }));
    assert.throws(() => manifestSchema.parse({ ...full, workspace }));
    assert.throws(() => manifestSchema.parse({ ...app, driver: { ...driver, capabilities: ['sql.execute'] } }));
});

test('directory and remote drivers can open Explorer without a custom page or SQL access', () => {
    for (const apiVersion of [1, 2]) {
        const fields = apiVersion === 1 ? full.driver.fields : [{ key: 'endpoint', label: 'Endpoint', kind: 'text', required: true }];
        const app = manifestSchema.parse({
            ...full,
            apiVersion,
            minHostVersion: '0.44.0',
            driver: { ...full.driver, fields, methods: [] },
            workspace: { mode: 'composed', defaultView: 'explorer', views: [{ id: 'explorer', builtin: 'dory.explorer' }] },
        });
        if (app.type !== 'datasource') throw Error();
        const active: AppSession = { ...session, manifest: app, ...app.driver };
        const url = workspaceEntry(appEntry('team', connection, { manifest: app, enabled: true }), app);
        assert.equal(url, '/team/app_123/explorer');
        assert.equal(viewTarget('team', active, 'explorer').url, url);
        assert.deepEqual(
            sidebarNavigation(active).views.map(view => view.id),
            ['explorer'],
        );
        assert.throws(() => viewTarget('team', { ...active, capabilities: ['catalog.list'] }, 'explorer'), /FORBIDDEN/);
    }
});

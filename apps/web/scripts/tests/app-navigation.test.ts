import assert from 'node:assert/strict';
import { test } from 'node:test';

import { appEntry, manifestSchema, type Features, type Manifest } from '@dory/app-protocol';
import { allowsConnectionPath, appMenuViews } from '../../lib/apps/navigation';
import { pageCapability } from '../../lib/organization/feature-navigation';
import full from '../../../../tests/fixtures/apps/memory/dory.manifest.json';
import composed from '../../../../tests/fixtures/apps/memory/dory.composed.manifest.json';

const manifest = manifestSchema.parse(full);
const { workspace } = manifestSchema.parse(composed);
const features: Features = { capabilities: ['catalog.list', 'schema.read', 'data.scan'], methods: ['countPinned'] };

test('open the installed default page without assuming a SQL route', () => {
    const connection = { id: 'app_123', appName: manifest.name, appId: manifest.id, driverId: 'notes', name: 'Scratch', configVersion: 1 };
    const path = appEntry('my team', connection, { manifest, enabled: true });
    assert.equal(path, '/my%20team/app_123/apps/notes');
    assert.ok(allowsConnectionPath(path, connection.id, true));
    assert.equal(pageCapability(path, connection.id), 'data.read');
    assert.equal(pageCapability('/team/apps'), 'connection.read');
    assert.equal(pageCapability('/team/db/sql-console', 'db'), 'sql.read');
});

test('plugin URLs cannot mount server-backed or management pages', () => {
    for (const route of ['sql-console', 'privileges', 'import', 'chatbot', 'apps', 'apps/notes/extra', 'explorer/database/example']) {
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
        ['explorer'],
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

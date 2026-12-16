import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { manifestSchema, connectionCall, extensionRequest, viewStateSchema, catalogSchema } from '../dist/index.js';
import fixture from '../../../tests/fixtures/apps/extension/dory.manifest.json' with { type: 'json' };

test('connection apps cannot replace a driver or built-in workspace', () => {
    assert.deepEqual(manifestSchema.parse(fixture), fixture);
    for (const patch of [
        { hostApi: 1 },
        { apiVersion: 2 },
        { permissions: undefined },
        { permissions: ['views.manage', 'views.manage'] },
        { permissions: ['sql.query'] },
        { target: undefined },
        { target: { ...fixture.target, drivers: ['mysql'] } },
        { target: { ...fixture.target, capabilities: ['sql.query'] } },
        { driver: { id: 'new' } },
        { workspace: { ...fixture.workspace, mode: 'full' } },
        { workspace: { ...fixture.workspace, defaultView: 'explorer', views: [{ ...fixture.workspace.views[0], id: 'explorer' }] } },
    ]) {
        assert.throws(() => manifestSchema.parse({ ...fixture, ...patch }));
    }
});
test('the query surface only accepts bounded typed requests against named views', () => {
    const params = { viewId: randomUUID(), from: 0, to: 10, filters: [{ field: ['attributes', 'http.route'], op: 'in', value: ['a', 'b'] }] };
    const parse = patch => connectionCall.parse({ method: 'query', params: { ...params, ...patch } });
    assert.deepEqual(parse({}).params, params);
    for (const patch of [
        { limit: 201 },
        { table: 'other' },
        { sql: 'SELECT 1' },
        { to: 0 },
        { driver: 'clickhouse' },
        { viewId: 'events' },
        { filters: [{ field: ['host'], op: 'contains' }] },
        { filters: [{ field: ['host'], op: 'in', value: 'text' }] },
        { columns: [[]] },
        { columns: [['field', '']] },
    ])
        assert.throws(() => parse(patch));
    assert.throws(() => extensionRequest.parse({ action: 'call', sessionId: 'app_driver', requestId: 'foo', call: parse({}) }));
    assert.throws(() => extensionRequest.parse({ action: 'open', appId: fixture.id, connectionId: 'db', viewId: 'events', manifest: fixture }));
});

test('one state size limit is measured in UTF-8 bytes for page and named view storage', () => {
    const full = { k: 'x'.repeat(65536 - 8) };
    assert.deepEqual(viewStateSchema.parse(full), full);
    for (const params of [{ state: full }, { viewId: randomUUID(), state: full }]) {
        assert.doesNotThrow(() => connectionCall.parse({ method: 'saveViewState', params }));
        assert.throws(() => connectionCall.parse({ method: 'saveViewState', params: { ...params, state: { k: '汉'.repeat(22000) } } }));
    }
});
test('the release index binds each app to one type-specific contract per platform and API', () => {
    const { id, name, publisher, version, type, target, permissions, apiVersion } = fixture;
    const release = {
        id,
        name,
        publisher,
        version,
        type,
        target,
        permissions,
        apiVersion,
        platform: 'linux',
        arch: 'x64',
        size: 1,
        sha256: 'a'.repeat(64),
        contentSha256: 'b'.repeat(64),
        url: 'https://example.test/a',
        description: '',
        changelog: '',
    };
    const parse = (...apps) => catalogSchema.parse({ schemaVersion: 2, revision: 1, apps });
    assert.doesNotThrow(() => parse(release, { ...release, arch: 'arm64' }));
    assert.throws(() => parse(release, { ...release, version: '2.0.0' }));
    for (const change of [{ type: 'datasource' }, { driverName: 'extra' }, { permissions: undefined }, { apiVersion: undefined }])
        assert.throws(() => parse({ ...release, ...change }));
});

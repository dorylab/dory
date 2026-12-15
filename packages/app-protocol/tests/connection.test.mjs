import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { manifestSchema, connectionCall, extensionRequest } from '../dist/index.js';
import fixture from '../../../tests/fixtures/apps/extension/dory.manifest.json' with { type: 'json' };

test('v2 connections cannot replace a driver or built-in workspace', () => {
    assert.deepEqual(manifestSchema.parse(fixture), fixture);
    for (const patch of [
        { hostApi: 1 },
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

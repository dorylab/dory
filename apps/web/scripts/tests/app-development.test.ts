import assert from 'node:assert/strict';
import { test } from 'node:test';

import { manifestSchema, viewConfig, type AppSession } from '@getdory/app-protocol';
import composed from '../../../../tests/fixtures/apps/memory/dory.composed.manifest.json';
import { applyHotUpdate, frameDiagnostic, inspectCalls, mergeRequest, sourceFor, suggestFields, type DevRequest, type PageBridge } from '../../lib/apps/development';
import { viewTarget } from '../../lib/apps/workspace';

const manifest = manifestSchema.parse(composed);
const session: AppSession = {
    manifest,
    sessionId: 'dev_test',
    origin: 'dory-app://dev-test',
    connection: { id: 'preview', name: 'Sample', driverId: 'notes', appId: manifest.id, appName: manifest.name, configVersion: 1 },
    capabilities: ['catalog.list', 'schema.read', 'data.scan'],
    methods: ['countPinned'],
};

test('development navigation stays in its project and still checks builtin access', () => {
    const target = viewTarget('my team', session, 'dory.explorer', 'a & b', 'project');
    assert.equal(target.pathname, '/my%20team/apps/dev/project/explorer');
    assert.equal(new URL(target.url, 'https://example.test').searchParams.get('table'), 'a & b');
    assert.equal(viewTarget('my team', session, 'notes', undefined, 'project').pathname, '/my%20team/apps/dev/project/notes');
    assert.equal(viewTarget('my team', session, 'notes').pathname, '/my%20team/preview/apps/notes');
    assert.throws(() => viewTarget('org', { ...session, capabilities: [] }, 'dory.explorer', undefined, 'project'), /FORBIDDEN/);
    assert.throws(() => viewTarget('org', session, 'unregistered', undefined, 'project'), /FORBIDDEN/);
});

test('a temporary binding keeps schema and literal dots, maps case-preserving OTel fields and requires a time and a body', () => {
    const source = sourceFor('warehouse', { name: 'logs.part.1', schema: 'logs' });
    assert.deepEqual(source, { database: 'warehouse', schema: 'logs', table: 'part.1' });
    assert.equal(sourceFor('events', { name: 'part.1' }).table, 'part.1');
    assert.equal(sourceFor('warehouse', { schema: 'main', name: 'main.1' }).table, 'main.1');
    const mapping = suggestFields(['Timestamp', 'body', 'service_name', 'TraceId', 'Attributes'].map(columnName => ({ columnName })));
    const config = viewConfig.parse({ ...mapping, source });
    assert.equal(config.timeField, 'Timestamp');
    assert.equal(config.message, 'body');
    assert.equal(config.traceId, 'TraceId');
    assert.equal(config.service, 'service_name');
    assert.deepEqual(config.attributes, ['Attributes']);
    assert.equal(viewConfig.safeParse({ source, ...suggestFields([]) }).success, false);
});

function createBridge(overrides: Partial<PageBridge> = {}): PageBridge {
    return {
        call: async () => ({ rows: [{ body: 'private row' }] }),
        connectionCall: async () => {
            throw new Error('private query failed: FORBIDDEN');
        },
        getState: async () => ({ rows: ['private setting'] }),
        setState: async () => {},
        cancel: async () => {},
        ...overrides,
    };
}

test('inspector traces only bounded method metadata and preserves SDK replies and failures', async () => {
    let log: DevRequest[] = [];
    const bridge = inspectCalls(createBridge(), entry => (log = mergeRequest(log, entry)));
    const page = await bridge.call('sid', 'first', { method: 'scan', params: { table: 'private table' } });
    assert.deepEqual(page, { rows: [{ body: 'private row' }] });
    assert.equal(log[0].rows, 1);
    assert.equal(log[0].method, 'data.scan');
    assert.equal(log[0].status, 'success');
    await assert.rejects(bridge.connectionCall('sid', 'second', { method: 'listViews', params: {} }), /FORBIDDEN/);
    assert.equal(log[0].status, 'error');
    assert.equal(log[0].code, 'FORBIDDEN');
    await bridge.getState('sid', 'private page');
    assert.equal(log.length, 3);
    assert.equal(log[0].rows, undefined);
    assert.doesNotMatch(JSON.stringify(log), /private/);
    for (let n = 0; n < 450; n++) log = mergeRequest(log, { id: String(n), method: 'data.query', status: 'pending' });
    assert.equal(log.length, 200);
    assert.equal(log[0].id, '449');
});

test('a late driver response cannot change a cancelled inspector request into a success', async () => {
    const replies: string[] = [];
    let resolve!: () => void;
    const bridge = inspectCalls(
        createBridge({
            call: () =>
                new Promise<void>(done => {
                    resolve = done;
                }),
            cancel: async (sid, id) => {
                assert.equal(sid, 'session');
                assert.equal(id, 'pending-id');
            },
        }),
        entry => replies.push(entry.status),
    );
    const pending = bridge.call('session', 'pending-id', { method: 'listTables', params: {} });
    await bridge.cancel('session', 'pending-id');
    resolve();
    await pending;
    assert.deepEqual(replies, ['pending', 'cancelled']);
});

test('hot updates clear just the recovered build and never revive pending projects', () => {
    const old = { id: 'one', project: 'test', manifest, revision: 20, status: 'ready', error: 'build failed', reader: false } as const;
    const pending = { ...old, status: 'pending' } as const;
    const other = { ...old, id: 'two' };
    const update = { type: 'hot', id: 'one', revision: 21, update: {} } as const;
    const next = applyHotUpdate([old, pending, other], update);
    assert.equal(next[0].error, undefined);
    assert.equal(next[0].revision, 21);
    assert.equal(next[1], pending);
    assert.equal(next[2], other);
    assert.equal(applyHotUpdate([old], { ...update, revision: 19 })[0], old);
});
test('frame error and recovery messages require both the current iframe and its exact origin', () => {
    const source = {} as Window;
    const origin = 'dory-app://dev-test';
    const message = { source, origin, data: { type: 'dory:dev-error', message: 'render failed' } };
    assert.equal(frameDiagnostic(source, origin, message), 'render failed');
    assert.equal(frameDiagnostic(source, origin, { ...message, data: { ...message.data, message: '' } }), '');
    assert.equal(frameDiagnostic(source, origin, { ...message, origin: 'null' }), undefined);
    assert.equal(frameDiagnostic({} as Window, origin, message), undefined);
    assert.equal(frameDiagnostic(null, origin, { ...message, source: null }), undefined);
});

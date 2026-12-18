import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { minimalProject } from './fixture.mjs';
import { createPreview } from '../src/preview.mjs';
import { sampleRemoteDriver, sampleSource } from '../src/sample.mjs';

const permissions = ['schema.read', 'data.read', 'data.aggregate'];
const manifest = {
    type: 'connection',
    id: 'local.events',
    permissions,
    target: { drivers: ['duckdb'] },
    workspace: { mode: 'composed', defaultView: 'events', views: [{ id: 'events', title: 'Events', path: '/' }] },
};

test('sample queries honor grants, time windows, keywords, dynamic field paths and paging', () => {
    const to = 1800000000000;
    const call = sampleSource(permissions, to);
    const [view] = call({ method: 'listViews', params: {} });
    const params = { viewId: view.id, from: to - 900000, to, keyword: 'timeout' };
    const page = call({ method: 'query', params });
    assert.equal(page.rows.length, 100);
    const next = call({ method: 'query', params: { ...params, cursor: page.nextCursor } });
    assert.equal(new Set([...page.rows, ...next.rows].map(row => row.id)).size, 200);
    const data = call({ method: 'aggregate', params: { ...params, kind: 'histogram' } });
    assert.equal(
        data.buckets.reduce((total, bucket) => total + bucket.count, 0),
        1000,
    );
    assert.deepEqual(call({ method: 'aggregate', params: { ...params, kind: 'top', field: ['attributes', 'http', 'route'] } }).values, [{ value: '/nested', count: 1000 }]);
    const filtered = call({
        method: 'query',
        params: { ...params, filters: [{ field: ['attributes', 'http.route'], op: 'eq', value: '/api/orders' }], columns: [['service'], ['attributes', 'http', 'route']] },
    });
    assert.equal(filtered.rows[0].service, 'orders');
    assert.equal(filtered.rows[0]['["attributes","http","route"]'], '/nested');
    assert.equal(filtered.rows[0].message, undefined);
    assert.throws(() => call({ method: 'createView', params: { name: 'Other', config: view.config } }), /FORBIDDEN/);
    assert.throws(() => call({ method: 'query', params: { ...params, sql: 'select 1' } }));
    assert.throws(() => call({ method: 'query', params: { ...params, limit: 201 } }));
    assert.throws(() => sampleSource(['schema.read'])({ method: 'query', params }), /FORBIDDEN/);
});

test('browser preview requires the session and exact origin for every SDK call and isolates its state', async t => {
    let current = manifest;
    const snapshot = () => ({ manifest: current, assets: { '/index.html': Buffer.from('safe').toString('base64') } });
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dory-preview-')));
    await minimalProject(root, manifest);
    await writeFile(join(root, 'driver/secret.ts'), 'secret');
    await mkdir(join(root, 'frontend/public'));
    const preview = await createPreview({ root, snapshot, locale: 'zh' });
    t.after(async () => {
        await preview.close();
        await rm(root, { recursive: true, force: true });
    });
    const { origin, pathname } = new URL(preview.url);
    const body = await (await fetch(preview.url)).text();
    const token = body.match(/<meta name="dory-session" content="([^"]+)">/)[1];
    assert.ok(!pathname.includes(token));
    assert.match(body, /<html lang="zh">/);
    assert.ok(origin.startsWith('http://127.0.0.1:'));
    const request = (method, params = {}, headers = {}, locale) =>
        fetch(origin + '/_kit/call', {
            method: 'POST',
            headers: { origin, 'x-dory-session': token, ...headers },
            body: JSON.stringify({ viewId: 'events', method, params, locale }),
        });
    const call = async (...input) => (await request(...input)).json();
    assert.equal((await fetch(origin + '/.env')).status, 404);
    assert.equal((await fetch(origin + '/_kit/not-the-session')).status, 404);
    const base = body.match(/<meta name="dory-preview" content="([^"]+)">/)[1];
    assert.notEqual(new URL(base).origin, origin);
    const asset = await fetch(base + '/');
    assert.match(asset.headers.get('Content-Security-Policy'), /sandbox allow-scripts/);
    assert.match(await asset.text(), /@vite\/client/);
    assert.equal((await fetch(new URL(base).origin + '/@vite/client')).status, 403);
    assert.equal((await fetch(base + '/@vite/client', { headers: { origin } })).status, 403);
    const denied = [
        '/.env',
        '/src/private.key?raw',
        '/@id/virtual',
        '/__open-in-editor',
        '/@fs/' + root + '/driver/secret.ts?raw',
        '/@fs/' + root + '/backend/index.js.map',
        '/@fs/' + root + '/fixtures/services/test.json?raw',
        '/@fs/' + root + '/.dory/cache/keys',
    ];
    if (process.platform !== 'win32') {
        await symlink(join(root, 'driver/secret.ts'), join(root, 'frontend/src/linked.ts'));
        await symlink(join(root, 'driver/secret.ts'), join(root, 'frontend/public/linked.txt'));
        denied.push('/src/linked.ts?raw', '/linked.txt');
    }
    for (const path of denied) assert.equal((await fetch(base + path)).status, 403, path);
    assert.equal((await request('listViews', {}, { origin: 'null' })).status, 403);
    assert.equal((await request('listViews', {}, { 'x-dory-session': 'invalid' })).status, 403);
    const { result: context } = await call('getContext');
    assert.equal(context.connectionId, 'sample');
    assert.deepEqual(context.availableBuiltinViews, []);
    assert.deepEqual(context.capabilities, permissions);
    assert.equal(context.locale, 'zh');
    assert.equal((await call('getContext', {}, {}, 'ja')).result.locale, 'ja');
    assert.equal((await call('getContext', {}, {}, '__proto__')).result.locale, 'zh');
    assert.equal((await call('getContext')).result.locale, 'zh');
    await call('saveViewState', { state: { keyword: 'one' } });
    assert.deepEqual((await call('getViewState')).result, { keyword: 'one' });
    current = { ...manifest, id: 'local.other' };
    preview.publish(snapshot());
    assert.deepEqual((await call('getViewState')).result, {});
    assert.ok((await call('openView', { view: 'missing' })).error);
    assert.ok((await call('openSqlConsole', {})).error);
});

test('remote sample preview browses scoped fixture rows without a configured endpoint', async () => {
    const driver = sampleRemoteDriver({ capabilities: ['catalog.databases', 'catalog.list', 'schema.read', 'data.scan', 'sql.execute', 'sql.write'], methods: [] });
    assert.deepEqual((await driver.request('open')).capabilities, ['catalog.databases', 'catalog.list', 'schema.read', 'data.scan']);
    const [scope] = await driver.request('listDatabases');
    const [table] = await driver.request('listTables', scope);
    const page = await driver.request('scan', { ...scope, table, offset: 2, limit: 1, columns: ['id'] });
    assert.equal(page.nextOffset, 3);
    assert.deepEqual(Object.keys(page.rows[0]), ['id']);
    await assert.rejects(driver.request('executeSql', { sql: 'SELECT 1' }), /FORBIDDEN/);
});

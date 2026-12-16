import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreview } from '../src/preview.mjs';
import { sampleSource } from '../src/sample.mjs';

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
    const preview = await createPreview({ root: process.cwd(), snapshot, locale: 'zh' });
    t.after(() => preview.close());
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
    const asset = await fetch(origin + '/dory-app/');
    assert.match(asset.headers.get('Content-Security-Policy'), /sandbox allow-scripts/);
    assert.equal(await asset.text(), 'safe');
    assert.equal((await request('listViews', {}, { origin: 'null' })).status, 403);
    assert.equal((await request('listViews', {}, { 'x-dory-session': 'invalid' })).status, 403);
    const { result: context } = await call('getContext');
    assert.equal(context.connectionId, 'sample');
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

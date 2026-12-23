import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requests as appRequests } from '../../lib/server/apps/requests';
import { serverAppsClient } from '../../lib/apps/http';
import { importFiles, MAX_BATCH_BYTES, uploadBatches } from '../../lib/apps/import-upload';

function selected(path: string, content = 'secret') {
    return Object.defineProperty(new File([content], path.split('/').at(-1)!), 'webkitRelativePath', { value: path });
}

test('the browser only uploads build output and never discloses the project tree, absolute paths or hidden files', async t => {
    const files = [
        selected('confidential/.env'),
        selected('confidential/dory.config.json'),
        selected('confidential/dory.manifest.json'),
        selected('confidential/frontend/src/index.tsx'),
        selected('confidential/.dory/cache/state'),
        selected('confidential/.dory/build/.DS_Store'),
        selected('confidential/.dory/build/dory.manifest.json', '{}'),
        selected('confidential/.dory/build/frontend/out/index.html', 'app'),
        selected('confidential/.dory/build/assets/icon.png', ''),
    ];
    const calls: string[] = [];
    const app = serverAppsClient('org', 'alice', false);
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
        assert.equal(url, '/api/apps/imports');
        const headers = new Headers(options.headers);
        assert.equal(headers.get('x-dory-user-id'), 'alice');
        assert.equal(headers.get('x-dory-organization-id'), 'org');
        if (options.body instanceof Blob) {
            assert.equal(headers.get('content-type'), 'application/octet-stream');
            const [header, content] = (await options.body.text()).split('\n');
            assert.equal(content, '{}app');
            assert.deepEqual(JSON.parse(header), {
                token: 'token',
                parts: [
                    { path: 'dory.manifest.json', offset: 0, bytes: 2 },
                    { path: 'frontend/out/index.html', offset: 0, bytes: 3 },
                    { path: 'assets/icon.png', offset: 0, bytes: 0 },
                ],
            });
            calls.push('chunk');
            return Response.json({ result: null });
        }
        const body = JSON.parse(String(options.body));
        calls.push(body.action);
        if (body.action === 'startImport') {
            assert.deepEqual(body, { action: 'startImport', kind: 'folder' });
            return Response.json({ result: 'token' });
        }
        assert.deepEqual(body, { action: 'prepareImport', token: 'token' });
        return Response.json({ result: { token: 'token' } });
    });
    const progress: number[] = [];
    const signal = new AbortController().signal;
    await assert.rejects(
        app.uploadImport('folder', files.slice(0, 5), signal, () => {}),
        /LOCAL_BUILD_REQUIRED/,
    );
    assert.deepEqual(calls, []);
    assert.equal((await app.uploadImport('folder', files, signal, n => progress.push(n))).token, 'token');
    assert.deepEqual(calls, ['startImport', 'chunk', 'prepareImport']);
    assert.deepEqual(progress, [100]);
});

test('a denied import never sends file bytes', async t => {
    const app = serverAppsClient('org', 'alice', false);
    const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'FORBIDDEN' }, { status: 403 }));
    await assert.rejects(
        app.uploadImport('archive', [new File(['app'], 'local.doryapp')], new AbortController().signal, () => {}),
        /FORBIDDEN/,
    );
    assert.equal(request.mock.callCount(), 1);
});

test('directory selection rejects duplicate names, traversal and private keys before upload', () => {
    const build = [selected('build/dory.manifest.json'), selected('build/frontend/out/index.html')];
    assert.equal(importFiles('folder', build).length, 2);
    for (const name of ['index.HTML', '../index.html', '/app.js', 'priv.pem', 'id.key', 'server.asar/package.json']) {
        assert.throws(() => importFiles('folder', [...build, selected('build/frontend/out/' + name)]), /VERIFICATION_FAILED/);
    }
    assert.throws(() => importFiles('archive', [selected('project/archive.zip')]), /VERIFICATION_FAILED/);
});

test('large packages upload in bounded, ordered chunks and cancellation discards the pending import', async t => {
    const file = new File([new Uint8Array(MAX_BATCH_BYTES + 1)], 'private.doryapp');
    const batches = [...uploadBatches('token', importFiles('archive', [file]))];
    assert.deepEqual(
        batches.map(batch => batch.size),
        [MAX_BATCH_BYTES, 1],
    );
    const last = (await batches[1].body.text()).split('\n')[0];
    assert.deepEqual(JSON.parse(last).parts, [{ path: 'package.doryapp', offset: MAX_BATCH_BYTES, bytes: 1 }]);
    const requests: string[] = [];
    const controller = new AbortController();
    t.mock.method(globalThis, 'fetch', async (_: string, options: RequestInit) => {
        requests.push(options.body instanceof Blob ? 'chunk' : JSON.parse(String(options.body)).action);
        return Response.json({ result: 'token' });
    });
    await assert.rejects(
        serverAppsClient('org', 'alice', true).uploadImport('archive', [file], controller.signal, () => controller.abort()),
        { name: 'AbortError' },
    );
    assert.deepEqual(requests, ['startImport', 'chunk', 'cancelImport']);
});

test('HTTP sessions bind requests to the rendered account and discard denied sessions', async t => {
    const apps = serverAppsClient('org-a', 'alice', false);
    const errors = ['UNAUTHORIZED', 'FORBIDDEN', 'INVALID_DIRECTORY', 'SESSION_CLOSED'];
    const closed: string[] = [];
    const off = apps.onEvent(event => {
        if (event.type === 'closed') closed.push(event.reason);
    });
    let index = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
        assert.equal(url, '/api/apps/state');
        const headers = new Headers(options.headers);
        assert.equal(headers.get('x-dory-organization-id'), 'org-a');
        assert.equal(headers.get('x-dory-user-id'), 'alice');
        assert.equal(options.credentials, 'same-origin');
        assert.equal(options.redirect, 'error');
        return Response.json({ error: errors[index++] }, { status: 403 });
    });
    for (const reason of errors) await assert.rejects(apps.getState('a', 'notes'), { message: reason });
    assert.deepEqual(closed, errors);
    off();
    await assert.rejects(apps.chooseDirectory(), /DIRECTORY_DENIED/);
});

test('a new frame reads after the last write and closing waits for saves without blocking another session', async t => {
    const apps = serverAppsClient('org-a', 'alice', true);
    const order: string[] = [];
    let unblock!: () => void;
    const pending = new Promise<void>(resolve => {
        unblock = resolve;
    });
    t.mock.method(globalThis, 'fetch', async (_: string, options: RequestInit) => {
        const { action, sessionId, state } = JSON.parse(String(options.body));
        order.push(sessionId + ':' + (state?.offset ?? action));
        if (state?.offset === 50) await pending;
        return Response.json({ result: {} });
    });
    const writes = [apps.setState('a', 'notes', { offset: 50 }), apps.setState('a', 'notes', { offset: 100 })];
    const read = apps.getState('a', 'notes');
    const close = apps.close('a');
    await apps.getState('b', 'notes');
    assert.deepEqual(order.slice().sort(), ['a:50', 'b:getState']);
    unblock();
    await Promise.all([...writes, read, close]);
    assert.deepEqual(order.slice(2), ['a:100', 'a:getState', 'a:close']);
});

test('a lost remote SQL response reports an unknown outcome without replaying the statement', async t => {
    const app = serverAppsClient('org', 'writer', false);
    const call = t.mock.method(globalThis, 'fetch', async () => {
        throw new TypeError('network unavailable');
    });
    await assert.rejects(app.call('session', 'request', { method: 'executeSql', params: { sql: 'INSERT INTO t VALUES (1)' } }), /SQL_OUTCOME_UNKNOWN/);
    assert.equal(call.mock.callCount(), 1);
});

test('the web connection form sends API v2 fields and network settings directly to the connection endpoint', async t => {
    const client = serverAppsClient('org-a', 'alice', false);
    const fields = { url: 'https://db.example.test' };
    const network = { tls: { caCertificateContent: 'test-ca' } };
    const appId = 'dory.sample';
    const actions: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
        assert.equal(url, '/api/apps/connections');
        const message = appRequests.connections.parse(JSON.parse(String(options.body)));
        actions.push(message.action);
        const input = message.action === 'saveConnection' ? message.input : message;
        assert.ok('fields' in input);
        assert.deepEqual(input.fields, fields);
        assert.deepEqual(input.network, network);
        assert.ok(!('handle' in input));
        return Response.json({ result: {} });
    });
    await client.testConnection(appId, '', fields, network);
    await client.saveConnection({ appId, name: 'Direct', handle: '', remote: fields, network });
    assert.deepEqual(actions, ['testConnection', 'saveConnection']);
});

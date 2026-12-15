import assert from 'node:assert/strict';
import { getEventListeners, once } from 'node:events';
import test from 'node:test';
import { createDoryApp } from '../dist/index.js';

const host = 'http://127.0.0.1:3010';
function frame(t) {
    const parent = {
        postMessage(data, target) {
            assert.deepEqual(data, { type: 'dory:hello', hostApi: 1 });
            assert.equal(target, '*');
        },
    };
    globalThis.window = Object.assign(new EventTarget(), { parent });
    t.after(() => {
        delete globalThis.window;
    });
    return (origin = host, source = parent, hostApi = 1) => {
        const { port1, port2 } = new MessageChannel();
        t.after(() => {
            port1.close();
            port2.close();
        });
        window.dispatchEvent(Object.assign(new Event('message'), { source, origin, data: { type: 'dory:connect', hostApi }, ports: [port1] }));
        return port2;
    };
}

test('the parent and the protocol version are checked before accepting exactly one channel', async t => {
    const send = frame(t);
    const opening = createDoryApp();
    send('http://localhost:80.example');
    send('https://untrusted.invalid');
    send(host, {});
    send(host, window.parent, 2);
    const port = send('http://localhost:3020');
    send();
    const app = await opening;
    assert.equal(getEventListeners(window, 'message').length, 0);
    const replies = [
        ['ready', {}, undefined],
        ['getContext', {}, { name: 'A' }],
        ['listTables', {}, ['products']],
        ['describeTable', { table: 'products' }, [{ name: 'id', type: 'int' }]],
        ['scan', { table: 'products', limit: 50 }, { rows: [{ id: 1 }], nextOffset: 1, hasMore: false }],
        ['invoke', { method: 'distance', args: { id: 1 } }, [2]],
        ['openView', { view: 'dory.explorer' }, undefined],
        ['saveViewState', { state: { offset: 1 } }, undefined],
    ];
    const calls = Promise.all([
        app.ready(),
        app.getContext(),
        app.catalog.listTables(),
        app.catalog.describeTable('products'),
        app.data.scan({ table: 'products', limit: 50 }),
        app.driver.invoke('distance', { id: 1 }),
        app.workspace.openView({ view: 'dory.explorer' }),
        app.workspace.saveViewState({ offset: 1 }),
    ]);
    const ids = [];
    for (const [method, params] of replies) {
        const [request] = await once(port, 'message');
        assert.deepEqual(request, { id: request.id, method, params });
        ids.push(request.id);
    }
    assert.equal(new Set(ids).size, replies.length);
    for (let i = replies.length - 1; i >= 0; i--) port.postMessage({ id: ids[i], result: replies[i][2] });
    assert.deepEqual(
        await calls,
        replies.map(item => item[2]),
    );
    app.dispose();
});

test('expired, aborted and stale requests do not deliver data', async t => {
    const send = frame(t);
    await assert.rejects(createDoryApp({ timeoutMs: 5 }), { name: 'TimeoutError' });
    const controller = new AbortController();
    const handshake = createDoryApp({ signal: controller.signal });
    controller.abort();
    await assert.rejects(handshake, { name: 'AbortError' });
    assert.equal(getEventListeners(window, 'message').length, 0);
    const opening = createDoryApp();
    const port = send();
    const app = await opening;
    const scan = new AbortController();
    const reading = app.data.scan({ table: 'x' }, { signal: scan.signal });
    const [{ id }] = await once(port, 'message');
    scan.abort();
    await assert.rejects(reading, { name: 'AbortError' });
    assert.deepEqual((await once(port, 'message'))[0], { id, type: 'cancel' });
    port.postMessage({ id, result: { rows: [] } });
    const expired = app.ready({ timeoutMs: 10 });
    const [req] = await once(port, 'message');
    await assert.rejects(expired, { name: 'TimeoutError' });
    assert.deepEqual((await once(port, 'message'))[0], { id: req.id, type: 'cancel' });
    const closed = app.catalog.listTables();
    app.dispose();
    app.dispose();
    await assert.rejects(closed, /closed/);
    await assert.rejects(app.ready(), /closed/);
    assert.equal(getEventListeners(window, 'pagehide').length, 0);
});

test('theme events, host failures and page teardown', async t => {
    const send = frame(t);
    const opening = createDoryApp();
    const port = send();
    const app = await opening;
    const changes = [];
    const unsubscribe = app.onThemeChange(theme => changes.push(theme));
    const denied = app.driver.invoke('missing', {});
    const [{ id }] = await once(port, 'message');
    port.postMessage({ type: 'theme', theme: 'dark' });
    port.postMessage({ type: 'theme', theme: 'bogus' });
    port.postMessage({ id, error: 'Permission denied' });
    await assert.rejects(denied, /Permission denied/);
    unsubscribe();
    port.postMessage({ type: 'theme', theme: 'light' });
    const ready = app.ready();
    port.postMessage({ id: (await once(port, 'message'))[0].id });
    await ready;
    assert.deepEqual(changes, ['dark']);
    window.dispatchEvent(new Event('pagehide'));
    await assert.rejects(app.ready(), /closed/);
});

import assert from 'node:assert/strict';
import { getEventListeners, once } from 'node:events';
import test from 'node:test';
import { createDoryApp, parseThemeTokens } from '../dist/index.js';

const host = 'http://127.0.0.1:3010';
function frame(t) {
    const parent = {
        postMessage(data, target) {
            assert.deepEqual(data, { type: 'dory:hello', apiVersion: 1 });
            assert.equal(target, '*');
        },
    };
    globalThis.window = Object.assign(new EventTarget(), { parent });
    t.after(() => {
        delete globalThis.window;
    });
    return (origin = host, source = parent, apiVersion = 1) => {
        const { port1, port2 } = new MessageChannel();
        t.after(() => {
            port1.close();
            port2.close();
        });
        window.dispatchEvent(Object.assign(new Event('message'), { source, origin, data: { type: 'dory:connect', apiVersion }, ports: [port1] }));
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
    assert.deepEqual(Object.keys(app).sort(), ['ai', 'app', 'backend', 'catalog', 'data', 'driver', 'storage', 'views', 'workspace']);
    assert.deepEqual(Object.keys(app.workspace).sort(), ['openSqlConsole', 'openView', 'saveResults']);
    const scope = { purpose: 'embedding', modelId: 'model-id', revision: '1', table: 'products', version: 3, column: 'vector', text: 'apple' };
    const replies = [
        ['ai.openSettings', {}, undefined],
        ['ai.authorize', scope, false],
        ['ready', {}, undefined],
        ['getContext', {}, { connectionName: 'A', appType: 'datasource', capabilities: ['data.scan'] }],
        ['getContext', {}, { availableBuiltinViews: ['dory.sql-console', 'dory.explorer'] }],
        ['getViewState', {}, { offset: 12 }],
        ['listTables', {}, ['products']],
        ['describeTable', { table: 'products' }, [{ name: 'id', type: 'int' }]],
        ['scan', { table: 'products', limit: 50 }, { rows: [{ id: 1 }], nextOffset: 1, hasMore: false }],
        ['invoke', { method: 'distance', args: { id: 1 } }, [2]],
        ['pluginTask', { op: 'status' }, { task: null }],
        ['pluginTask', { op: 'change', change: { method: 'delete', params: { table: 'products', id: 'item', version: 'v2' } } }, { verdict: 'matched' }],
        ['openView', { view: 'dory.explorer' }, undefined],
        ['openView', { view: 'dory.sql-console', params: { table: 'products', version: 3 } }, undefined],
        ['saveResults', { name: 'issues', columns: ['id'], rows: [{ id: 42 }] }, undefined],
        ['saveViewState', { state: { offset: 1 } }, undefined],
    ];
    const calls = Promise.all([
        app.ai.openSettings(),
        app.ai.authorize(scope),
        app.app.ready(),
        app.app.getContext(),
        app.app.getContext(),
        app.storage.get(),
        app.catalog.listTables(),
        app.catalog.describeTable('products'),
        app.data.scan({ table: 'products', limit: 50 }),
        app.driver.invoke('distance', { id: 1 }),
        app.driver.task({ op: 'status' }),
        app.driver.mutate({ method: 'delete', params: { table: 'products', id: 'item', version: 'v2' } }),
        app.workspace.openView({ view: 'dory.explorer' }),
        app.workspace.openView({ view: 'dory.sql-console', params: { table: 'products', version: 3 } }),
        app.workspace.saveResults({ name: 'issues', columns: ['id'], rows: [{ id: 42 }] }),
        app.storage.set({ offset: 1 }),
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
    app.app.dispose();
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
    const expired = app.app.ready({ timeoutMs: 10 });
    const [req] = await once(port, 'message');
    await assert.rejects(expired, { name: 'TimeoutError' });
    assert.deepEqual((await once(port, 'message'))[0], { id: req.id, type: 'cancel' });
    const closed = app.catalog.listTables();
    app.app.dispose();
    app.app.dispose();
    await assert.rejects(closed, /closed/);
    await assert.rejects(app.app.ready(), /closed/);
    assert.equal(getEventListeners(window, 'pagehide').length, 0);
});

test('theme events, host failures and page teardown', async t => {
    const send = frame(t);
    const opening = createDoryApp();
    const port = send();
    const app = await opening;
    const changes = [];
    const unsubscribe = app.app.onThemeChange(theme => changes.push(theme));
    const denied = app.driver.invoke('missing', {});
    const [{ id }] = await once(port, 'message');
    port.postMessage({ type: 'theme', theme: 'dark' });
    port.postMessage({ type: 'theme', theme: 'bogus' });
    port.postMessage({ id, error: 'Permission denied' });
    await assert.rejects(denied, /Permission denied/);
    unsubscribe();
    port.postMessage({ type: 'theme', theme: 'light' });
    const ready = app.app.ready();
    port.postMessage({ id: (await once(port, 'message'))[0].id });
    await ready;
    assert.deepEqual(changes, ['dark']);
    window.dispatchEvent(new Event('pagehide'));
    await assert.rejects(app.app.ready(), /closed/);
});

test('only public theme variables with resolved values cross the bridge', () => {
    const valid = {
        '--primary': 'oklch(62.7% 0.194 149.214)',
        '--accent': 'oklch(.627 .194 149.214)',
        '--border': 'oklch(1 0 0 / 10%)',
        '--background': '#ffffffff',
        '--foreground': 'rgb(20, 20, 20)',
        '--radius': '0.625rem',
        '--app-font-size': '16px',
        '--font-sans': 'fontSans, "fontSans Fallback"',
        '--font-mono': '"fontMono", monospace',
        '--editor-font-family': "'JetBrains Mono', Monaco, Menlo, Consolas, monospace",
        '--editor-line-height': '18px',
        '--font-weight-medium': '500',
        '--font-synthesis-weight': 'none',
        '--text-sm': '.8rem',
        '--text-sm--line-height': '1.428571',
        '--spacing': '.222222rem',
        '--app-shadow': 'none',
    };
    assert.deepEqual(
        parseThemeTokens({
            ...valid,
            '--private': 'white',
            'background-image': 'url(https://example.org)',
            '--input': 'url(https://example.org)',
            '--ring': 'var(--private)',
            '--muted': 'red; background: black',
            '--card': '12px',
            '--code': 'oklch(1 0 0) !important',
            '--chart-1': ['#123'],
        }),
        valid,
    );
    assert.deepEqual(parseThemeTokens({ '--radius': '0', '--app-font-size': 'white' }), { '--radius': '0' });
    for (const input of [null, false, 'red', []]) assert.equal(parseThemeTokens(input), undefined);
});

test('font and layout tokens never contain CSS references, URLs, declarations or expressions', () => {
    for (const value of ['url(https://example.org)', 'x; background: red', 'var(--private)', 'Arial !important', 'calc(12px + 1em)', '"Sans"{}', 'a'.repeat(129)]) {
        assert.deepEqual(
            parseThemeTokens({
                '--font-sans': value,
                '--editor-font-family': value,
                '--text-sm': value,
                '--font-weight-medium': value,
                '--app-line-height': value,
                '--app-shadow': value,
            }),
            {},
        );
    }
});

test('initial context and same-mode theme events update the document and restore prior inline values on disposal', async t => {
    const values = new Map([['--primary', ['#000', 'important']]]);
    const style = {
        getPropertyValue: name => values.get(name)?.[0] ?? '',
        getPropertyPriority: name => values.get(name)?.[1] ?? '',
        setProperty: (name, value, priority = '') => values.set(name, [value, priority]),
        removeProperty: name => values.delete(name),
    };
    globalThis.document = { documentElement: { style } };
    t.after(() => {
        delete globalThis.document;
    });
    const send = frame(t);
    const opening = createDoryApp();
    const port = send();
    const app = await opening;
    const context = app.app.getContext();
    const [{ id }] = await once(port, 'message');
    const palette = { '--primary': '#65a30d', '--radius': '0.6rem', '--font-sans': 'fontSans', '--text-sm': '0.8rem' };
    port.postMessage({ id, result: { theme: 'light', themeTokens: { ...palette, '--private': '#eee' } } });
    assert.deepEqual((await context).themeTokens, palette);
    assert.equal(style.getPropertyValue('--primary'), '#65a30d');
    assert.equal(style.getPropertyValue('--radius'), '0.6rem');
    assert.equal(style.getPropertyValue('--font-sans'), 'fontSans');
    assert.equal(style.getPropertyValue('--private'), '');

    const changed = new Promise(resolve => {
        app.app.onThemeChange((theme, themeTokens) => resolve({ theme, themeTokens, primary: style.getPropertyValue('--primary') }));
    });
    port.postMessage({ type: 'theme', theme: 'light', themeTokens: { '--primary': '#b85a00', '--input': 'var(--private)', '--card': '#fafafa' } });
    assert.deepEqual(await changed, { theme: 'light', themeTokens: { '--primary': '#b85a00', '--card': '#fafafa' }, primary: '#b85a00' });
    assert.equal(style.getPropertyValue('--radius'), '');
    assert.equal(style.getPropertyValue('--font-sans'), '');
    assert.equal(style.getPropertyValue('--text-sm'), '');
    app.app.dispose();
    assert.deepEqual([...values], [['--primary', ['#000', 'important']]]);
});

test('the SDK works with or without theme tokens and a DOM', async t => {
    const send = frame(t);
    const opening = createDoryApp();
    const port = send();
    const app = await opening;
    for (const result of [{ theme: 'dark' }, { theme: 'light', themeTokens: { '--foreground': '#111' } }]) {
        const context = app.app.getContext();
        const [{ id }] = await once(port, 'message');
        port.postMessage({ id, result });
        assert.deepEqual(await context, result);
    }
    app.app.dispose();
});

test('connection apps use the same channel and send structured requests only', async t => {
    const connect = frame(t);
    const pending = createDoryApp();
    const port = connect();
    const app = await pending;
    const requests = [];
    port.onmessage = ({ data }) => {
        requests.push([data.method, data.params]);
        port.postMessage({ id: data.id, result: null });
    };
    const source = { database: 'otel', schema: 'main', table: 'events' };
    const query = { viewId: crypto.randomUUID(), from: 0, to: 120 };
    await app.app.ready();
    await app.catalog.listDatabases();
    await app.catalog.listTables({ database: 'otel', schema: 'main' });
    await app.catalog.describeTable(source);
    await app.catalog.preview(source);
    await app.views.list();
    await app.data.query(query);
    await app.data.aggregate({ ...query, kind: 'histogram' });
    await app.data.explainQuery(query);
    await app.workspace.openSqlConsole(query);
    await app.storage.set({ scroll: 10 }, { viewId: query.viewId });
    await app.storage.get({ viewId: query.viewId });
    assert.deepEqual(requests, [
        ['ready', {}],
        ['listDatabases', {}],
        ['listTables', { database: 'otel', schema: 'main' }],
        ['describeTable', source],
        ['preview', source],
        ['listViews', {}],
        ['query', query],
        ['aggregate', { ...query, kind: 'histogram' }],
        ['explainQuery', query],
        ['openSqlConsole', query],
        ['saveViewState', { state: { scroll: 10 }, viewId: query.viewId }],
        ['getViewState', { viewId: query.viewId }],
    ]);
    app.app.dispose();
});

test('getTheme and getLocale use the current session and live theme without another handshake', async t => {
    const send = frame(t);
    const opening = createDoryApp();
    const port = send();
    const { app } = await opening;
    let calls = 0;
    port.onmessage = ({ data }) => {
        calls++;
        assert.equal(data.method, 'getContext');
        port.postMessage({ id: data.id, result: { theme: 'light', locale: 'zh-CN' } });
    };
    assert.equal(await app.getLocale(), 'zh-CN');
    assert.equal(await app.getTheme(), 'light');
    const changed = new Promise(resolve => app.onThemeChange(resolve));
    port.postMessage({ type: 'theme', theme: 'dark' });
    await changed;
    assert.equal(await app.getTheme(), 'dark');
    assert.equal(calls, 1);
    app.dispose();
    await assert.rejects(app.getTheme(), /closed/);
    await assert.rejects(app.getLocale(), /closed/);
});

test('Backend unary calls support ordered, acknowledged progress and final results', async t => {
    const send = frame(t);
    const opening = createDoryApp();
    const port = send();
    const app = await opening;
    const changes = [];
    const task = app.backend.invoke('count', { limit: 10 }, { onProgress: value => changes.push(value) });
    const [req] = await once(port, 'message');
    assert.deepEqual(req, { id: req.id, method: 'backend', params: { method: 'count', input: { limit: 10 }, stream: false } });
    port.postMessage({ id: req.id, event: { type: 'progress', seq: 0, value: 0.5 } });
    assert.deepEqual((await once(port, 'message'))[0], { id: req.id, type: 'ack', seq: 0 });
    assert.deepEqual(changes, [0.5]);
    port.postMessage({ id: req.id, result: 42 });
    assert.equal(await task, 42);
    app.app.dispose();
    await assert.rejects(app.backend.invoke('count', {}), /closed/);
});
test('Backend streams apply backpressure and cancel if consumers return early', async t => {
    const send = frame(t);
    const opening = createDoryApp();
    const port = send();
    const app = await opening;
    const stream = app.backend.stream('summarize', {});
    const reading = stream.next();
    const [{ id, params }] = await once(port, 'message');
    assert.deepEqual(params, { method: 'summarize', input: {}, stream: true });
    const message = { type: 'chunk', seq: 0, value: 'hello' };
    port.postMessage({ id, event: message });
    assert.deepEqual((await reading).value, message);
    const more = stream.next();
    assert.deepEqual((await once(port, 'message'))[0], { id, type: 'ack', seq: 0 });
    port.postMessage({ id, result: 'end' });
    assert.deepEqual((await more).value, { type: 'result', seq: 1, value: 'end' });
    assert.ok((await stream.next()).done);
    const task = app.backend.stream('again', {});
    const first = task.next();
    const [req] = await once(port, 'message');
    port.postMessage({ id: req.id, event: message });
    await first;
    await task.return();
    assert.deepEqual((await once(port, 'message'))[0], { id: req.id, type: 'cancel' });
    app.app.dispose();
});
test('Backend streams cancel on invalid sequence, AbortSignal and teardown', async t => {
    const send = frame(t);
    const opening = createDoryApp();
    const port = send();
    const app = await opening;
    const bad = app.backend.stream('bad', {}).next();
    const [{ id }] = await once(port, 'message');
    port.postMessage({ id, event: { seq: 1, type: 'chunk', value: 'out of order' } });
    await assert.rejects(bad, /INVALID_BACKEND_SEQUENCE/);
    assert.deepEqual((await once(port, 'message'))[0], { type: 'cancel', id });
    const signal = new AbortController();
    const abort = app.backend.stream('test', {}, { signal: signal.signal }).next();
    const [request] = await once(port, 'message');
    signal.abort();
    await assert.rejects(abort, { name: 'AbortError' });
    assert.deepEqual((await once(port, 'message'))[0], { type: 'cancel', id: request.id });
    const closed = app.backend.stream('test', {}).next();
    await once(port, 'message');
    app.app.dispose();
    await assert.rejects(closed, /closed/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { serverAppsClient } from '../../lib/apps/http';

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

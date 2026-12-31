import assert from 'node:assert/strict';
import test from 'node:test';
import { probeDesktopRuntime } from '../../main/local-runtime.js';

test('Desktop requires a private health response with the privacy capability', async t => {
    const state = { baseUrl: 'http://127.0.0.1:1', secret: 'synthetic-runtime-secret' };
    let aiUsagePrivacy: number | undefined;
    t.mock.method(globalThis, 'fetch', async (url: string, params: RequestInit) => {
        assert.equal(url, state.baseUrl + '/api/health');
        assert.equal(new Headers(params.headers).get('x-dory-runtime-secret'), state.secret);
        return Response.json({ ok: true, protocolVersion: 1, aiUsagePrivacy });
    });
    await assert.rejects(probeDesktopRuntime(state), /restart/);
    aiUsagePrivacy = 1;
    assert.equal(await probeDesktopRuntime(state), true);
});

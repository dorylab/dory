import assert from 'node:assert/strict';
import test from 'node:test';
import { GET } from '../../app/api/health/route';

test('only authenticated local runtime probes receive the privacy capability', async t => {
    const env = process.env;
    process.env = { ...env, DORY_LOCAL_RUNTIME_SECRET: 'test-runtime-secret' };
    t.after(() => {
        process.env = env;
    });
    const health = (secret: string) => GET(new Request('http://localhost/api/health', { headers: { 'x-dory-runtime-secret': secret } })).json();
    assert.deepEqual(await health('wrong'), { ok: true, service: 'dory' });
    assert.deepEqual(await health('test-runtime-secret'), { ok: true, service: 'dory', protocolVersion: 1, aiUsagePrivacy: 1, pid: process.pid });
});

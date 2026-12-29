import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { MockLanguageModelV4 } from 'ai/test';
import type { LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import type { AiUsageRecord } from '../../lib/ai/gateway';

const require = createRequire(import.meta.url);
const filename = require.resolve('server-only');
require.cache[filename] = { id: filename, filename, loaded: true, exports: {} } as NodeJS.Module;
const { generateText } = await import('../../lib/ai/gateway');
const { createDoryCloudProxyLanguageModel } = await import('../../lib/ai/agents/cloud-proxy-model');
const sentinel = 'private_memory_sample';
const response: LanguageModelV4GenerateResult = {
    finishReason: { unified: 'stop', raw: 'stop' },
    content: [{ type: 'text', text: sentinel }],
    usage: {
        inputTokens: { total: 7, noCache: 7, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 3, text: 3, reasoning: 0 },
        raw: { private: sentinel },
    },
    warnings: [],
};

test('private generations retain usage and status without traces, debug input, raw usage or error payload', async () => {
    const writes: AiUsageRecord[] = [];
    const debug: unknown[] = [];
    const traces: unknown[] = [];
    const options = {
        prompt: sentinel,
        instructions: sentinel,
        context: { feature: 'memory_learning' },
        captureContent: false,
        maxRetries: 0,
        debug: {
            onDebug: (record: unknown) => {
                debug.push(record);
            },
        },
        meter: {
            onWrite: (record: AiUsageRecord) => {
                writes.push(record);
            },
            onTrace: (record: unknown) => {
                traces.push(record);
            },
        },
    };
    const ok = new MockLanguageModelV4({ doGenerate: response });
    await generateText({ ...options, model: ok });
    const fail = new MockLanguageModelV4({
        doGenerate: async () => {
            throw new Error(sentinel);
        },
    });
    await assert.rejects(generateText({ ...options, model: fail }));
    assert.equal(ok.doGenerateCalls.length, 1);
    assert.equal(fail.doGenerateCalls.length, 1);
    assert.equal(writes[0].usage?.inputTokens, 7);
    assert.equal(writes[0].usage?.outputTokens, 3);
    assert.deepEqual(
        writes.map(item => item.status),
        ['ok', 'error'],
    );
    assert.deepEqual(traces, []);
    assert.ok(!JSON.stringify({ writes, debug }).includes(sentinel));
});

test('Desktop private requests cannot fall back to the legacy hosted prompt field', async t => {
    const calls: Record<string, unknown>[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: unknown, options: RequestInit) => {
        calls.push(JSON.parse(String(options.body)));
        return Response.json(response);
    });
    const model = createDoryCloudProxyLanguageModel({ baseUrl: 'https://example.invalid', role: 'action', captureContent: false });
    const prompt = [{ role: 'user' as const, content: [{ type: 'text' as const, text: sentinel }] }];
    await model.doGenerate({ prompt });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].callOptions, undefined);
    assert.deepEqual(calls[0].privateCallOptions, { prompt });
});

test('Desktop guest never replays a confirmed private generation after a 401', async t => {
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { guestAuthorization, setDesktopAiConsent } = await import('../../lib/ai/desktop-guest-store');
    const folder = await mkdtemp(join(tmpdir(), 'memory-guest-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const snapshot = join(folder, 'mock.json');
    const baseUrl = 'https://example.invalid';
    setDesktopAiConsent(snapshot, 'guest', baseUrl, true);
    const guestAuth = guestAuthorization(snapshot, 'guest', baseUrl);
    let posts = 0;
    t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
        if (String(url).endsWith('session')) return Response.json({ token: 'mock', expiresAt: new Date(Date.now() + 600000).toISOString() });
        posts++;
        const body = JSON.parse(String(init.body));
        assert.ok(body.privateCallOptions && !body.callOptions && body.singleGeneration);
        return new Response(null, { status: 401, headers: { 'x-dory-model-error-code': 'AI_GUEST_AUTH_REQUIRED' } });
    });
    const model = createDoryCloudProxyLanguageModel({ baseUrl, role: 'action', captureContent: false, singleGeneration: true, guestAuth });
    await assert.rejects(async () => model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: sentinel }] }] }), /AI_GUEST_AUTH_REQUIRED/);
    assert.equal(posts, 1);
});

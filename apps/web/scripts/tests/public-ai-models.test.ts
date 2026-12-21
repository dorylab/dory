import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const stub = require.resolve('server-only');
require.cache[stub] = { id: stub, filename: stub, loaded: true, exports: {} } as NodeJS.Module;

const { GET } = await import('@/app/api/ai/guest/models/route');
const { fetchPublicModelNames } = await import('@/lib/server/organization-ai-providers/public-models');

test('only the guest-enabled cloud publishes model names, never private routes or credentials', async t => {
    Object.assign(process.env, {
        DORY_RUNTIME: 'web',
        DORY_GUEST_AI_ENABLED: 'false',
        DORY_AI_PROVIDER: 'cloudflare',
        DORY_AI_MODEL: 'private/secret',
        DORY_AI_CF_ACCOUNT_ID: 'account',
        DORY_AI_CF_GATEWAY: 'gateway',
        DORY_AI_CF_AIG_TOKEN: 'test-catalog-key',
    });
    assert.equal((await GET()).status, 404);
    process.env.DORY_GUEST_AI_ENABLED = 'true';
    const row = { model_id: 'example/tools', name: 'Public model', task: 'Text Generation', request_formats: ['chat-completions'], tags: ['Function Calling'] };
    t.mock.method(globalThis, 'fetch', async (input: URL) =>
        Response.json({
            success: true,
            result: input.pathname.endsWith('/search')
                ? []
                : [
                      row,
                      { ...row, model_id: 'private/secret', name: 'Secret model', private: true },
                      { ...row, model_id: 'openai/o3', name: 'Retired model' },
                      { ...row, model_id: 'example/no-tools', name: 'No tools', metadata: { 'Function Calling': 'No' } },
                  ],
        }),
    );
    assert.deepEqual(await (await GET()).json(), { models: ['Public model'] });
    process.env.DORY_AI_PROVIDER = 'openai';
    process.env.DORY_AI_API_KEY = 'test-key';
    assert.deepEqual(await (await GET()).json(), { models: [] });
    process.env.DORY_RUNTIME = 'desktop';
    assert.equal((await GET()).status, 404);
});

test('the public preview leads with the hosted default when it is available', async t => {
    Object.assign(process.env, {
        DORY_RUNTIME: 'web',
        DORY_GUEST_AI_ENABLED: 'true',
        DORY_AI_PROVIDER: 'cloudflare',
        DORY_AI_CF_ACCOUNT_ID: 'account',
        DORY_AI_CF_GATEWAY: 'gateway',
        DORY_AI_CF_AIG_TOKEN: 'test-hosted-default',
    });
    delete process.env.DORY_AI_MODEL;
    const row = { task: 'Text Generation', request_formats: ['responses'], tags: ['Function Calling'] };
    t.mock.method(globalThis, 'fetch', async (input: URL) =>
        Response.json({
            success: true,
            result: input.pathname.endsWith('/search')
                ? []
                : [
                      { ...row, model_id: 'openai/gpt-6.2-astra' },
                      { ...row, model_id: 'openai/gpt-6.2-sol' },
                  ],
        }),
    );
    assert.deepEqual(await (await GET()).json(), { models: ['GPT-6.2 Sol', 'GPT-6.2 Astra'] });
});

test('desktop only requests the public catalog and handles offline or invalid responses', async t => {
    process.env.DORY_CLOUD_API_URL = 'https://cloud.invalid/api';
    const signal = new AbortController().signal;
    const fetchMock = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
        assert.equal(url.href, 'https://cloud.invalid/api/ai/guest/models');
        assert.equal(init.credentials, 'omit');
        assert.equal(init.headers, undefined);
        return Response.json({ models: ['Example', 'Example'], private: 'ignored' });
    });
    assert.deepEqual(await fetchPublicModelNames(signal), ['Example']);
    fetchMock.mock.mockImplementation(async () => Response.json({ models: [{ key: 'private' }] }));
    assert.deepEqual(await fetchPublicModelNames(signal), []);
    fetchMock.mock.mockImplementation(async () => {
        throw new Error('offline');
    });
    assert.deepEqual(await fetchPublicModelNames(signal), []);
});

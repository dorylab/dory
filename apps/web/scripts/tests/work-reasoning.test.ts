import assert from 'node:assert/strict';
import test from 'node:test';
import { createAnthropicProvider } from '../../lib/ai/model/providers/anthropic';
import { createCloudflareGatewayProvider } from '../../lib/ai/model/providers/cloudflare';
import { createGoogleProvider } from '../../lib/ai/model/providers/google';
import { createXaiProvider } from '../../lib/ai/model/providers/xai';
import { createOpenAIProvider } from '../../lib/ai/model/providers/openai';
import { createOpenAICompatibleProvider } from '../../lib/ai/model/providers/openai-compatible';
import { validateWorkEffort, workReasoningLevels } from '../../lib/ai/model/work-reasoning';

test('Work only accepts effort levels supported by the resolved provider and model', () => {
    assert.deepEqual(workReasoningLevels('openai', 'gpt-5.2'), ['none', 'low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(workReasoningLevels('openai-compatible', 'openai/gpt-6.3-astra'), ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.deepEqual(workReasoningLevels('google', 'gemini-3-flash-preview'), ['minimal', 'low', 'medium', 'high']);
    assert.deepEqual(workReasoningLevels('xai', 'grok-4.7'), ['low', 'medium', 'high', 'xhigh']);
    assert.deepEqual(workReasoningLevels('openai', 'o3-mini'), ['low', 'medium', 'high']);
    for (const provider of ['openai', 'anthropic', 'google', 'openai-compatible']) assert.deepEqual(workReasoningLevels(provider, 'private-alias'), []);
    assert.deepEqual(workReasoningLevels('dory-guest', 'gpt-5.2'), []);
    assert.deepEqual(workReasoningLevels('openai', 'gpt-4o'), []);
    assert.throws(() => validateWorkEffort('max', workReasoningLevels('openai', 'gpt-5.2')), /Unsupported/);
    assert.throws(() => validateWorkEffort({ effort: 'high' }, ['high']), /Unsupported/);
    assert.equal(validateWorkEffort(null, ['high']), undefined);
});

test('Work reasoning reaches the provider-specific request body', async t => {
    const config = { apiKey: 'fixture', baseURL: 'https://example.test/v1' };
    const gateway = createCloudflareGatewayProvider({ accountId: 'fixture', gateway: 'work', apiKey: 'fixture', defaultProvider: 'openai' });
    const requests: unknown[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        const request = Array.isArray(body) ? body[0].query : body;
        requests.push(request.reasoning_effort ?? request.reasoning?.effort ?? request.output_config?.effort ?? request.generationConfig?.thinkingConfig?.thinkingLevel);
        return new Response('invalid', { status: 400 });
    });
    for (const model of [
        createXaiProvider({ apiKey: 'fixture', baseURL: 'https://api.x.ai/v1' }).chatModel('grok-4.7'),
        createOpenAIProvider(config).chatModel('gpt-5.2'),
        createOpenAIProvider(config).chatModel('gpt-6.3-astra'),
        createOpenAICompatibleProvider(config).chatModel('gpt-5.2'),
        createAnthropicProvider(config).chatModel('claude-opus-4-6'),
        createGoogleProvider(config).chatModel('gemini-3-flash-preview'),
        gateway.chatModel('openai/gpt-6.3-astra'),
        gateway.chatModel('openai/gpt-5.2'),
    ]) {
        await assert.rejects(async () => model.doGenerate({ reasoning: 'high', prompt: [{ role: 'user', content: [{ type: 'text', text: 'test' }] }] }));
        assert.equal(requests.at(-1), 'high', model.provider);
    }
    assert.equal(requests.length, 8);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { isStepCount, streamText, tool } from 'ai';
import { z } from 'zod';
import { getDefaultAiProviderBaseUrl, getDefaultAiProviderModel } from '@dory/ee/ai/provider-options';
import { createHostedCompatibleProvider } from '../../lib/ai/model/providers/hosted-compatible';

for (const provider of ['kimi', 'glm', 'minimax'] as const) {
    test(`${provider} streams tool calls and replays reasoning and tool results on the next step`, async t => {
        const modelId = getDefaultAiProviderModel(provider);
        const endpoint = getDefaultAiProviderBaseUrl(provider) + '/chat/completions';
        let requests = 0;
        t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL, init: RequestInit) => {
            assert.equal(String(input), endpoint);
            assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-key');
            const body = JSON.parse(String(init.body));
            assert.equal(body.model, modelId);
            assert.equal(body.temperature, undefined);
            assert.equal(body.tool_stream, provider === 'glm' ? true : undefined);
            assert.equal(body.reasoning_split, provider === 'minimax' ? true : undefined);

            const first = requests++ === 0;
            if (!first) {
                const assistant = body.messages.find((message: { role: string }) => message.role === 'assistant');
                assert.equal(assistant.reasoning_content, 'Checking the schema.');
                assert.equal(assistant.tool_calls[0].id, 'call_1');
                assert.equal(body.messages.at(-1).tool_call_id, 'call_1');
            }
            const deltas = first
                ? [{ reasoning_content: 'Checking the schema.' }, { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }]
                : [{ content: 'OK' }];
            const chunks = deltas.map((delta, i) => ({ choices: [{ index: 0, delta, finish_reason: i === deltas.length - 1 ? (first ? 'tool_calls' : 'stop') : null }] }));
            return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
        });
        const result = streamText({
            model: createHostedCompatibleProvider(provider, { apiKey: 'test-key' }).chatModel(modelId),
            prompt: 'Use lookup, then reply OK.',
            tools: { lookup: tool({ inputSchema: z.object({}), execute: async () => 'schema' }) },
            stopWhen: isStepCount(2),
            temperature: 0,
            maxRetries: 0,
        });
        assert.equal(await result.text, 'OK');
        assert.equal(requests, 2);
    });

    test(`${provider} respects custom endpoints and propagates API errors`, async t => {
        t.mock.method(globalThis, 'fetch', (input: RequestInfo | URL) => {
            assert.equal(String(input), 'https://example.test/v1/chat/completions');
            return Response.json({ error: { message: 'model retired' } }, { status: 404 });
        });
        const model = createHostedCompatibleProvider(provider, { apiKey: 'test-key', baseURL: 'https://example.test/v1/chat/completions/' }).chatModel('retired');
        await assert.rejects(async () => model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'OK' }] }] }), { statusCode: 404 });
        assert.throws(() => createHostedCompatibleProvider(provider, { apiKey: null }), /API_KEY is required/);
    });
}

import assert from 'node:assert/strict';
import test from 'node:test';

import { createXaiProvider } from '../../lib/ai/model/providers/xai';

const prompt = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Hello' }] }];
const call = { type: 'function_call', id: 'fc_42', call_id: 'call_42', name: 'lookup', arguments: '{}' };
const responsesEvents = [
    { type: 'response.output_text.delta', item_id: 'msg_42', output_index: 0, content_index: 0, delta: 'Hello' },
    { type: 'response.output_item.added', output_index: 1, item: { ...call, arguments: '' } },
    { type: 'response.function_call_arguments.delta', item_id: 'fc_42', output_index: 1, delta: '{}' },
    { type: 'response.output_item.done', output_index: 1, item: call },
    { type: 'response.completed', response: { id: 'resp_42', object: 'response', status: 'completed', output: [call] } },
];
const completionEvents = [
    { choices: [{ index: 0, delta: { content: 'Hello' } }] },
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_42', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] },
];

for (const [baseURL, endpoint, events] of [
    [undefined, 'https://api.x.ai/v1/responses', responsesEvents],
    ['https://api.x.ai/v1/', 'https://api.x.ai/v1/responses', responsesEvents],
    ['https://gateway.example.test/xai/v1/chat/completions/', 'https://gateway.example.test/xai/v1/chat/completions', completionEvents],
] as const) {
    test(`xAI streams text and tool calls through ${baseURL ?? 'the default endpoint'}`, async t => {
        const previousURL = process.env.DORY_AI_URL;
        delete process.env.DORY_AI_URL;
        t.after(() => {
            if (previousURL !== undefined) process.env.DORY_AI_URL = previousURL;
        });
        t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init: RequestInit) => {
            assert.equal(String(input), endpoint);
            assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-key');
            assert.equal(JSON.parse(String(init.body)).model, 'grok-fixture');
            return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
        });
        const model = createXaiProvider({ apiKey: 'fixture-key', baseURL }).chatModel('grok-fixture');
        const { stream } = await model.doStream({ prompt });
        const parts = await Array.fromAsync(stream);
        assert.ok(parts.some(part => part.type === 'text-delta' && part.delta === 'Hello'));
        assert.ok(parts.some(part => part.type === 'tool-call' && part.toolName === 'lookup' && part.input === '{}'));
        assert.ok(!parts.some(part => part.type === 'error'));
    });
}

test('xAI propagates provider HTTP errors', async t => {
    t.mock.method(globalThis, 'fetch', () => Response.json({ error: { message: 'test rejection' } }, { status: 403 }));
    for (const baseURL of ['https://api.x.ai/v1', 'https://gateway.example.test/v1']) {
        const model = createXaiProvider({ apiKey: 'fixture-key', baseURL }).chatModel('grok-fixture');
        await assert.rejects(async () => model.doGenerate({ prompt }), { statusCode: 403 });
    }
});

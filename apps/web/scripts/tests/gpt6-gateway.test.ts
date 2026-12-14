import assert from 'node:assert/strict';
import test from 'node:test';

import { createCloudflareGatewayProvider } from '../../lib/ai/model/providers/cloudflare';
import { createOpenAIProvider } from '../../lib/ai/model/providers/openai';
import { createOpenAICompatibleProvider } from '../../lib/ai/model/providers/openai-compatible';

const prompt = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Show top stories' }] }];
const tools = [{ type: 'function' as const, name: 'lookup', inputSchema: { type: 'object' as const, properties: {} } }];
const gateway = { accountId: 'fixture', gateway: 'work', apiKey: 'gateway-token', defaultProvider: 'openai' };

test('Cloudflare sends GPT-6 tools via OpenAI Responses with gateway credentials only', async t => {
    const call = { type: 'function_call', id: 'fc_42', call_id: 'call_42', name: 'lookup', arguments: '{}' };
    const events = [
        { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '', status: 'in_progress' } },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_42', output_index: 0, delta: '{}' },
        { type: 'response.output_item.done', output_index: 0, item: { ...call, status: 'completed' } },
        { type: 'response.completed', response: { id: 'resp_42', status: 'completed', output: [call], usage: { input_tokens: 12, output_tokens: 5 } } },
    ];
    const calls: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        assert.equal(String(url), 'https://gateway.ai.cloudflare.com/v1/fixture/work');
        assert.equal(new Headers(init.headers).get('cf-aig-authorization'), 'Bearer gateway-token');
        const [request] = JSON.parse(String(init.body));
        assert.equal(request.provider, 'openai');
        assert.equal(request.endpoint, 'v1/responses');
        assert.equal(new Headers(request.headers).has('authorization'), false);
        assert.equal(request.query.tools[0].name, 'lookup');
        assert.ok(request.query.input);
        assert.equal(request.query.reasoning_effort, undefined);
        calls.push(request.query.model);
        return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
    });
    const provider = createCloudflareGatewayProvider(gateway);
    const ids = ['gpt-6-luna', 'openai/gpt-6.1-sol', 'openai/gpt-6.2-astra', 'gpt-6.2-sol', 'openai/gpt-6.3-astra'];
    for (const id of ids) {
        const { stream } = await provider.chatModel(id).doStream({ prompt, tools });
        const parts = await Array.fromAsync(stream);
        assert.ok(parts.some(part => part.type === 'tool-call' && part.toolName === 'lookup' && part.input === '{}'));
        assert.ok(!parts.some(part => part.type === 'error'));
    }
    assert.deepEqual(
        calls,
        ids.map(id => id.replace(/^openai\//, '')),
    );
});

test('custom OpenAI and compatible gateways preserve the endpoint, model ID and HTTP error', async t => {
    const seen: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        seen.push(String(url) + ' ' + body.model);
        return Response.json({ error: { message: 'rejected' } }, { status: 400 });
    });
    const settings = { apiKey: 'fixture', baseURL: 'https://gateway.example.test/v1/chat/completions/' };
    const compatible = createOpenAICompatibleProvider(settings);
    for (const model of [createOpenAIProvider(settings).chatModel('gpt-6.1-sol'), compatible.chatModel('openai/gpt-6.3-astra'), compatible.chatModel('other/gpt-6-sol')])
        await assert.rejects(async () => model.doGenerate({ prompt, tools }), { statusCode: 400 });
    assert.deepEqual(seen, [
        'https://gateway.example.test/v1/responses gpt-6.1-sol',
        'https://gateway.example.test/v1/responses openai/gpt-6.3-astra',
        'https://gateway.example.test/v1/chat/completions other/gpt-6-sol',
    ]);
});

test('other Cloudflare models keep the unified chat transport', () => {
    const provider = createCloudflareGatewayProvider(gateway);
    for (const id of ['openai/gpt-5.4-mini', 'openai/gpt-60', 'other/gpt-6-sol']) assert.equal(provider.chatModel(id).provider, 'Unified.chat');
});

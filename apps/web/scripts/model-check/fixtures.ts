import assert from 'node:assert/strict';
import type { Route } from './probe';

const args = '{"key":"sample"}';
const id = 'call_fixture';
const reasoning = 'fixture reasoning';

function sse(events: unknown[], done = false) {
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + (done ? 'data: [DONE]\n\n' : ''), {
        headers: { 'content-type': 'text/event-stream' },
    });
}

// Transport fixtures exercise the real provider's encoder, stream decoder and next-step history.
export function fixture(route: Route, input: string, init: RequestInit, final: boolean, marker: string) {
    const envelope = JSON.parse(String(init.body));
    const headers = new Headers(init.headers);
    const url = new URL(input);
    const body = Array.isArray(envelope) ? envelope[0].query : envelope;
    const history = JSON.stringify(body.messages ?? body.input ?? body.contents);
    const gateway = route.provider === 'cloudflare';
    const google = route.provider === 'google';
    const anthropic = route.provider === 'anthropic';
    assert.equal(
        headers.get(gateway ? 'cf-aig-authorization' : google ? 'x-goog-api-key' : anthropic ? 'x-api-key' : 'authorization'),
        google || anthropic ? 'fixture' : 'Bearer fixture',
        'auth',
    );
    if (gateway) {
        assert.equal(url.host, 'gateway.ai.cloudflare.com', 'gateway');
        if (route.catalog) {
            assert.equal(url.pathname, '/v1/account/work/compat/chat/completions', 'catalog endpoint');
            assert.equal(body.temperature, undefined, 'catalog sampling');
        } else {
            assert.equal(envelope.length, 1, 'no fallback');
            assert.equal(envelope[0].provider, 'compat', 'gateway transport');
            assert.equal(envelope[0].endpoint, 'chat/completions', 'unified endpoint');
        }
    }
    if (!google) {
        assert.equal(body.model, route.catalog ? 'workers-ai/' + route.model : route.model, 'model');
        assert.equal(body.stream, true, 'stream');
    }
    assert.equal(body.generationConfig?.maxOutputTokens ?? body.max_output_tokens ?? body.max_completion_tokens ?? body.max_tokens, 512, 'output limit');
    assert.ok(JSON.stringify(body.tools)?.includes('lookup'), 'tools');
    assert.equal(history.includes(marker), final, 'tool result');
    if (final && !google) assert.ok(history.includes(id), 'call id');
    if (google) {
        assert.ok(url.pathname.endsWith('/models/' + route.model + ':streamGenerateContent'), 'Google endpoint');
        if (final) assert.ok(history.includes('functionResponse') && history.includes('thoughtSignature'), 'Google tool history');
        const parts = final ? [{ text: marker }] : [{ functionCall: { name: 'lookup', args: JSON.parse(args) }, thoughtSignature: 'c2ln' }];
        return sse([{ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', index: 0 }] }]);
    }
    if (anthropic) {
        assert.ok(url.pathname.endsWith('/messages'), 'Anthropic endpoint');
        if (final) assert.equal(body.messages.at(-1).content[0].tool_use_id, id, 'Anthropic tool history');
        return sse([
            {
                type: 'message_start',
                message: { id: 'msg_fixture', model: route.model, role: 'assistant', type: 'message', content: [], usage: { input_tokens: 10, output_tokens: 1 } },
            },
            { type: 'content_block_start', index: 0, content_block: final ? { type: 'text', text: '' } : { type: 'tool_use', id, name: 'lookup', input: {} } },
            { type: 'content_block_delta', index: 0, delta: final ? { type: 'text_delta', text: marker } : { type: 'input_json_delta', partial_json: args } },
            { type: 'content_block_stop', index: 0 },
            { type: 'message_delta', delta: { stop_reason: final ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 8 } },
            { type: 'message_stop' },
        ]);
    }
    if (route.provider === 'xai') {
        assert.equal(url.pathname, '/v1/responses', 'xAI endpoint');
        if (final) assert.equal(body.input.at(-1).call_id, id, 'xAI tool history');
        const item = { type: 'function_call', id: 'fc_fixture', call_id: id, name: 'lookup', arguments: args };
        return sse([
            ...(final
                ? [{ type: 'response.output_text.delta', item_id: 'msg_fixture', output_index: 0, content_index: 0, delta: marker }]
                : [
                      { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
                      { type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: args },
                      { type: 'response.output_item.done', output_index: 0, item },
                  ]),
            { type: 'response.completed', response: { id: 'resp_fixture', object: 'response', status: 'completed', output: final ? [] : [item] } },
        ]);
    }
    if (!gateway) assert.ok(url.pathname.endsWith('/chat/completions') && !url.pathname.includes('/chat/completions/chat'), 'chat endpoint');
    if (/^openai\/o[34](?:-|$)/.test(route.model)) {
        assert.equal(body.max_completion_tokens, 512, 'reasoning token limit');
        assert.equal(body.temperature, undefined, 'reasoning sampling');
    }
    if (final) {
        assert.equal(body.messages.at(-1).tool_call_id, id, 'tool history');
        assert.equal(body.messages.at(-2).tool_calls[0].id, id, 'assistant history');
        assert.equal(body.messages.at(-2).reasoning_content, reasoning, 'reasoning replay');
    }
    const deltas = final
        ? [{ content: marker.slice(0, 3) }, { content: marker.slice(3) }]
        : [
              { reasoning_content: reasoning },
              { tool_calls: [{ index: 0, id, type: 'function', function: { name: 'lookup', arguments: args.slice(0, 6) } }] },
              { tool_calls: [{ index: 0, function: { arguments: args.slice(6) } }] },
          ];
    return sse(
        deltas.map((delta, index) => ({ choices: [{ index: 0, delta, finish_reason: index === deltas.length - 1 ? (final ? 'stop' : 'tool_calls') : null }] })),
        true,
    );
}

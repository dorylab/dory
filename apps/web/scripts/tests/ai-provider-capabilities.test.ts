import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { testOrganizationAiProviderConfig } = await import('@/lib/server/organization-ai-providers/test-provider');

const config = { provider: 'openai-compatible', baseUrl: 'https://synthetic.invalid/v1', model: 'fixture', organizationId: 'private-workspace' } as const;
const reply = (content: string) => Response.json({ choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
const stream = (content: string) => {
    const events = [{ choices: [{ index: 0, delta: { content } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
};

test('a reachable provider returning empty or pseudo-tool text is not reported as working', async t => {
    for (const text of ['', '  ', '<tool_call><function=sqlRunner>']) {
        const request = t.mock.method(globalThis, 'fetch', async () => reply(text));
        assert.deepEqual(await testOrganizationAiProviderConfig(config), {
            Connectivity: 'Passed',
            Text: 'Failed',
            Stream: 'Unknown',
            Tools: 'Unknown',
            Structured: 'Unknown',
        });
        assert.equal(request.mock.callCount(), 1);
        request.mock.restore();
    }
});

test('text remains usable if a stream, an actual tool result or a schema constraint is not honored', async t => {
    const request = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        if (body.stream) return stream('');
        if (body.tools) return reply('<tool_call><function=readProbe>');
        if (body.response_format) return reply('{"token":"unverified"}');
        return reply('OK');
    });
    assert.deepEqual(await testOrganizationAiProviderConfig(config), {
        Connectivity: 'Passed',
        Text: 'Passed',
        Stream: 'Failed',
        Tools: 'Failed',
        Structured: 'Failed',
    });
    assert.equal(request.mock.callCount(), 4);
});

test('all capabilities require successful synthetic tool round trip, stream and schema-only challenge', async t => {
    const request = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        assert.doesNotMatch(String(init.body), /private-workspace|sqlRunner|database|conversation/i);
        const body = JSON.parse(String(init.body));
        if (body.stream) return stream('OK');
        if (body.response_format) {
            assert.equal(body.response_format.type, 'json_schema');
            const token = body.response_format.json_schema.schema.properties.token.enum[0];
            assert.ok(token && !JSON.stringify(body.messages).includes(token));
            return reply(JSON.stringify({ token }));
        }
        const last = body.messages.at(-1);
        if (last.role === 'tool') return reply(JSON.parse(last.content).token);
        if (body.tools) {
            assert.deepEqual(
                body.tools.map((entry: { function: { name: string } }) => entry.function.name),
                ['readProbe'],
            );
            const call = { id: 'synthetic', type: 'function', function: { name: 'readProbe', arguments: '{"id":1}' } };
            return Response.json({ choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }] });
        }
        return reply('OK');
    });
    assert.deepEqual(await testOrganizationAiProviderConfig(config), {
        Connectivity: 'Passed',
        Text: 'Passed',
        Stream: 'Passed',
        Tools: 'Passed',
        Structured: 'Passed',
    });
    assert.equal(request.mock.callCount(), 5);
});

test('rate limiting one probe stops remaining checks and does not cause retries', async t => {
    const request = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) =>
        JSON.parse(String(init.body)).stream ? new Response('Rate limited', { status: 429 }) : reply('OK'),
    );
    assert.deepEqual(await testOrganizationAiProviderConfig(config), {
        Connectivity: 'Passed',
        Text: 'Passed',
        Stream: 'Unknown',
        Tools: 'Unknown',
        Structured: 'Unknown',
    });
    assert.equal(request.mock.callCount(), 2);
});

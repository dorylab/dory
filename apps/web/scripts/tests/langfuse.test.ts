import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import type { LanguageModelV4, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { generateText } from 'ai';
import { traceInput, traceOutput } from '../../lib/ai/langfuse-content';
import { desktopTraceIdentity, withHostedAiTracing } from '../../lib/ai/langfuse';

const finish = {
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: { inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 } },
} as const;
const model: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'fixture',
    modelId: 'fixture-chat',
    supportedUrls: {},
    async doGenerate() {
        return { ...finish, warnings: [], content: [{ type: 'text', text: 'answer' }] };
    },
    async doStream() {
        return {
            stream: new ReadableStream<LanguageModelV4StreamPart>({
                start(controller) {
                    controller.enqueue({ type: 'text-delta', id: '1', delta: 'answer' });
                    controller.enqueue({ type: 'text-delta', id: '1', delta: ' Bearer ' });
                    controller.enqueue({ type: 'text-delta', id: '1', delta: 'private-credential' });
                    controller.enqueue({ type: 'finish', ...finish });
                    controller.close();
                },
            }),
        };
    },
};

test('capture keeps visible messages and omits tool data, reasoning and attachment contents', () => {
    const input = traceInput([
        { role: 'system', content: 'Instructions' },
        {
            role: 'user',
            content: [
                { type: 'file', mediaType: 'text/plain', data: { type: 'text', text: 'private-file' } },
                { type: 'text', text: 'Question' },
            ],
        },
        {
            role: 'assistant',
            content: [
                { type: 'reasoning', text: 'private-thought' },
                { type: 'tool-call', toolCallId: 'call', toolName: 'lookup', input: { key: 'private-args' } },
            ],
        },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'call', toolName: 'lookup', output: { type: 'json', value: { row: 'private-row' } } }] },
    ]);
    assert.doesNotMatch(input, /private-/);
    assert.match(input, /Instructions/);
    assert.match(input, /Question/);
    assert.match(input, /lookup/);
    const output = traceOutput();
    output.record({ type: 'reasoning', text: 'private-thought' });
    output.record({ type: 'tool-call', toolCallId: 'call', toolName: 'lookup', input: 'private-args' });
    assert.doesNotMatch(output.serialize(), /private-/);
    assert.match(output.serialize(), /lookup/);
});

test('Desktop conversation hints are scoped to the authenticated user', () => {
    assert.deepEqual(desktopTraceIdentity('user-1', 'chat_1', 'login'), { userId: 'user-1', sessionId: 'desktop:user-1:chat_1' });
    assert.equal(desktopTraceIdentity('user-2', 'chat_1').sessionId, 'desktop:user-2:chat_1');
    assert.equal(desktopTraceIdentity('user-1', 'invalid id', 'login').sessionId, 'login');
});

test('only hosted Web model calls export Langfuse generations with sanitized messages and verified identity', async t => {
    const env = process.env;
    process.env = { ...env, LANGFUSE_PUBLIC_KEY: 'pk-test', LANGFUSE_SECRET_KEY: 'sk-test', LANGFUSE_FLUSH_AT: '1', LANGFUSE_CAPTURE_CONTENT: 'true', VERCEL: '' };
    t.after(() => {
        process.env = env;
    });
    const batches: string[] = [];
    const server = createServer(async (req, res) => {
        assert.equal(req.url, '/api/public/otel/v1/traces');
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        batches.push((req.headers['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString());
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
        server.close();
    });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    process.env.LANGFUSE_BASE_URL = 'http://127.0.0.1:' + address.port;
    for (const runtime of ['desktop', 'docker', 'headless']) {
        process.env.DORY_RUNTIME = runtime;
        assert.equal(withHostedAiTracing(model, 'global', 'chat'), model);
    }
    process.env.DORY_RUNTIME = 'web';
    delete process.env.LANGFUSE_SECRET_KEY;
    assert.equal(withHostedAiTracing(model, 'global', 'chat'), model);
    process.env.LANGFUSE_SECRET_KEY = 'sk-test';
    const localAgent = { ...model, provider: 'codex-agent' };
    assert.equal(withHostedAiTracing(localAgent, 'global', 'chat'), localAgent);
    const byok = withHostedAiTracing(model, 'organization', 'chat');
    assert.equal(byok, model);
    const hosted = withHostedAiTracing(model, 'global', 'chat', { userId: 'verified-user', sessionId: 'conversation-7' });
    const options = {
        prompt: [
            { role: 'user' as const, content: [{ type: 'text' as const, text: 'question password=private-pass', providerOptions: { fixture: { secret: 'private-provider' } } }] },
        ],
        headers: { 'x-test': 'private-header' },
    };
    await hosted.doGenerate({ ...options, headers: { Authorization: 'Bearer private-key' } });
    await hosted.doGenerate({ ...options, headers: { 'X-API-Key': 'private-key' } });
    await hosted.doGenerate(options);
    await generateText({ model: byok, prompt: 'private-byok' });
    const reader = (await hosted.doStream(options)).stream.getReader();
    assert.deepEqual((await reader.read()).value, { type: 'text-delta', id: '1', delta: 'answer' });
    assert.equal((await reader.read()).value?.type, 'text-delta');
    assert.equal((await reader.read()).value?.type, 'text-delta');
    assert.deepEqual((await reader.read()).value, { type: 'finish', ...finish });
    assert.equal((await reader.read()).done, true);

    const failed = withHostedAiTracing(
        {
            ...model,
            async doGenerate() {
                throw new Error('private-error');
            },
        },
        'global',
        'action',
    );
    await assert.rejects(async () => failed.doGenerate(options), /private-error/);
    await (await hosted.doStream(options)).stream.cancel();

    process.env.LANGFUSE_CAPTURE_CONTENT = 'false';
    await hosted.doGenerate({ prompt: [{ role: 'system', content: 'private-opt-out' }] });
    await t.waitFor(() => assert.equal(batches.length, 5), { timeout: 5000 });
    const payload = batches.join('');
    assert.doesNotMatch(payload, /private-|sk-test/);
    assert.match(payload, /fixture-chat/);
    assert.match(payload, /verified-user/);
    assert.match(payload, /conversation-7/);
    assert.match(payload, /user\.id/);
    assert.match(payload, /session\.id/);
    assert.match(payload, /question password=\[redacted\]/);
    assert.match(payload, /answer \[redacted\]/);
    assert.equal(payload.match(/langfuse\.trace\.input/g)?.length, 4);
    assert.equal(payload.match(/langfuse\.trace\.output/g)?.length, 4);
    assert.equal(payload.match(/langfuse\.observation\.input/g)?.length, 4);
    assert.equal(payload.match(/langfuse\.observation\.output/g)?.length, 4);
    assert.match(payload, /langfuse.observation.type/);
    assert.match(payload, /generation/);
    assert.equal(payload.match(/langfuse.observation.usage_details/g)?.length, 3);
    assert.match(payload, /cancelled/);
    assert.match(payload, /ERROR/);
});

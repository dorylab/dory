import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import type { LanguageModelV4, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { generateText } from 'ai';
import { withHostedAiTracing } from '../../lib/ai/langfuse';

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
        return { ...finish, warnings: [], content: [{ type: 'text', text: 'private-output' }] };
    },
    async doStream() {
        return {
            stream: new ReadableStream<LanguageModelV4StreamPart>({
                start(controller) {
                    controller.enqueue({ type: 'text-delta', id: '1', delta: 'private-output' });
                    controller.enqueue({ type: 'finish', ...finish });
                    controller.close();
                },
            }),
        };
    },
};

test('only hosted Web model calls export Langfuse generations, without request or response content', async t => {
    const env = process.env;
    process.env = { ...env, LANGFUSE_PUBLIC_KEY: 'pk-test', LANGFUSE_SECRET_KEY: 'sk-test', LANGFUSE_FLUSH_AT: '1', VERCEL: '' };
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
    const hosted = withHostedAiTracing(model, 'global', 'chat');
    const options = { prompt: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'private-input' }] }], headers: { 'x-test': 'private-header' } };
    await hosted.doGenerate({ ...options, headers: { Authorization: 'Bearer private-key' } });
    await hosted.doGenerate(options);
    await generateText({ model: byok, prompt: 'private-byok' });
    const reader = (await hosted.doStream(options)).stream.getReader();
    assert.deepEqual((await reader.read()).value, { type: 'text-delta', id: '1', delta: 'private-output' });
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

    await t.waitFor(() => assert.equal(batches.length, 4), { timeout: 5000 });
    const payload = batches.join('');
    assert.doesNotMatch(payload, /private-|sk-test/);
    assert.match(payload, /fixture-chat/);
    assert.match(payload, /langfuse.observation.type/);
    assert.match(payload, /generation/);
    assert.equal(payload.match(/langfuse.observation.usage_details/g)?.length, 2);
    assert.match(payload, /cancelled/);
    assert.match(payload, /ERROR/);
});

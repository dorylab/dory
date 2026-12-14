import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import test from 'node:test';

import { cloudflareWorkModels } from '../../lib/ai/model/cloudflare-work-catalog';
import { catalogEntry } from '../../lib/ai/model/cloudflare-catalog-entry';
import { normalizeReasoningRequest } from '../../lib/ai/model/openai-responses';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { adapter, classify, eligible, offline, probe, routes } = await import('../model-check/probe');
const { createDoryCloudProxyLanguageModel } = await import('../../lib/ai/agents/cloud-proxy-model');

test('exclude GPT, aliases and local agent defaults even when the display name differs', () => {
    for (const id of ['openai/GPT-6', 'workers-ai/@cf/openai/gpt-oss-20b', 'codex', 'default', 'openrouter/auto', '']) assert.equal(eligible(id), false);
    assert.equal(eligible('custom', 'GPT-5 mini'), false);
    assert.equal(eligible('openai/o3'), true);
    assert.throws(() => adapter({ provider: 'qwen', model: 'openai/gpt-6' }, 'fixture'), /excluded/);
    assert.equal(routes().filter(item => item.provider === 'cloudflare').length >= 61, true);
    assert.ok(routes().filter(item => item.provider !== 'cloudflare').length >= 23);
});

for (const item of routes()) {
    test('offline round trip ' + item.provider + ' ' + item.model, async () => {
        assert.deepEqual(await offline(item), { status: 'pass', steps: 2, tool: true, text: true, returned: true });
    });
}

test('o-series reasoning transport preserves the explicit limit without changing other upstream models', () => {
    const options = { model: 'o3-mini', max_completion_tokens: 42, max_tokens: 8, temperature: 0, top_p: 1 };
    assert.deepEqual(normalizeReasoningRequest(options), { model: options.model, max_completion_tokens: 42 });
    for (const model of ['other/o3', 'o30', 'openai/o40']) assert.deepEqual(normalizeReasoningRequest({ ...options, model }), { ...options, model });
});

test('a declared lack of tools blocks selection even for known models and manual lists', async t => {
    const { resolveWorkModelId, organizationWorkProvider } = await import('../../lib/server/work-model-selection');
    const row = { model_id: 'google/gemini-4-neon', task: 'Text Generation', properties: [{ property_id: 'function_calling', value: false }] };
    assert.equal(catalogEntry(row), null);
    t.mock.method(globalThis, 'fetch', async (input: URL) => Response.json({ success: true, result: input.pathname.endsWith('models/search') ? [] : [row] }));
    const options = { baseURL: 'https://gateway.ai.cloudflare.com/v1/account/test-catalog/compat', apiKey: 'fixture' };
    const models = await cloudflareWorkModels(row.model_id, options);
    assert.equal(models[0]?.supportsTools, false);
    assert.throws(() => resolveWorkModelId(models, row.model_id, row.model_id, false), /WORK_MODEL_UNAVAILABLE/);
    const db = { organizationAiProviders: { getResolved: async () => ({ baseUrl: options.baseURL, apiKey: options.apiKey }) } } as unknown as Parameters<
        typeof organizationWorkProvider
    >[0];
    const config = { id: 'test', provider: 'cloudflare', model: row.model_id } as unknown as Parameters<typeof organizationWorkProvider>[2];
    const manual = await organizationWorkProvider(db, 'org', config, [{ id: row.model_id, label: 'My model' }]);
    assert.equal(manual.models[0].label, 'My model');
    assert.throws(() => resolveWorkModelId(manual.models, row.model_id, null, true), /WORK_MODEL_UNAVAILABLE/);
});

for (const provider of ['qwen', 'meta'])
    test(provider + ' accepts a full custom completion endpoint', async t => {
        const url = 'https://fixture.invalid/custom/v1/chat/completions';
        let endpoint = '';
        t.mock.method(globalThis, 'fetch', async (input: string) => {
            endpoint = String(input);
            return Response.json({ error: { message: 'Denied' } }, { status: 403 });
        });
        const outcome = await probe(adapter({ provider, model: 'fixture' }, 'fixture', url + '/'));
        assert.equal(endpoint, url);
        assert.equal(outcome.status, 'access-denied');
    });

test('HTTP and streaming failures never count as successful tool calls or trigger retries', async t => {
    const cases: [Response, string][] = [
        [Response.json({ error: { message: 'bad request' } }, { status: 400 }), 'invalid-request'],
        [Response.json({ error: { message: 'insufficient_quota' } }, { status: 429 }), 'quota'],
        [Response.json({ error: { message: 'try later' } }, { status: 429 }), 'rate-limit'],
        [new Response('upstream', { status: 503 }), 'upstream'],
        [new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\n', { headers: { 'content-type': 'text/event-stream' } }), 'missing-tool'],
        [new Response('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n', { headers: { 'content-type': 'text/event-stream' } }), 'empty-output'],
        [new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }), 'interrupted'],
    ];
    for (const [response, status] of cases) {
        const mock = t.mock.method(globalThis, 'fetch', async () => response);
        const result = await probe(adapter({ provider: 'qwen', model: 'fixture' }, 'fixture', 'https://fixture.invalid/v1'));
        mock.mock.restore();
        assert.equal(mock.mock.callCount(), 1);
        assert.equal(result.status, status);
    }
    assert.equal(classify(new DOMException('aborted', 'AbortError')), 'timeout');
});

test('Desktop proxy pins both tool steps to the selected model and preserves HTTP failures and missing streams', async t => {
    const model = createDoryCloudProxyLanguageModel({ baseUrl: 'https://fixture.invalid', role: 'chat', model: 'alibaba/qwen3-max', workModelConfigId: 'system/cloudflare' });
    const requests: string[] = [];
    let mode = 'normal';
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        requests.push([url, body.role, body.workModelConfigId, body.model].join(' '));
        if (mode === 'empty') return new Response(null, { status: 204 });
        if (mode === 'denied') return new Response('Denied', { status: 403 });
        const final = requests.length === 2;
        if (final) assert.ok(JSON.stringify(body.callOptions.prompt).includes('secret-marker'));
        const chunks = final
            ? [
                  { type: 'text-start', id: 'a' },
                  { type: 'text-delta', id: 'a', delta: 'secret-marker' },
                  { type: 'text-end', id: 'a' },
              ]
            : [{ type: 'tool-call', toolName: 'lookup', toolCallId: '1', input: '{"key":"sample"}' }];
        const finish = { type: 'finish', finishReason: { unified: final ? 'stop' : 'tool-calls' }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 8 } } };
        return new Response([...chunks, finish].map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join(''));
    });
    assert.equal((await probe(model, 'secret-marker')).status, 'pass');
    assert.deepEqual(requests, Array(2).fill('https://fixture.invalid/api/ai/model/stream chat system/cloudflare alibaba/qwen3-max'));
    mode = 'empty';
    await assert.rejects(async () => model.doStream({ prompt: [] }), /Empty cloud model stream/);
    mode = 'denied';
    assert.equal((await probe(model)).status, 'access-denied');
});

test('live runner uses only explicit eligible Work selections, deduplicates and stops on quota', async t => {
    const output = await mkdtemp(join(tmpdir(), 'dory-model-check-'));
    const sent: string[] = [];
    const server = createServer(async (request, response) => {
        if (request.headers.cookie !== 'test=fixture') {
            response.writeHead(401).end();
            return;
        }
        if (request.url === '/api/data-agent?view=ai-models') {
            const aiModelOptions = ['openai/gpt-6', 'qwen-A', 'qwen-A', 'qwen-B', 'qwen-C', 'qwen-D'].map(modelId => ({
                id: 'system/qwen',
                modelId,
                label: modelId,
                supportsTools: modelId === 'qwen-B' ? false : undefined,
            }));
            response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ aiModelOptions }));
            return;
        }
        let data = '';
        for await (const chunk of request) data += chunk;
        const { workModelConfigId, model } = JSON.parse(data);
        sent.push(workModelConfigId + ' ' + model);
        response.writeHead(model === 'qwen-A' ? 403 : 402).end('fixture');
    });
    t.after(async () => {
        server.close();
        await rm(output, { recursive: true, force: true });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    await assert.rejects(
        promisify(execFile)(process.execPath, ['--conditions=react-server', '--import', 'tsx', 'scripts/model-check/run.ts', '--live'], {
            cwd: fileURLToPath(new URL('../../', import.meta.url)),
            env: { NODE_ENV: 'test', PATH: process.env.PATH, DORY_CHECK_ORIGIN: 'http://127.0.0.1:' + address.port, DORY_CHECK_DIR: output, DORY_CHECK_COOKIE: 'test=fixture' },
        }),
        { code: 1 },
    );
    assert.deepEqual(sent, ['system/qwen qwen-A', 'system/qwen qwen-C']);
    const report = await readFile(join(output, 'live.json'), 'utf8');
    assert.doesNotMatch(report, /test=fixture|openai\/gpt-6/);
    const { results } = JSON.parse(report);
    assert.deepEqual(
        results.slice(-4).map((row: { skipped: string; live?: { status: string } }) => row.live?.status ?? row.skipped),
        ['access-denied', 'unsupported-tools', 'quota', 'quota-stop'],
    );
});

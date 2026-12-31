import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { JsonToSseTransformStream } from 'ai';
import type { LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { safeModelStream } from '../../lib/ai/agents/model-stream';
import { createGuestModel } from '../../lib/ai/guest-model';
import { cloudflareWorkError, modelErrorDetails, modelErrorResponse } from '../../lib/ai/model-errors';
import { createCloudflareGatewayProvider } from '../../lib/ai/model/providers/cloudflare';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { createDoryCloudProxyLanguageModel } = await import('../../lib/ai/agents/cloud-proxy-model');
const options = { baseUrl: 'https://fixture.invalid', role: 'chat', workModelConfigId: 'system/cloudflare', model: 'openai/o3-mini' } as const;
const model = createDoryCloudProxyLanguageModel(options);
const error = Object.assign(new Error('Too Many Requests'), {
    statusCode: 429,
    responseHeaders: { 'retry-after': '12', 'set-cookie': 'secret-marker' },
    responseBody: JSON.stringify({ errors: [{ code: 10001, message: 'Rate limited' }], request: 'secret-marker' }),
    requestBodyValues: { prompt: 'secret-marker' },
});

test('Cloudflare HTTP errors survive both API transports, without leaking upstream bodies, credentials or headers', async t => {
    t.mock.method(globalThis, 'fetch', async () => {
        const response = modelErrorResponse(error);
        assert.equal(response.status, 429);
        assert.equal(response.headers.get('retry-after'), '12');
        assert.equal(response.headers.has('set-cookie'), false);
        assert.equal(await response.clone().text(), 'Rate limited');
        return response;
    });
    for (const call of [model.doGenerate, model.doStream]) {
        await assert.rejects(
            async () => call({ prompt: [] }),
            e => {
                assert.equal(cloudflareWorkError(options.model, e), 'Cloudflare Gateway · openai/o3-mini · 429 · 10001 · Rate limited · Retry-After: 12');
                assert.doesNotMatch(JSON.stringify(e), /secret-marker/);
                return true;
            },
        );
    }
});

test('provider status, code, details and retry headers are allowlisted and validated', async () => {
    for (const statusCode of [400, 401, 402, 403, 404, 410, 422, 429, 502, 503]) {
        const response = modelErrorResponse({ lastError: { statusCode, responseBody: '{"error":{"code":"invalid_parameter","message":"tools are not supported"}}' } });
        assert.equal(response.status, statusCode);
        assert.equal(response.headers.get('x-dory-model-error-code'), 'invalid_parameter');
        assert.equal(await response.text(), 'tools are not supported');
    }
    const failure = modelErrorResponse({ statusCode: 200, code: 'error\r\nx: secret', responseHeaders: { 'retry-after': 'invalid' }, message: 'sensitive details' });
    assert.equal(failure.status, 500);
    assert.equal(failure.headers.has('retry-after'), false);
    assert.equal(failure.headers.has('x-dory-model-error-code'), false);
    assert.doesNotMatch(await failure.text(), /sensitive/);
    assert.doesNotMatch(modelErrorDetails(new Error('Invalid Bearer secret-marker https://example.test/secret-marker API_KEY=secret-marker')).message, /secret-marker/);
});

test('SSE errors emitted as event or thrown mid-stream are usable Errors on Desktop', async t => {
    for (const throws of [false, true]) {
        const mock = t.mock.method(globalThis, 'fetch', async () => {
            const source = new ReadableStream<LanguageModelV4StreamPart>({
                start(controller) {
                    if (throws) controller.error(error);
                    else {
                        controller.enqueue({ type: 'error', error });
                        controller.close();
                    }
                },
            });
            return new Response(safeModelStream(source).pipeThrough(new JsonToSseTransformStream()).pipeThrough(new TextEncoderStream()));
        });
        const { stream } = await model.doStream({ prompt: [] });
        const reader = stream.getReader();
        const { value } = await reader.read();
        assert.ok(value?.type === 'error' && value.error instanceof Error);
        assert.deepEqual(modelErrorDetails(value.error), modelErrorDetails(error));
        assert.equal((await reader.read()).done, true);
        mock.mock.restore();
    }
});

test('Desktop o-series compatibility carries the token budget across Unified and strips only unsupported parameters', async t => {
    const gateway = createCloudflareGatewayProvider({ accountId: 'fixture', gateway: 'fixture', apiKey: 'fixture' });
    const forwarded: Record<string, unknown>[] = [];
    t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        if (input.startsWith(options.baseUrl)) {
            try {
                await gateway.chatModel(body.model).doStream(body.callOptions);
            } catch (e) {
                return modelErrorResponse(e);
            }
            throw Error('expected failure');
        }
        forwarded.push(body[0].query);
        return Response.json({ errors: [{ code: 900, message: 'model offline' }] }, { status: 503 });
    });
    const args = { prompt: [], maxOutputTokens: 512, topP: 0.5, temperature: 0.7, providerOptions: { Unified: { seed: 2 } } };
    for (const id of ['openai/o3', 'openai/o3-mini', 'openai/o4-mini', 'workers-ai/@cf/test/chat']) {
        await assert.rejects(async () => createDoryCloudProxyLanguageModel({ ...options, model: id }).doStream(args), /model offline/);
        const request = forwarded.at(-1)!;
        const reasoning = id.startsWith('openai/');
        assert.equal(request.model, id);
        assert.equal(request.max_tokens, reasoning ? undefined : 512);
        assert.equal(request.max_completion_tokens, reasoning ? 512 : undefined);
        assert.equal(request.temperature, reasoning ? undefined : 0.7);
        assert.equal(request.top_p, reasoning ? undefined : 0.5);
        assert.equal(request.seed, 2);
    }
    assert.deepEqual(args.providerOptions, { Unified: { seed: 2 } });
});

test('GPT-5 guest generation and streaming forward the reserved completion budget through Unified', async t => {
    const gateway = createCloudflareGatewayProvider({ accountId: 'fixture', gateway: 'fixture', apiKey: 'fixture' });
    const guest = createGuestModel(
        {
            subject: 'fixture',
            kind: 'credential',
            reserve: async () => ({ maxOutputTokens: 128, settle: async () => {} }),
        },
        gateway.chatModel('openai/gpt-5.4-mini'),
    );
    const requests: Record<string, unknown>[] = [];
    t.mock.method(globalThis, 'fetch', async (_input: string, init: RequestInit) => {
        requests.push(JSON.parse(String(init.body))[0].query);
        return Response.json({ errors: [{ code: 900, message: 'fixture' }] }, { status: 400 });
    });
    const args = { prompt: [], maxOutputTokens: 1024, temperature: 0.2, topP: 1 };
    await assert.rejects(async () => guest.doGenerate(args), { statusCode: 400 });
    await assert.rejects(async () => guest.doStream(args), { statusCode: 400 });
    assert.equal(requests.length, 2);
    for (const request of requests) {
        assert.equal(request.max_completion_tokens, 128);
        assert.equal('max_tokens' in request, false);
        assert.equal(request.temperature, 0.2);
        assert.equal(request.top_p, 1);
    }
});

test('guest tool streams request and settle the gateway usage instead of the reserved ceiling', async t => {
    const gateway = createCloudflareGatewayProvider({ accountId: 'fixture', gateway: 'fixture', apiKey: 'fixture' });
    const settled: unknown[] = [];
    const guest = createGuestModel(
        {
            subject: 'fixture',
            kind: 'credential',
            reserve: async () => ({
                maxOutputTokens: 4096,
                async settle(usage) {
                    settled.push(usage);
                },
            }),
        },
        gateway.chatModel('openai/gpt-5.4-mini'),
    );
    t.mock.method(globalThis, 'fetch', async (_input: string, init: RequestInit) => {
        const [{ query }] = JSON.parse(String(init.body));
        assert.equal(query.stream_options.include_usage, true);
        const chunks = [
            {
                choices: [
                    { index: 0, delta: { tool_calls: [{ index: 0, id: 'a', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }, finish_reason: 'tool_calls' },
                ],
            },
            { choices: [], usage: { prompt_tokens: 9200, completion_tokens: 38, total_tokens: 9238 } },
        ];
        return new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n', {
            headers: { 'content-type': 'text/event-stream' },
        });
    });
    const { stream } = await guest.doStream({ prompt: [] });
    const parts = await Array.fromAsync(stream);
    assert.ok(parts.some(part => part.type === 'tool-call'));
    assert.deepEqual(settled, [{ inputTokens: 9200, outputTokens: 38 }]);
});

test('legacy cloud 500 messages get actionable categories without fabricating HTTP status', async () => {
    const { modelErrorKind } = await import('../../lib/ai/model-errors');
    for (const [message, expected] of [
        ['Too Many Requests', 'rate-limit'],
        ['Forbidden', 'access-denied'],
        ['Bad Request', 'invalid-request'],
        ['Gone', 'unavailable'],
        ['The model `o3` has been deprecated', 'unavailable'],
        ['Server error', null],
    ]) {
        const error = { statusCode: 500, message };
        assert.equal(modelErrorKind(error), expected);
        assert.equal(modelErrorDetails(error).statusCode, 500);
    }
});

test('Workers AI tool results and MiniMax functions survive the pre-upgrade cloud adapter', async t => {
    const { createUnified } = await import('ai-gateway-provider/providers/unified');
    const { cloudflareProxyOptions, normalizeGatewayBody } = await import('../../lib/ai/model/cloudflare-compat');
    const requests: Record<string, any>[] = [];
    t.mock.method(globalThis, 'fetch', async (_input: string, init: RequestInit) => {
        requests.push(JSON.parse(String(init.body)));
        return Response.json({ error: { message: 'fixture' } }, { status: 400 });
    });
    for (const modelId of ['workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast', 'minimax/m3.1-flash']) {
        const args: import('@ai-sdk/provider').LanguageModelV4CallOptions = {
            prompt: [
                { role: 'assistant', content: [{ type: 'tool-call', toolName: 'lookup', toolCallId: 'a', input: { key: 'sample' } }] },
                { role: 'tool', content: [{ type: 'tool-result', toolName: 'lookup', toolCallId: 'a', output: { type: 'text', value: 'code' } }] },
            ],
            tools: [{ type: 'function', name: 'lookup', inputSchema: { type: 'object' } }],
        };
        const legacy = createUnified()(modelId);
        await assert.rejects(async () => legacy.doStream(cloudflareProxyOptions(modelId, args)), /fixture/);
        const current = createUnified({ transformRequestBody: normalizeGatewayBody })(modelId);
        await assert.rejects(async () => current.doStream(args), /fixture/);
        for (const request of requests.slice(-2)) {
            assert.equal(request.messages[0].content, '');
            assert.equal(request.messages[0].tool_calls[0].id, 'a');
            assert.equal(request.messages[1].tool_call_id, 'a');
            assert.equal(request.messages[1].content, 'code');
            if (modelId.startsWith('minimax/')) assert.equal(request.tools[0].function.description, 'lookup');
        }
    }
});

test('Desktop flags retired gateway IDs and workers without declared tool calling, preserving private deployments', async () => {
    const { desktopWorkCatalog, resolveWorkModelId } = await import('../../lib/server/work-model-selection');
    const ids = ['openai/o3', 'alibaba/qwen3-max', 'workers-ai/@cf/qwen/qwen2.5-coder-32b-instruct', 'workers-ai/@cf/meta/llama-3.3-70b-instruct-fp8-fast'];
    const source = { configId: 'system/cloudflare', provider: 'cloudflare', label: 'Cloudflare', baseModel: ids[0], models: ids.map(id => ({ id, label: id })) };
    const { models } = desktopWorkCatalog(source, 'https://app.getdory.dev/api');
    for (const id of ids.slice(0, 3)) assert.throws(() => resolveWorkModelId(models, ids[0], id, false), /WORK_MODEL_UNAVAILABLE/);
    assert.equal(resolveWorkModelId(models, ids[0], ids[3], false), ids[3]);
    assert.equal(resolveWorkModelId(desktopWorkCatalog(source, 'https://other.invalid').models, ids[0], ids[0], false), ids[0]);
    assert.equal(resolveWorkModelId(source.models, ids[0], ids[0], false), ids[0]);
    assert.deepEqual(desktopWorkCatalog({ ...source, provider: 'custom' }, 'https://other.invalid').models, source.models);
});

test('special Cloudflare SDK errors and plain text bodies retain their upstream details', async () => {
    const { AiGatewayDoesNotExist, AiGatewayUnauthorizedError } = await import('ai-gateway-provider');
    assert.equal(modelErrorResponse(new AiGatewayUnauthorizedError('Unauthorized')).status, 401);
    assert.equal(modelErrorResponse(new AiGatewayDoesNotExist('Unknown gateway')).headers.get('x-dory-model-error-code'), '2001');
    assert.equal(await modelErrorResponse({ statusCode: 400, responseBody: 'Missing tool description', message: 'Bad Request' }).text(), 'Missing tool description');
});

test('direct and desktop calls use the same SDK retry budget and only transient failures are replayed', async t => {
    const { generateText } = await import('@/lib/ai/gateway');
    const { getChatModelForProviderConfig } = await import('../../lib/ai/model/providers');
    const direct = getChatModelForProviderConfig({ providerKey: 'openai-compatible', modelName: 'synthetic', baseURL: 'https://direct.invalid/v1' });
    const usage = { inputTokens: { total: 3, noCache: 3, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
    for (const target of [model, direct]) {
        for (const scenario of ['recover', 'limited', 'quota', 'forbidden'] as const) {
            let calls = 0;
            const request = t.mock.method(globalThis, 'fetch', async () => {
                calls++;
                if (scenario === 'recover' && calls === 2) {
                    return target === model
                        ? Response.json({ content: [{ type: 'text', text: 'OK' }], finishReason: { unified: 'stop', raw: 'stop' }, warnings: [], usage })
                        : Response.json({
                              choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
                              usage: { prompt_tokens: 3, completion_tokens: 1 },
                          });
                }
                const code = scenario === 'quota' ? 'insufficient_quota' : scenario === 'forbidden' ? 'forbidden' : 'rate_limit';
                const status = scenario === 'forbidden' ? 403 : 429;
                return Response.json({ error: { code, message: code } }, { status, headers: { 'retry-after': '0' } });
            });
            const events: import('@/lib/ai/gateway').AiUsageRecord[] = [];
            const result = generateText({
                model: target,
                prompt: 'Synthetic request',
                meter: {
                    onWrite(record) {
                        events.push(record);
                    },
                },
            });
            if (scenario === 'recover') {
                const answer = await result;
                assert.equal(answer.text, 'OK');
                assert.equal(answer.totalUsage.totalTokens, 4);
                assert.equal(events[0].usage?.totalTokens, 4);
            } else await assert.rejects(result);
            assert.equal(events.length, 1);
            assert.equal(calls, scenario === 'recover' ? 2 : scenario === 'limited' ? 3 : 1, target.provider + ' ' + scenario);
            request.mock.restore();
        }
    }
});

test('legacy forbidden, guest and SSE failures after output are never replayed', async t => {
    const { generateText, streamText } = await import('ai');
    const forbidden = t.mock.method(globalThis, 'fetch', async () => new Response('Forbidden', { status: 500, headers: { 'retry-after': '0' } }));
    await assert.rejects(generateText({ model, prompt: 'Synthetic' }), /Forbidden/);
    assert.equal(forbidden.mock.callCount(), 1);
    forbidden.mock.restore();

    let guestPosts = 0;
    const guestProxy = createDoryCloudProxyLanguageModel({
        ...options,
        guestAuth: {
            signal: new AbortController().signal,
            async post() {
                guestPosts++;
                return new Response('Rate limited', { status: 429, headers: { 'retry-after': '0' } });
            },
        },
    });
    await assert.rejects(generateText({ model: guestProxy, prompt: 'Synthetic' }));
    assert.equal(guestPosts, 1);

    const sse = t.mock.method(globalThis, 'fetch', async () => {
        const parts = [
            { type: 'text-start', id: 'a' },
            { type: 'text-delta', id: 'a', delta: 'partial' },
            { type: 'error', error: { statusCode: 429, message: 'Rate limited', retryAfter: '0' } },
        ];
        return new Response(parts.map(part => 'data: ' + JSON.stringify(part) + '\r\n\r\n').join(''));
    });
    const stream = streamText({ model, prompt: 'Synthetic', onError: () => {} });
    const events = await Array.fromAsync(stream.fullStream);
    assert.ok(events.some(event => event.type === 'text-delta' && event.text === 'partial'));
    assert.ok(events.some(event => event.type === 'error'));
    assert.equal(sse.mock.callCount(), 1);
});

test('an abort during proxy backoff prevents any subsequent request', async t => {
    const { generateText } = await import('ai');
    const controller = new AbortController();
    const request = t.mock.method(globalThis, 'fetch', async () => {
        setTimeout(() => controller.abort(), 5);
        return new Response('Rate limited', { status: 429, headers: { 'retry-after': '1' } });
    });
    await assert.rejects(generateText({ model, prompt: 'Synthetic', abortSignal: controller.signal }), { name: 'AbortError' });
    assert.equal(request.mock.callCount(), 1);
});

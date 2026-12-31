import assert from 'node:assert/strict';
import test from 'node:test';
import { APICallError, type LanguageModelV4, type LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { NoObjectGeneratedError, Output } from 'ai';
import { z } from 'zod';
import { cloudflareCatalogChatModel, createCloudflareGatewayProvider } from '../../lib/ai/model/providers/cloudflare';
import { generateText, streamText, recordAiUsage, type AiDebugInfo, type AiUsageRecord, type AiTraceRecord } from '../../lib/ai/gateway';

import { buildCloudflareAiGatewayHeaders, getAiQuotaConfig, getCurrentUtcMonthWindow, getLimitForPlan, parseMonthlyTokenLimit } from '../../lib/ai/usage-quota';
import { getAiQuotaExemptOwnerEmails, isOrganizationEligibleForAiQuotaExemption } from '../../lib/organization/metadata';

test('AI quota env parsing treats unset, zero, and invalid values as disabled', () => {
    assert.equal(parseMonthlyTokenLimit(undefined), null);
    assert.equal(parseMonthlyTokenLimit(''), null);
    assert.equal(parseMonthlyTokenLimit('0'), null);
    assert.equal(parseMonthlyTokenLimit('-1'), null);
    assert.equal(parseMonthlyTokenLimit('abc'), null);
});

test('AI quota env parsing accepts positive integer values', () => {
    assert.equal(parseMonthlyTokenLimit('1'), 1);
    assert.equal(parseMonthlyTokenLimit('1000000'), 1000000);
    assert.equal(parseMonthlyTokenLimit('10.9'), 10);
});

test('AI quota config maps plan limits from environment', () => {
    const config = getAiQuotaConfig({
        DORY_AI_QUOTA_HOBBY_MONTHLY_TOKENS: '1000',
        DORY_AI_QUOTA_PRO_MONTHLY_TOKENS: '9000',
    });

    assert.equal(getLimitForPlan('hobby', config), 1000);
    assert.equal(getLimitForPlan('pro', config), 9000);
});

test('AI quota month window uses UTC calendar month', () => {
    const window = getCurrentUtcMonthWindow(new Date('2026-04-28T12:30:00.000Z'));

    assert.equal(window.from.toISOString(), '2026-04-01T00:00:00.000Z');
    assert.equal(window.to.toISOString(), '2026-05-01T00:00:00.000Z');
    assert.equal(window.resetAt.toISOString(), '2026-05-01T00:00:00.000Z');
});

test('Cloudflare metadata includes exactly the planned five metadata keys', () => {
    const headers = buildCloudflareAiGatewayHeaders(
        {
            organizationId: 'org_123',
            userId: 'usr_123',
            userEmail: 'user@example.com',
            feature: 'chat_stream',
            plan: 'pro',
        },
        'cloudflare',
    );

    assert.ok(headers);
    assert.equal(headers['cf-aig-collect-log-payload'], 'false');

    const metadata = JSON.parse(headers['cf-aig-metadata']);
    assert.deepEqual(Object.keys(metadata), ['email', 'userId', 'orgId', 'feature', 'plan']);
    assert.deepEqual(metadata, {
        email: 'user@example.com',
        userId: 'usr_123',
        orgId: 'org_123',
        feature: 'chat_stream',
        plan: 'pro',
    });
});

test('Cloudflare metadata is not added for direct providers', () => {
    const headers = buildCloudflareAiGatewayHeaders(
        {
            organizationId: 'org_123',
            userId: 'usr_123',
            userEmail: 'user@example.com',
            feature: 'chat_stream',
            plan: 'pro',
        },
        'direct',
    );

    assert.equal(headers, null);
});

test('AI quota exemption owner allowlist defaults to the demo organization owner', () => {
    assert.deepEqual(getAiQuotaExemptOwnerEmails({}), ['demo@getdory.dev']);
    assert.equal(isOrganizationEligibleForAiQuotaExemption('demo@getdory.dev', {}), true);
    assert.equal(isOrganizationEligibleForAiQuotaExemption('customer@example.com', {}), false);
});

test('AI quota exemption owner allowlist can be configured explicitly', () => {
    const env = {
        DORY_AI_QUOTA_EXEMPT_ORG_OWNER_EMAILS: 'demo@getdory.dev, internal@getdory.dev',
    };

    assert.deepEqual(getAiQuotaExemptOwnerEmails(env), ['demo@getdory.dev', 'internal@getdory.dev']);
    assert.equal(isOrganizationEligibleForAiQuotaExemption('internal@getdory.dev', env), true);
    assert.equal(isOrganizationEligibleForAiQuotaExemption('customer@example.com', env), false);
});

const privateMarker = 'SYNTHETIC-PRIVATE-MARKER';
const finish = {
    finishReason: { unified: 'stop', raw: privateMarker },
    usage: {
        inputTokens: { total: 5, noCache: 3, cacheRead: 2, cacheWrite: 0 },
        outputTokens: { total: 3, text: 2, reasoning: 1 },
        raw: { query: privateMarker },
    },
} as const;

const fixture: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'fixture',
    modelId: 'fixture-model',
    supportedUrls: {},
    async doGenerate() {
        return { ...finish, warnings: [], content: [{ type: 'text', text: privateMarker }] };
    },
    async doStream() {
        return {
            stream: new ReadableStream<LanguageModelV4StreamPart>({
                start(controller) {
                    controller.enqueue({ type: 'text-start', id: '1' });
                    controller.enqueue({ type: 'text-delta', id: '1', delta: privateMarker });
                    controller.enqueue({ type: 'text-end', id: '1' });
                    controller.enqueue({ type: 'finish', ...finish });
                    controller.close();
                },
            }),
        };
    },
};

function collectUsage() {
    const events: AiUsageRecord[] = [];
    const traces: AiTraceRecord[] = [];
    const debugEvents: AiDebugInfo[] = [];
    return {
        events,
        traces,
        debugEvents,
        options: {
            context: { model: 'fixture-model', feature: 'chat_stream', gateway: 'cloudflare', provider: 'fixture' },
            debug: {
                onDebug: (info: AiDebugInfo) => {
                    debugEvents.push(info);
                },
            },
            meter: {
                onWrite: (record: AiUsageRecord) => {
                    events.push(record);
                },
                onTrace: (record: AiTraceRecord) => {
                    traces.push(record);
                },
            },
        },
    };
}

test('usage hooks, debug and logs retain count diagnostics without prompts, outputs, tool inputs or provider payloads', async t => {
    const { events, traces, debugEvents, options } = collectUsage();
    const env = process.env;
    process.env = { ...env, AI_USAGE_LOG: '1', AI_DEBUG: '1' };
    t.after(() => {
        process.env = env;
    });
    const logs: unknown[] = [];
    t.mock.method(console, 'info', (...args: unknown[]) => {
        logs.push(args);
    });
    const generated = await generateText({ ...options, model: fixture, prompt: privateMarker, instructions: privateMarker });
    assert.equal(generated.text, privateMarker);
    const streamed = await streamText({ ...options, model: fixture, messages: [{ role: 'user', content: privateMarker }] });
    await streamed.consumeStream();
    const streamDebug = await streamed.debugReady;
    await recordAiUsage({
        ...options,
        requestId: 'tool-repair',
        input: { prompt: privateMarker },
        outputText: privateMarker,
        outputJson: { originalInput: privateMarker },
        status: 'error',
        error: { code: privateMarker, message: privateMarker, error: { code: privateMarker } },
        diagnostics: { steps: 3, retryCount: 1, modelRetryCount: 2, finishReason: privateMarker, toolNames: ['sqlRunner', privateMarker, 'sqlRunner'] },
        usage: { ...generated.usage, raw: { text: privateMarker }, inputTokenDetails: { ...generated.usage.inputTokenDetails, cacheReadTokens: -2 } },
    });
    assert.equal(events.length, 3);
    assert.equal(traces.length, 3);
    assert.equal(debugEvents.length, 2);
    assert.equal(logs.length, 3);
    for (const event of events.slice(0, 2)) {
        assert.equal(event.status, 'ok');
        assert.equal(event.usage?.totalTokens, 8);
        assert.equal(event.usageJson?.cachedInputTokens, 2);
        assert.equal(event.usageJson?.reasoningTokens, 1);
        assert.equal(event.model, fixture.modelId);
        assert.deepEqual(event.usageJson?.diagnostics, { steps: 1, modelRetryCount: 0, finishReason: 'stop' });
    }
    assert.equal(events[2]?.errorCode, 'MODEL_ERROR');
    assert.equal(events[2]?.errorMessage, null);
    assert.equal(events[2]?.usageJson?.cachedInputTokens, undefined);
    assert.deepEqual(events[2]?.usageJson?.diagnostics, { steps: 3, retryCount: 1, modelRetryCount: 2, toolNames: ['sqlRunner'] });
    assert.ok(!JSON.stringify({ events, traces, debugEvents, logs, streamDebug, debug: generated.debug }).includes(privateMarker));
});

test('structured output failures are still charged and provider errors are classified once without raw errors', async () => {
    const { events, traces, options } = collectUsage();
    await assert.rejects(
        generateText({
            ...options,
            model: fixture,
            prompt: privateMarker,
            output: Output.object({ schema: z.object({ value: z.string() }) }),
        }),
        NoObjectGeneratedError.isInstance,
    );
    assert.equal(events[0]?.usage?.totalTokens, 8);
    assert.equal(events[0]?.errorCode, 'INVALID_OUTPUT');

    const failed: LanguageModelV4 = {
        ...fixture,
        async doStream() {
            throw Object.assign(new Error(privateMarker), { statusCode: 429 });
        },
    };
    const stream = await streamText({ ...options, model: failed, prompt: privateMarker, maxRetries: 0 });
    await stream.consumeStream();
    const debug = await stream.debugReady;
    assert.equal(events.length, 2);
    assert.equal(events[1]?.errorCode, '429');
    assert.ok(!JSON.stringify({ events, traces, debug }).includes(privateMarker));
});

test('V4 model retries are counted once in both generation paths', async () => {
    const { events, options } = collectUsage();
    const transient = () =>
        new APICallError({
            message: privateMarker,
            url: 'https://example.test',
            requestBodyValues: { query: privateMarker },
            isRetryable: true,
            statusCode: 503,
            responseHeaders: { 'retry-after-ms': '1' },
        });
    let generates = 0;
    let streams = 0;
    const model: LanguageModelV4 = {
        ...fixture,
        async doGenerate(params) {
            if (generates++ === 0) throw transient();
            return fixture.doGenerate(params);
        },
        async doStream(params) {
            if (streams++ === 0) throw transient();
            return fixture.doStream(params);
        },
    };
    const input = { ...options, model, prompt: privateMarker, maxRetries: 1 };
    await generateText(input);
    const streamed = await streamText(input);
    await streamed.consumeStream();
    await streamed.debugReady;
    assert.equal(generates, 2);
    assert.equal(streams, 2);
    assert.equal(events.length, 2);
    for (const event of events) {
        assert.equal(event.status, 'ok');
        assert.deepEqual(event.usageJson?.diagnostics, { steps: 1, modelRetryCount: 1, finishReason: 'stop' });
    }
    assert.ok(!JSON.stringify(events).includes(privateMarker));
});

test('a retried provider error part is terminally billed only after the stream finishes', async () => {
    const { events, options } = collectUsage();
    let calls = 0;
    const model: LanguageModelV4 = {
        ...fixture,
        async doStream(params) {
            if (calls++ > 0) return fixture.doStream(params);
            return {
                stream: new ReadableStream<LanguageModelV4StreamPart>({
                    start(controller) {
                        controller.enqueue({ type: 'text-start', id: '1' });
                        controller.enqueue({ type: 'text-delta', id: '1', delta: privateMarker });
                        controller.enqueue({ type: 'error', error: new Error(privateMarker) });
                        controller.close();
                    },
                }),
            };
        },
    };
    const stream = await streamText({ ...options, model, prompt: privateMarker, streamRetries: 1 });
    await stream.consumeStream();
    await stream.debugReady;
    assert.equal(calls, 2);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.status, 'ok');
    assert.equal(events[0]?.usage?.totalTokens, 8);
    assert.deepEqual(events[0]?.usageJson?.diagnostics, { steps: 1, modelRetryCount: 1, finishReason: 'stop' });
});

test('an aborted stream never exports the abort reason', async () => {
    const { events, traces, options } = collectUsage();
    const controller = new AbortController();
    controller.abort(new Error(privateMarker));
    const stream = await streamText({ ...options, model: fixture, prompt: privateMarker, abortSignal: controller.signal });
    await stream.consumeStream();
    const debug = await stream.debugReady;
    assert.equal(events.length, 1);
    assert.equal(events[0]?.status, 'aborted');
    assert.equal(events[0]?.errorCode, 'ABORTED');
    assert.ok(!JSON.stringify({ events, traces, debug }).includes(privateMarker));
});

test('Cloudflare gateway logging stays off on the outgoing request even with Desktop header overrides', async t => {
    const calls: Headers[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
        calls.push(new Headers(init.headers));
        return Response.json({ error: { message: 'fixture' } }, { status: 400 });
    });
    const config = { accountId: 'fixture', gateway: 'fixture', apiKey: 'fixture' };
    const provider = createCloudflareGatewayProvider(config);
    const headers = { 'CF-AIG-COLLECT-LOG': 'true', 'CF-AIG-COLLECT-LOG-PAYLOAD': 'true' };
    for (const model of [provider.chatModel('openai/gpt-5.4-mini'), cloudflareCatalogChatModel('fixture', config)]) {
        await assert.rejects(async () => model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: privateMarker }] }], headers }));
    }
    assert.equal(calls.length, 2);
    for (const outgoing of calls) assert.equal(outgoing.get('cf-aig-collect-log'), 'false');
    assert.equal(calls[1]?.get('cf-aig-collect-log-payload'), 'false');
});

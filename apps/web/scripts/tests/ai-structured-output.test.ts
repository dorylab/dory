import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { APICallError, type LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { InvalidModelJsonError } from '@/lib/ai/core/clean-json';
import { schemaTagSchema } from '@/lib/ai/core/column-tagging';
import { normalizeAIResult, fallbackSummaries, schemaExplanationSchema } from '@/lib/ai/core/schema-explanations';
import { resultInsightsResponseSchema } from '@/lib/ai/core/result-insights';
import { parseTableSummaryResponse, tableSummarySchema } from '@/lib/ai/core/table-summary';
import { createGuestModel } from '@/lib/ai/guest-model';
import { schemaComparisonAiReviewSchema } from '@/lib/comparison/ai-review-output';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { generateStructuredJson } = await import('@/lib/ai/structured-output');
const { createDoryCloudProxyLanguageModel } = await import('@/lib/ai/agents/cloud-proxy-model');
const { definitionReviewGenerator } = await import('@/lib/server/knowledge-definition-generator');
const { reviewKnowledgeDefinitions } = await import('@/lib/server/knowledge-definition-review');

const input = { prompt: 'Synthetic fields only', schema: schemaExplanationSchema };
const answer = { columns: [{ name: 'ID', semanticSummary: 'Generated field' }] };
function response(text: string): LanguageModelV4GenerateResult {
    return {
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: 'stop' },
        warnings: [],
        usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 2, text: 2, reasoning: 0 } },
    };
}

test('native JSON uses Output.object once, preserving original order and localized fallback for omitted fields', async () => {
    const model = new MockLanguageModelV4({ doGenerate: { ...response('other text'), structuredOutputText: JSON.stringify(answer) } });
    const parsed = await generateStructuredJson({ ...input, model });
    assert.equal(model.doGenerateCalls[0].responseFormat?.type, 'json');
    assert.deepEqual(parsed, answer);
    const columns = [{ name: 'created_at' }, { name: 'id' }];
    assert.deepEqual(normalizeAIResult(columns, parsed, 'zh'), [fallbackSummaries([columns[0]], 'zh')[0], { name: 'id', semanticSummary: 'Generated field' }]);
});

test('fenced JSON validates without reissuing the request and malformed shapes never reach normalizers', async () => {
    const model = new MockLanguageModelV4({ doGenerate: response('```json\n' + JSON.stringify(answer) + '\n```') });
    assert.deepEqual(await generateStructuredJson({ ...input, model, formatRetries: 1 }), answer);
    assert.equal(model.doGenerateCalls.length, 1);

    for (const text of ['', '{"columns":{}}', '{"columns":[{"name":2,"semanticSummary":0}]}', '<tool_call>' + JSON.stringify(answer)]) {
        const invalid = new MockLanguageModelV4({ doGenerate: response(text) });
        await assert.rejects(generateStructuredJson({ ...input, model: invalid }), InvalidModelJsonError);
        assert.equal(invalid.doGenerateCalls.length, 1);
    }
    assert.equal(schemaTagSchema.safeParse({ columns: [{ name: 'id', semanticTags: [1] }] }).success, false);
    assert.throws(() => parseTableSummaryResponse('{"summary":"test","snippets":{}}'));
    assert.equal(resultInsightsResponseSchema.safeParse({ unknown: 'not an insight' }).success, false);
});

test('text adapters and format corrections enforce the same schema with one bounded correction and a shared deadline', async () => {
    const local = new MockLanguageModelV4({ provider: 'codex-agent', doGenerate: response(JSON.stringify(answer)) });
    assert.deepEqual(await generateStructuredJson({ ...input, model: local }), answer);
    assert.equal(local.doGenerateCalls[0].responseFormat, undefined);
    const fix = new MockLanguageModelV4({ doGenerate: [response('{}'), response(JSON.stringify(answer))] });
    assert.deepEqual(await generateStructuredJson({ ...input, model: fix, formatRetries: 20 }), answer);
    assert.equal(fix.doGenerateCalls.length, 2);
    assert.equal(fix.doGenerateCalls[0].abortSignal, fix.doGenerateCalls[1].abortSignal);
    const bad = new MockLanguageModelV4({ doGenerate: response('{"columns":false}') });
    await assert.rejects(generateStructuredJson({ ...input, model: bad, formatRetries: 99 }), InvalidModelJsonError);
    assert.equal(bad.doGenerateCalls.length, 2);
});

test('only a rejected response format falls back to a plain request, never authentication, quota, abort or server errors', async () => {
    const failure = (statusCode: number, message: string) =>
        new APICallError({ statusCode, message, requestBodyValues: undefined, url: 'https://synthetic.invalid', responseHeaders: { 'retry-after': '0' } });
    const model = new MockLanguageModelV4({
        doGenerate: async options => {
            if (options.responseFormat) throw failure(400, 'Unsupported response_format');
            return response(JSON.stringify(answer));
        },
    });
    assert.deepEqual(await generateStructuredJson({ ...input, model }), answer);
    assert.equal(model.doGenerateCalls.length, 2);
    for (const [statusCode, expected] of [
        [400, 1],
        [401, 1],
        [402, 1],
        [403, 1],
        [429, 3],
        [503, 3],
    ]) {
        const failed = new MockLanguageModelV4({
            doGenerate: async () => {
                throw failure(statusCode, 'Failure');
            },
        });
        await assert.rejects(generateStructuredJson({ ...input, model: failed, formatRetries: 1 }));
        assert.equal(failed.doGenerateCalls.length, expected);
    }
    const controller = new AbortController();
    const cancelled = new MockLanguageModelV4({
        doGenerate: async () => {
            controller.abort();
            return response('{}');
        },
    });
    await assert.rejects(generateStructuredJson({ ...input, model: cancelled, formatRetries: 1, abortSignal: controller.signal }), { name: 'AbortError' });
    assert.equal(cancelled.doGenerateCalls.length, 1);
});

test('guest invalid output is billed once, with no correction or automatic retry at the knowledge review boundary', async () => {
    let reservations = 0;
    let settlements = 0;
    const source = new MockLanguageModelV4({ doGenerate: response('{}') });
    const model = createGuestModel(
        {
            kind: 'credential',
            subject: 'synthetic',
            async reserve() {
                reservations++;
                return {
                    maxOutputTokens: 256,
                    async settle() {
                        settlements++;
                    },
                };
            },
        },
        source,
    );
    await assert.rejects(generateStructuredJson({ ...input, model, formatRetries: 1 }), InvalidModelJsonError);
    assert.equal(reservations, 1);
    assert.equal(settlements, 1);
    await assert.rejects(
        reviewKnowledgeDefinitions({
            question: 'Choose',
            conversation: [],
            previous: null,
            sources: ['A', 'B'].map(id => ({ id, name: id, deepLink: id, revision: '1', rules: id })),
            ...definitionReviewGenerator({ model, responseLanguage: 'English' }),
        }),
        /Could not verify/,
    );
    assert.equal(source.doGenerateCalls.length, 2);
    assert.equal(reservations, 2);
    assert.equal(settlements, 2);
});

test('legacy schema review envelopes, analysis transforms and workspace schemas survive structured generation', async () => {
    const review = { summary: 'One change', deploymentNotes: [], risks: [], recommendations: [], limitations: [] };
    const cases = [
        [schemaComparisonAiReviewSchema, { aiReview: review }, review],
        [resultInsightsResponseSchema, { insights: ['sample'] }, { insights: ['sample'] }],
        [tableSummarySchema, { summary: 'Example' }, { summary: 'Example' }],
        [z.object({ value: z.number().transform(n => String(n + 1)) }), { value: 2 }, { value: '3' }],
    ] as const;
    for (const [schema, value, expected] of cases) {
        const model = new MockLanguageModelV4({ doGenerate: response(JSON.stringify(value)) });
        assert.deepEqual(await generateStructuredJson({ prompt: 'Test', schema, model }), expected);
    }
});

test('an old proxy reporting an unsupported JSON schema as HTTP 500 gets one text request without transport replays', async t => {
    const model = createDoryCloudProxyLanguageModel({ baseUrl: 'https://synthetic.invalid', role: 'action' });
    const request = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        const { callOptions } = JSON.parse(String(init.body));
        if (callOptions.responseFormat) return new Response('Unsupported response_format', { status: 500, headers: { 'retry-after': '0' } });
        return Response.json(response(JSON.stringify(answer)));
    });
    assert.deepEqual(await generateStructuredJson({ ...input, model }), answer);
    assert.equal(request.mock.callCount(), 2);
});

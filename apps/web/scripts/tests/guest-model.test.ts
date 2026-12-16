import assert from 'node:assert/strict';
import test from 'node:test';
import type { JSONObject, LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult, LanguageModelV4StreamPart } from '@ai-sdk/provider';
import { createGuestModel, guestCallOptions, isGuestModel } from '../../lib/ai/guest-model';
import { guestToolPreview } from '../../lib/ai/guest-tool-preview';
import type { GuestTrial } from '../../lib/ai/guest-trial';

const finish = {
    finishReason: { unified: 'stop', raw: 'stop' },
    usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 20, text: 20, reasoning: 0 } },
} as const;
const prompt: LanguageModelV4CallOptions['prompt'] = [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }];
const missingUsage = {
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
};

function fixture(upstream?: ReadableStream<LanguageModelV4StreamPart>, generated?: Pick<LanguageModelV4GenerateResult, 'usage' | 'content'>) {
    const calls: LanguageModelV4CallOptions[] = [];
    const reserved: unknown[] = [];
    const settled: unknown[] = [];
    const trial: GuestTrial = {
        subject: 'tester',
        kind: 'credential',
        async reserve({ input }) {
            reserved.push(structuredClone(input));
            return {
                maxOutputTokens: 40,
                async settle(usage) {
                    settled.push(usage);
                },
            };
        },
    };
    const source: LanguageModelV4 = {
        specificationVersion: 'v4',
        provider: 'test',
        modelId: 'test',
        supportedUrls: {},
        async doGenerate(options) {
            calls.push(options);
            return { ...finish, content: [], ...generated, warnings: [], response: { headers: { internal: 'untrusted' } } };
        },
        async doStream(options) {
            calls.push(options);
            if (!upstream) throw new Error('offline');
            return { stream: upstream };
        },
    };
    return { model: createGuestModel(trial, source), calls, reserved, settled };
}

type Message = LanguageModelV4CallOptions['prompt'][number];

function toolMessage(toolName: string, value: JSONObject, toolCallId = 'query'): Message {
    return { role: 'tool', content: [{ type: 'tool-result', toolName, toolCallId, output: { type: 'json', value } }] };
}

function toolValue(message: Message) {
    assert.equal(message.role, 'tool');
    const part = message.content[0];
    assert.equal(part.type, 'tool-result');
    assert.equal(part.output.type, 'json');
    return part.output.value;
}

test('guest reservation and generation use the same bounded schema preview while local results stay complete', async () => {
    const queryResultSets = [
        {
            columns: [
                { name: 'id', type: 'INTEGER' },
                { name: 'body', type: 'VARCHAR' },
            ],
            rowCount: 200,
            totalRows: 10000,
        },
    ];
    const rows = Array.from({ length: 200 }, (_, id) => ({ id, body: 'x'.repeat(3989) }));
    const original = [...prompt, toolMessage('exploreSchema', { queryResultSets, results: [rows] })];
    const snapshot = structuredClone(original);
    const { model, calls, reserved } = fixture();
    await model.doGenerate({ prompt: original });
    const sent = calls[0].prompt;
    const value = toolValue(sent[1]);
    assert.ok(Buffer.byteLength(JSON.stringify(value)) <= 16 * 1024);
    assert.partialDeepStrictEqual(value, { queryResultSets, results: [[{ id: 0 }]], truncated: true });
    assert.ok(value && typeof value === 'object' && 'previewNotice' in value && typeof value.previewNotice === 'string' && value.previewNotice.length > 0);
    assert.deepEqual(reserved, [{ prompt: sent }]);
    assert.deepEqual(guestToolPreview(sent), sent);
    assert.deepEqual(original, snapshot);
});

test('guest streams retain SQL artifact references and sample rows within a UTF-8 byte budget', async () => {
    const rows = Array.from({ length: 4 }, (_, id) => ({ id, body: '测'.repeat(3000) }));
    const artifacts = [{ artifactId: 'result-1' }];
    const original = [
        ...prompt,
        toolMessage('sqlRunner', { result: rows, rowCount: 4, artifacts }, 'multi'),
        toolMessage('sqlRunner', { previewRows: rows, rowCount: 4, artifactIds: ['result-1'] }, 'single'),
    ];
    const { model, calls, reserved } = fixture(new ReadableStream({ start: controller => controller.close() }));
    await (await model.doStream({ prompt: original })).stream.getReader().read();
    const sent = calls[0].prompt;
    assert.deepEqual(reserved, [{ prompt: sent }]);
    assert.partialDeepStrictEqual(toolValue(sent[1]), { result: [{ id: 0 }], artifacts, rowCount: 4, truncated: true });
    assert.partialDeepStrictEqual(toolValue(sent[2]), { previewRows: [{ id: 0 }], artifactIds: ['result-1'], rowCount: 4, truncated: true });
    for (const message of sent.slice(1)) assert.ok(Buffer.byteLength(JSON.stringify(toolValue(message))) <= 16 * 1024);
});

test('guest previews leave small results and user text alone and prioritize recent tools across turns', () => {
    const user: Message = { role: 'user', content: [{ type: 'text', text: '用户提问'.repeat(10000) }] };
    const small = [user, toolMessage('sqlRunner', { result: [{ count: 7 }], rowCount: 1 })];
    assert.deepEqual(guestToolPreview(small), small);
    const history = Array.from({ length: 12 }, (_, id) => toolMessage('sqlRunner', { result: [{ id, body: 'x'.repeat(14000) }] }, String(id)));
    const original = [user, ...history];
    const snapshot = structuredClone(original);
    const preview = guestToolPreview(original);
    assert.equal(preview.length, original.length);
    assert.deepEqual(preview[0], user);
    assert.deepEqual(preview.at(-1), snapshot.at(-1));
    assert.notDeepEqual(preview[1], snapshot[1]);
    const bytes = preview.slice(1).reduce((sum, message) => sum + Buffer.byteLength(JSON.stringify(toolValue(message))), 0);
    assert.ok(bytes <= 96 * 1024);
    assert.deepEqual(guestToolPreview(preview), preview);
    assert.deepEqual(original, snapshot);
});

test('a guest cannot override the server limits, pass headers, or enable provider tools or SDK downloads', async () => {
    const { model, calls, settled } = fixture();
    assert.ok(isGuestModel(model));
    const result = await model.doGenerate({ prompt, maxOutputTokens: 9999, headers: { secret: 'secret' }, providerOptions: { test: { override: true } } });
    assert.equal(result.response, undefined);
    assert.equal(calls[0].headers, undefined);
    assert.equal(calls[0].providerOptions, undefined);
    assert.equal(calls[0].maxOutputTokens, 40);
    await assert.rejects(async () => model.doGenerate({ prompt, tools: [{ type: 'provider', name: 'search', id: 'test.search', args: {} }] }), /Invalid guest request/);
    await assert.rejects(guestCallOptions.experimental_download(['https://example.invalid']), /disabled/);
    assert.equal(calls.length, 1);
    assert.deepEqual(settled, [{ inputTokens: 10, outputTokens: 20 }]);
});

test('stream ignores raw provider data and settles exact usage once', async () => {
    const { model, settled } = fixture(
        new ReadableStream({
            start(controller) {
                controller.enqueue({ type: 'raw', rawValue: 'internal' });
                controller.enqueue({ type: 'text-delta', id: 'id', delta: '123' });
                controller.enqueue({ type: 'finish', ...finish });
                controller.close();
            },
        }),
    );
    const reader = (await model.doStream({ prompt })).stream.getReader();
    assert.equal((await reader.read()).value?.type, 'text-delta');
    assert.equal((await reader.read()).value?.type, 'finish');
    assert.ok((await reader.read()).done);
    assert.deepEqual(settled, [{ inputTokens: 10, outputTokens: 20 }]);
});

test('stream without usage estimates visible output once, including interleaved tool arguments and reasoning', async () => {
    const { model, settled } = fixture(
        new ReadableStream({
            start(controller) {
                controller.enqueue({ type: 'text-delta', id: 'id', delta: '好' });
                controller.enqueue({ type: 'reasoning-delta', id: 'r', delta: 'abc' });
                controller.enqueue({ type: 'tool-input-start', id: 'a', toolName: 'list' });
                controller.enqueue({ type: 'tool-input-delta', id: 'a', delta: '{}' });
                controller.enqueue({ type: 'tool-call', toolCallId: 'b', toolName: 'scan', input: '{}' });
                controller.enqueue({ type: 'tool-call', toolCallId: 'a', toolName: 'list', input: '{}' });
                controller.enqueue({ type: 'finish', finishReason: finish.finishReason, usage: missingUsage });
                controller.close();
            },
        }),
    );
    const reader = (await model.doStream({ prompt })).stream.getReader();
    while (!(await reader.read()).done) {
        // Drain the stream through the normal finish and EOF paths.
    }
    assert.deepEqual(settled, [{ inputTokens: undefined, outputTokens: 6 }]);
});

test('generation keeps known input counts and bounds missing output estimates by the reservation', async () => {
    const usage = { ...missingUsage, inputTokens: finish.usage.inputTokens };
    const short = fixture(undefined, {
        usage,
        content: [
            { type: 'text', text: 'abc' },
            { type: 'reasoning', text: '好' },
            { type: 'tool-call', toolCallId: 'a', toolName: 'list', input: '{}' },
        ],
    });
    await short.model.doGenerate({ prompt });
    assert.deepEqual(short.settled, [{ inputTokens: 10, outputTokens: 4 }]);
    const long = fixture(undefined, { usage, content: [{ type: 'text', text: 'x'.repeat(1000) }] });
    await long.model.doGenerate({ prompt });
    assert.deepEqual(long.settled, [{ inputTokens: 10, outputTokens: 40 }]);
});

test('partial usage keeps reported reasoning and estimates only missing text', async () => {
    const { model, settled } = fixture(undefined, {
        usage: { ...missingUsage, outputTokens: { ...missingUsage.outputTokens, reasoning: 17 } },
        content: [
            { type: 'text', text: 'abc' },
            { type: 'reasoning', text: 'summary' },
        ],
    });
    await model.doGenerate({ prompt });
    assert.deepEqual(settled, [{ inputTokens: undefined, outputTokens: 18 }]);
});

test('abort and consumer cancellation release the same reservation once', async () => {
    let cancelled = 0;
    const { model, settled } = fixture(
        new ReadableStream({
            start(controller) {
                controller.enqueue({ type: 'text-delta', id: 'id', delta: '123' });
            },
            cancel() {
                cancelled++;
            },
        }),
    );
    const ac = new AbortController();
    const reader = (await model.doStream({ prompt, abortSignal: ac.signal })).stream.getReader();
    await reader.read();
    ac.abort();
    await reader.cancel();
    assert.equal(cancelled, 1);
    assert.deepEqual(settled, [{ outputTokens: 1 }]);
});

test('failed stream initialization and provider errors release reservations without leaking private metadata', async () => {
    const offline = fixture();
    await assert.rejects(async () => offline.model.doStream({ prompt }));
    assert.deepEqual(offline.settled, [{ outputTokens: 0 }]);
    const { model, settled } = fixture(
        new ReadableStream({
            start(controller) {
                controller.enqueue({ type: 'error', error: new Error('private metadata') });
            },
        }),
    );
    const reader = (await model.doStream({ prompt })).stream.getReader();
    const part = (await reader.read()).value;
    assert.ok(part?.type === 'error' && part.error instanceof Error);
    assert.equal(part.error.message, 'AI_GUEST_UNAVAILABLE');
    assert.ok((await reader.read()).done);
    assert.deepEqual(settled, [{ outputTokens: 0 }]);
});

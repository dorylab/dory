import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createAgentUIStream, type UIMessageChunk } from 'ai';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';

import { inputQuestion, inputQuestionStream, requestInput } from '@/lib/server/work-input';

const require = createRequire(import.meta.url);
const serverOnly = require.resolve('server-only');
require.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {} } as NodeJS.Module;
const { buildDoryChatAgent } = await import('@/lib/ai/agents/chat-agent');

test('a blocking question terminates the agent and reaches both the stream and the stored turn', async () => {
    const question = 'Which date range should I use?';
    let saved: string | undefined;
    const model = new MockLanguageModelV4({
        doStream: async () => ({
            stream: simulateReadableStream({
                chunks: [
                    { type: 'stream-start', warnings: [] },
                    { type: 'tool-call', toolName: 'requestInput', toolCallId: 'ask', input: JSON.stringify({ question }) },
                    {
                        type: 'finish',
                        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                        usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } },
                    },
                ],
            }),
        }),
    });
    const agent = buildDoryChatAgent({
        model,
        instructions: 'Resolve the missing date.',
        tools: { requestInput },
        context: {},
        requestId: 'turn',
        recordUsage: async () => {},
        requiredReport: { status: async () => 'missing' },
    });
    const stream = await createAgentUIStream({
        agent,
        uiMessages: [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'Prepare a report' }] }],
        onEnd: event => {
            saved = inputQuestion(event.responseMessage, false);
        },
    });
    const chunks: UIMessageChunk[] = [];
    for await (const chunk of stream.pipeThrough(inputQuestionStream())) chunks.push(chunk);
    assert.equal(model.doStreamCalls.length, 1);
    assert.equal(saved, question);
    assert.deepEqual(
        chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.delta),
        [question],
    );
    assert.equal(
        chunks.some(chunk => chunk.type.startsWith('tool-')),
        false,
    );
});

test('local agent input requires a standalone explicit heading and nonempty question', () => {
    const ask = (text: string) => inputQuestion({ id: 'a', role: 'assistant', parts: [{ type: 'text', text }] }, true);
    assert.equal(ask('Would you also like a chart?'), undefined);
    assert.equal(ask('**Needs input**'), undefined);
    assert.equal(ask('**Needs input**\n\n请指定日期范围。'), '请指定日期范围。');
});

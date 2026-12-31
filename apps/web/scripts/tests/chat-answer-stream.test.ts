import assert from 'node:assert/strict';
import test from 'node:test';
import { convertToModelMessages, validateUIMessages, type UIMessage, type UIMessageChunk } from 'ai';
import { z } from 'zod';

import { getChatResponseText, prepareChatHistory } from '@/lib/agent-runs/chat-response';
import { alignChatAnswerStream } from '@/lib/server/chat-answer-stream';

async function answer(saved: string | null, abort = false) {
    const stream = new ReadableStream<UIMessageChunk>({
        start(controller) {
            controller.enqueue({ type: 'text-start', id: 'text' });
            controller.enqueue({ type: 'text-delta', id: 'text', delta: 'Provider wording' });
            controller.enqueue({ type: 'text-end', id: 'text' });
            controller.enqueue(abort ? { type: 'abort' } : { type: 'finish' });
            controller.close();
        },
    }).pipeThrough(alignChatAnswerStream(async () => saved));
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return chunks;
}

test('local MCP providers display the saved final answer verbatim', async () => {
    const chunks = await answer('Saved answer');
    assert.deepEqual(
        chunks.filter(chunk => chunk.type === 'text-delta'),
        [{ type: 'text-delta', id: 'agent-final-answer', delta: 'Saved answer' }],
    );
    assert.equal(chunks.at(-1)?.type, 'finish');
});

test('missing structured completion and cancellation preserve the available answer', async () => {
    const chunks = await answer(null, true);
    assert.ok(chunks.some(chunk => chunk.type === 'text-delta' && chunk.delta === 'Provider wording'));
    assert.equal(chunks.at(-1)?.type, 'abort');
    assert.equal(getChatResponseText([{ type: 'tool-finishAnalysis', state: 'output-error', input: { finalAnswer: 'Unsaved conclusion' } }]), 'Unsaved conclusion');
    assert.equal(getChatResponseText([{ type: 'text', text: 'Historical answer' }]), 'Historical answer');
});

test('historical terminal tools remain available while interrupted calls are excluded from model history', () => {
    const history = prepareChatHistory([
        {
            id: 'old',
            role: 'assistant',
            parts: [
                { type: 'text', text: 'Earlier analysis' },
                { type: 'tool-retiredTool', state: 'output-available', toolCallId: 'done', input: {}, output: {} },
                { type: 'tool-retiredTool', state: 'input-streaming', toolCallId: 'aborted' },
                { type: 'tool-updateWorkReport', state: 'output-error', toolCallId: 'malformed', input: undefined, rawInput: '{"draft":', errorText: 'Invalid JSON' },
            ],
        },
    ]);
    assert.equal(history[0]?.parts.length, 2);
    assert.equal(history[0]?.parts[1]?.type, 'tool-retiredTool');
});

test('a report follow-up can reuse SQL evidence from a turn with an implicit connection', async () => {
    const input = { sql: 'SELECT COUNT(*) AS user_count FROM users;', database: 'main', reason: 'Count users', workspaceMode: 'none' };
    const output = { result: [{ user_count: 103 }], artifacts: [{ artifactId: 'users-count' }] };
    const messages: UIMessage[] = [
        { id: 'question', role: 'user', parts: [{ type: 'text', text: 'How many users do we have?' }] },
        { id: 'answer', role: 'assistant', parts: [{ type: 'tool-sqlRunner', toolCallId: 'count', state: 'output-available', input, output }] },
        { id: 'report', role: 'user', parts: [{ type: 'text', text: 'Generate report' }] },
    ];
    const tools = {
        sqlRunner: {
            inputSchema: z.object({ connectionId: z.string().min(1), sql: z.string().min(1) }),
            execute: async () => assert.fail('Replaying a completed query must not execute it again'),
        },
    };
    const validated = await validateUIMessages({ messages: prepareChatHistory(messages), tools });
    const prompt = await convertToModelMessages(validated, { tools });
    const call = prompt.find(message => message.role === 'assistant')?.content;
    assert.ok(Array.isArray(call) && call[0]?.type === 'tool-call');
    assert.deepEqual([call[0].toolName, call[0].toolCallId, call[0].input], ['sqlRunner', 'count', input]);
    const result = prompt.find(message => message.role === 'tool')?.content[0];
    assert.ok(result?.type === 'tool-result');
    assert.deepEqual([result.toolCallId, result.output], ['count', { type: 'json', value: output }]);
    assert.equal(messages[1].parts[0].type, 'tool-sqlRunner');
});

test('the plain-text reply after a failed save supersedes its draft answer', () => {
    assert.equal(
        getChatResponseText([
            { type: 'text', text: 'Inspecting the result.' },
            { type: 'tool-finishAnalysis', state: 'output-error', input: { finalAnswer: 'Draft conclusion' } },
            { type: 'text', text: '42 orders. The conclusion could not be saved.' },
        ]),
        '42 orders. The conclusion could not be saved.',
    );
});

test('model history includes the saved presentation while leaving original tool evidence intact', () => {
    const chart = { type: 'chart', chartType: 'line', data: [{ year: 2025, revenue: 42 }] };
    const history = prepareChatHistory([
        {
            id: 'edited',
            role: 'assistant',
            metadata: { chartOverrides: { call: { version: 1, presentation: { chartType: 'bar', title: 'Reviewed chart', xKey: 'year', yKeys: [{ key: 'revenue' }] } } } },
            parts: [{ type: 'tool-chartBuilder', toolCallId: 'call', input: {}, state: 'output-available', output: chart }],
        },
    ]);
    assert.deepEqual((history[0].parts[0] as { output: unknown }).output, chart);
    assert.equal(history[0].parts[1].type, 'text');
    assert.match(JSON.stringify(history[0].parts[1]), /Reviewed chart/);
});

test('approval alignment waits for SDK onEnd after finish, never leaking a split unsupported claim', async () => {
    let checked: string | null = null;
    const chunks = new ReadableStream<UIMessageChunk>({
        start(controller) {
            controller.enqueue({ type: 'text-start', id: 'answer' });
            controller.enqueue({ type: 'text-delta', id: 'answer', delta: '已提交' });
            controller.enqueue({ type: 'text-delta', id: 'answer', delta: '审批' });
            controller.enqueue({ type: 'text-end', id: 'answer' });
            controller.enqueue({ type: 'finish' });
            controller.close();
        },
    })
        .pipeThrough(
            new TransformStream<UIMessageChunk, UIMessageChunk>({
                flush() {
                    checked = 'No approval receipt';
                },
            }),
        )
        .pipeThrough(alignChatAnswerStream(async () => checked));
    const result = [];
    for await (const chunk of chunks) result.push(chunk);
    assert.deepEqual(
        result.map(chunk => chunk.type),
        ['text-start', 'text-delta', 'text-end', 'finish'],
    );
    assert.deepEqual(result[1], { type: 'text-delta', id: 'agent-final-answer', delta: 'No approval receipt' });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessageRecord, ChatSessionRecord } from '@dory/shared/types/chat';
import type { DBService } from '@dory/database';
import type { UIMessage } from 'ai';
import { applyChatInterruption, buildChatCompletionMetadata, summarizeChatCompletion } from '@/lib/ai/chat-response-state';
import { authorizedHistory, currentTurn, matchesWriteRetry, resolveResume, turnSnapshot } from '@/lib/server/chat-turn-context';
import { createChatTransport, projectApprovalMessages, reconcileFinish, syncHistory } from '@/lib/chat-context/transport';
import { requestsReportChart, resolveReportWorkflow } from '@/lib/chat-context/output-intent';
import { buildQueryChart } from '@/lib/agent-runs/chart-result';
import { getToolName, isTypedToolPart, buildTypedToolPreferredIndex } from '@/app/(app)/[organization]/[connectionId]/chatbot/thread/message-tool-compat';

const owner = { organizationId: 'org', userId: 'user' };
const db = {} as DBService;
const session = { id: 'chat', type: 'copilot', connectionId: 'c', tabId: 'editor' } as ChatSessionRecord;
const envelope = {
    version: 1 as const,
    surface: 'sql' as const,
    meta: { tabId: 'editor', connectionId: 'c' },
    context: { baseline: { database: 'production' }, draft: { editorText: 'select count(*) from orders', inferred: { tables: [], confidence: 'low' as const } } },
};
const body = { resumeMessageId: 'response', tabId: 'editor', connectionId: 'c', database: 'production', copilotEnvelope: envelope };
const question = { id: 'question', role: 'user', connectionId: 'c', parts: [{ type: 'text', text: '查订单' }] } as ChatMessageRecord;
const response = {
    id: 'response',
    role: 'assistant',
    metadata: { userMessageId: question.id, completion: { status: 'partial', completed: [], unfinished: ['DATABASE_REQUIRED'], canContinue: true } },
    parts: [],
} as unknown as ChatMessageRecord;

test('editing a failed write requires the original user turn and the same resolved data sources', () => {
    const prior = { ...response, metadata: { userMessageId: question.id, requestId: 'failed' } };
    const target = { connectionId: 'c', database: 'sales', activeSchema: 'analytics' };
    const before = { ...question, metadata: { turnScope: turnSnapshot(target) } };
    const history = [before, prior];
    assert.ok(matchesWriteRetry(history, 'failed', 'new', target));
    assert.ok(!matchesWriteRetry(history, 'other', 'new', target));
    assert.ok(!matchesWriteRetry(history, 'failed', before.id, target));
    assert.ok(!matchesWriteRetry([prior], 'failed', 'new', target));
    assert.ok(!matchesWriteRetry([question, prior], 'failed', 'new', target));
    assert.ok(!matchesWriteRetry([before, { ...prior, metadata: { ...prior.metadata, reportDocumentId: 'doc' } }], 'failed', 'new', target));
    for (const patch of [{ connectionId: 'other' }, { database: 'sandbox' }, { activeSchema: 'default' }, { projectId: 'other' }]) {
        assert.ok(!matchesWriteRetry(history, 'failed', 'new', { ...target, ...patch }));
    }
    const analysisScope = { connectionIds: ['a', 'b'], connectionMode: 'auto' as const, databasesByConnection: { b: 'sales' } };
    const project = { projectId: 'p', projectRevision: 1, analysisScope };
    const auto = [{ ...question, metadata: { turnScope: turnSnapshot(project) } }, prior];
    assert.ok(matchesWriteRetry(auto, 'failed', 'new', { ...project, analysisScope: { ...analysisScope, connectionIds: ['b', 'a'], databasesByConnection: { b: ['sales'] } } }));
    assert.ok(!matchesWriteRetry(auto, 'failed', 'new', { ...project, projectRevision: 2 }));
    assert.ok(!matchesWriteRetry(auto, 'failed', 'new', { ...project, analysisScope: { ...analysisScope, connectionIds: ['a'] } }));
    assert.ok(!matchesWriteRetry(auto, 'failed', 'new', { ...project, analysisScope: { ...analysisScope, databasesByConnection: {} } }));
});

test('Copilot restores the verified turn, rejects a different tab, connection or edited draft, and never snapshots the SQL text', async () => {
    const turnScope = turnSnapshot({ connectionId: 'c', database: 'sales', activeSchema: 'analytics', tabId: 'editor' }, envelope);
    const history = [{ ...question, metadata: { turnScope } }, response];
    assert.ok(!JSON.stringify(turnScope).includes('select count'));
    const restored = await resolveResume(db, owner, session, history, body);
    assert.equal(restored.selection.database, 'sales');
    assert.equal(restored.selection.activeSchema, 'analytics');
    assert.equal(restored.copilotEnvelope?.surface === 'sql' && restored.copilotEnvelope.context.baseline.database, 'sales');
    assert.equal(restored.needsDatabase, false);
    for (const patch of [
        { tabId: 'changed' },
        { connectionId: 'other' },
        { copilotEnvelope: { ...envelope, context: { ...envelope.context, draft: { ...envelope.context.draft, editorText: 'select 2' } } } },
    ])
        await assert.rejects(resolveResume(db, owner, session, history, { ...body, ...patch }), /original|editor/);
});

test('an unverifiable legacy database requires a new explicit selection and strips the old editor, evidence and target', async () => {
    const history = [question, response];
    const old = await resolveResume(db, owner, { ...session, activeDatabase: 'production' }, history, body);
    assert.equal(old.needsDatabase, true);
    await assert.rejects(resolveResume(db, owner, session, history, { ...body, restartDatabase: { connectionId: 'other', database: 'bad' } }), /Invalid data source/);
    const chosen = await resolveResume(db, owner, session, history, { ...body, restartDatabase: { connectionId: 'c', database: 'sales' } });
    assert.equal(chosen.restart, true);
    assert.deepEqual(chosen.executionScope?.databasesByConnection, { c: 'sales' });
    assert.equal(chosen.selection.database, 'sales');
    assert.equal(chosen.copilotEnvelope, null);
    assert.equal(chosen.report, undefined);
    const current: UIMessage = { id: 'fresh', role: 'user', parts: [{ type: 'text', text: chosen.text }] };
    assert.deepEqual(authorizedHistory(history, current, true), [current]);
    assert.deepEqual(
        authorizedHistory([...history, { ...question, id: 'fresh', metadata: { analysisRestart: true } }], { ...current, id: 'followup' }, false).map(m => m.id),
        ['fresh', 'followup'],
    );
});

test('only a matching server run can restore legacy scope, and a knowledge-only project never requires SQL access', async () => {
    const old = { ...response, metadata: { ...response.metadata, requestId: 'r', agentRunId: 'run' } };
    for (const requestId of ['different', 'r']) {
        const service = {
            works: {
                getById: async () => ({ connectionId: 'c', metadata: { chatId: 'chat', source: 'internal_chat', chatTurn: { requestId, database: 'sales' }, database: 'stale' } }),
            },
        } as unknown as DBService;
        const result = await resolveResume(service, owner, session, [question, old], body);
        assert.equal(result.needsDatabase, requestId !== 'r');
        if (requestId === 'r') assert.equal(result.selection.database, 'sales');
    }
    const knowledge = { ...question, connectionId: null, metadata: { projectScope: { projectId: 'project', connectionMode: 'none', connectionIds: [] } } };
    const result = await resolveResume(db, owner, { ...session, projectId: 'project', type: 'global', connectionId: null, tabId: null }, [knowledge, response], {
        resumeMessageId: 'response',
        analysisScope: { connectionIds: ['other'] },
    });
    assert.equal(result.needsDatabase, false);
    assert.equal(result.selection.analysisScope?.connectionMode, 'none');
});

test('DefaultChatTransport submits only the active question. Stale server responses and forged client history cannot replace it', async t => {
    const a: UIMessage = { id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'private A' }] };
    const b: UIMessage = { id: 'b', role: 'user', parts: [{ type: 'text', text: 'B' }] };
    const transport = createChatTransport();
    let payload = '';
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
        payload = String(init.body);
        assert.equal(new Headers(init.headers).get('x-dory-organization-id'), 'org');
        return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    });
    await transport.sendMessages({
        chatId: 'B',
        trigger: 'submit-message',
        messageId: undefined,
        messages: [a, b],
        abortSignal: undefined,
        headers: { 'x-dory-organization-id': 'org' },
        body: { chatId: 'B' },
    });
    assert.deepEqual(JSON.parse(payload).messages, [b]);
    assert.equal(JSON.parse(payload).requestMessageId, 'b');
    assert.deepEqual(authorizedHistory([], currentTurn([a, b]), false), [b]);
    assert.throws(() => currentTurn([a, b], 'a'));
    assert.deepEqual(syncHistory([b], [a]), [b]);
    const finished = { ...a, metadata: { requestId: 'recent', revision: 2, completion: { status: 'completed' } } };
    for (const metadata of [
        { requestId: 'stale', revision: 3, completion: {} },
        { requestId: 'recent', revision: 1, completion: {} },
        { requestId: 'recent', revision: 2 },
    ]) {
        assert.deepEqual(syncHistory([finished], [{ ...a, metadata }]), [finished]);
    }
    assert.deepEqual(syncHistory([b], [{ ...b, metadata: { revision: 2 } }])[0].metadata, { revision: 2 });
});

test('Work and Chat project approval receipts only onto matching assistant turns without changing live SDK messages', () => {
    const pending = { status: 'partial', completed: [], unfinished: ['APPROVAL_PENDING'], canContinue: false };
    const reply = (id: string): UIMessage => ({ id, role: 'assistant', parts: [], metadata: { requestId: id, completion: pending, revision: 4 } });
    const messages: UIMessage[] = [
        { ...reply('batch'), role: 'user' },
        reply('batch'),
        reply('action'),
        reply('other'),
        { id: 'active', role: 'assistant', parts: [{ type: 'text', text: 'typing', state: 'streaming' }], metadata: { requestId: 'active' } },
    ];
    const rendered = projectApprovalMessages(messages, {
        batches: [{ id: 'b', requestId: 'batch', status: 'success', connection: 'db', database: 'main', steps: [] }],
        actions: [{ id: 'a', requestId: 'action', actionId: 'connection.createLocalSample', status: 'rejected' }],
    });
    assert.equal(rendered[0], messages[0]);
    assert.deepEqual(rendered[1].metadata, { requestId: 'batch', revision: 4, responseStatus: 'completed', completion: { ...pending, status: 'completed', unfinished: [] } });
    assert.equal((rendered[2].metadata as { responseStatus: string }).responseStatus, 'aborted');
    assert.equal(rendered[3], messages[3]);
    assert.equal(rendered[4], messages[4]);
    assert.deepEqual(pending.unfinished, ['APPROVAL_PENDING']);
    assert.equal((messages[1].metadata as { completion: unknown }).completion, pending);
});

test('receipt projection includes pending siblings hidden by the current source picker', () => {
    const message: UIMessage = {
        id: 'a',
        role: 'assistant',
        parts: [],
        metadata: { requestId: 'turn', completion: { status: 'partial', completed: [], unfinished: ['APPROVAL_PENDING'], canContinue: false } },
    };
    const [projected] = projectApprovalMessages([message], {
        batches: [{ id: 'visible', requestId: 'turn', status: 'success', connection: 'db', database: 'main', steps: [] }],
        approvalReceipts: [
            { requestId: 'turn', status: 'success' },
            { requestId: 'turn', status: 'pending' },
        ],
    });
    assert.equal(projected, message);
});

test('SDK stop and disconnect reconcile only the originating turn, even if a newer message arrived', async () => {
    const user: UIMessage = { id: 'u', role: 'user', parts: [] };
    const message: UIMessage = { id: 'r', role: 'assistant', parts: [{ type: 'text', text: 'partial', state: 'streaming' }], metadata: { requestId: 'req' } };
    for (const isAbort of [true, false]) {
        let messages = [user, message];
        const saved = { ...message, metadata: { requestId: 'req', userMessageId: 'u', completion: { status: 'aborted', canContinue: true } } };
        await reconcileFinish(
            { isAbort, isDisconnect: !isAbort, isError: !isAbort, message, messages },
            update => {
                messages = update(messages);
            },
            async () => {
                assert.equal((messages[1].metadata as { responseStatus: string }).responseStatus, isAbort ? 'aborted' : 'partial');
                if (!isAbort) messages.push({ ...user, id: 'next' });
                return { messages: [user, saved] };
            },
        );
        assert.equal(messages.at(-1)?.id, isAbort ? 'r' : 'next');
        if (isAbort) assert.deepEqual(messages[1], saved);
    }
});

test('partial text never turns a truncated, filtered, interrupted or invalid tool response into success', () => {
    const message: UIMessage = { id: 'r', role: 'assistant', parts: [{ type: 'text', text: 'partial' }] };
    for (const [finishReason, code] of [
        ['length', 'RESPONSE_TRUNCATED'],
        ['interrupted', 'EXECUTION_INTERRUPTED'],
        ['content-filter', 'CONTENT_FILTERED'],
        ['stop', 'TEXT_TOOL_CALL'],
    ]) {
        const metadata = buildChatCompletionMetadata({
            message,
            finishReason,
            responseError: null,
            progressError: null,
            isAborted: false,
            blockedToolCall: finishReason === 'stop',
        });
        const summary = summarizeChatCompletion({ message, actions: [], aborted: false });
        assert.equal(metadata.responseStatus, 'partial');
        const completion = applyChatInterruption(summary, metadata.interruption);
        assert.equal(completion.status, 'partial');
        assert.deepEqual(completion.unfinished, [code]);
        assert.equal(completion.canContinue, finishReason !== 'content-filter');
        assert.equal(applyChatInterruption({ ...summary, completed: ['pluginWrite'] }, code).canContinue, false);
    }
});

test('chart evidence matches the preview set, ambiguous batches are rejected and chart opt-out is respected', () => {
    for (const text of ['请画图', 'Draw a chart', 'グラフを作って', 'Crea un gráfico']) assert.ok(requestsReportChart(text));
    for (const text of ['请不要画图', 'without a chart', 'no chart', 'sin gráfico', 'グラフなし', '`chart`']) assert.ok(!requestsReportChart(text));
    const output = {
        type: 'sql-result',
        ok: true,
        sessionId: 's',
        previewSetIndex: 4,
        resultSetIds: [
            { sessionId: 's', setIndex: 2 },
            { sessionId: 's', setIndex: 4 },
        ],
        artifactIds: ['wrong', 'right'],
        rowCount: 5,
        previewRows: [{ x: 'a', y: 1 }],
    };
    const chart = (value: unknown) =>
        buildQueryChart({ chartType: 'bar', xKey: 'x', yKeys: [{ key: 'y' }] }, [{ role: 'assistant', parts: [{ type: 'dynamic-tool', toolName: 'sqlRunner', output: value }] }]);
    assert.equal(chart(output).source?.artifactId, 'right');
    assert.equal(chart(output).source?.truncated, true);
    assert.equal(chart({ ...output, previewSetIndex: undefined }).dataState, 'missing');
    assert.equal(chart({ ...output, sessionId: 'wrong' }).dataState, 'missing');
});

test('static, dynamic and legacy tool messages share the same label and the final SDK tool part wins', () => {
    const parts = [
        { type: 'tool-sqlRunner', toolCallId: 'x', state: 'input-available' },
        { type: 'dynamic-tool', toolName: 'sqlRunner', toolCallId: 'x', state: 'output-available' },
        { type: 'tool_call', callId: 'legacy', tool: 'sqlRunner' },
    ];
    assert.deepEqual(parts.map(getToolName), ['sqlRunner', 'sqlRunner', 'sqlRunner']);
    assert.deepEqual(parts.map(isTypedToolPart), [true, true, false]);
    assert.equal(buildTypedToolPreferredIndex(parts).get('x'), 1);
});

test('automatic scope is frozen before reauthorization and later turns cannot be crossed', async () => {
    const turnScope = turnSnapshot({ connectionId: null, analysisScope: { connectionIds: ['old'], connectionMode: 'auto', databasesByConnection: { old: 'sales' } } });
    const history = [{ ...question, connectionId: null, metadata: { turnScope } }, response];
    const global = { ...session, type: 'global' as const, connectionId: null, tabId: null };
    const request = { resumeMessageId: response.id, analysisScope: { connectionIds: ['new'] } };
    const result = await resolveResume(db, owner, global, history, request);
    assert.equal(result.selection.analysisScope?.connectionMode, 'manual');
    assert.deepEqual(result.selection.analysisScope?.connectionIds, ['old']);
    await assert.rejects(resolveResume(db, owner, global, [...history, { ...question, id: 'new' }], request), /cannot be resumed/);
});

test('continuing report creation updates only the original verified draft', () => {
    for (const text of ['帮我生成一份报告', 'Create a new report']) {
        const flow = resolveReportWorkflow({ outputIntent: 'answer', references: [] }, text, 'draft', [], true);
        assert.equal(flow.documentId, 'draft');
        assert.equal(flow.requireUpdate, true);
        assert.equal(flow.outputIntent, 'answer');
    }
});

test('an interrupted legacy continuation preserves its verified database and saved report on the next attempt', async () => {
    const report = { documentId: 'report', revision: 3, version: 2, saved: true };
    const root = { ...question, parts: [{ type: 'text' as const, text: '汇总销售额，生成柱状图报告' }] };
    const next = { ...question, id: 'continue', metadata: { turnScope: turnSnapshot({ connectionId: 'c', database: 'sales', tabId: 'editor' }, envelope) } };
    const completion = summarizeChatCompletion({
        message: { id: 'x', role: 'assistant', parts: [{ type: 'text', text: 'done' }] },
        actions: [],
        aborted: false,
        chartRequired: true,
        report,
    });
    assert.equal(completion.status, 'completed');
    const second = {
        ...response,
        id: 'second',
        metadata: { userMessageId: next.id, resumeUserMessageId: root.id, completion: applyChatInterruption(completion, 'RESPONSE_TRUNCATED') },
    };
    const resume = await resolveResume(db, owner, session, [root, response, next, second], { ...body, resumeMessageId: second.id });
    assert.equal(resume.text, root.parts[0].text);
    assert.equal(resume.selection.database, 'sales');
    assert.deepEqual(resume.report, report);
    assert.equal(resume.needsDatabase, false);
});

test('legacy analytics and query receipts need a choice but pure text cannot silently use SQL', async () => {
    const global = { ...session, type: 'global' as const, tabId: null };
    const request = { resumeMessageId: response.id };
    for (const [text, completed, required] of [
        ['汇总 2025 年销售额', [], true],
        ['继续', ['sqlRunner'], true],
        ['Hello', [], false],
    ] as const) {
        const prior = {
            ...response,
            metadata: { userMessageId: question.id, completion: { status: 'partial', completed, unfinished: ['EXECUTION_INTERRUPTED'], canContinue: true } },
        };
        const resume = await resolveResume(db, owner, global, [{ ...question, parts: [{ type: 'text', text }] }, prior], request);
        assert.equal(resume.needsDatabase, required);
        if (!required) assert.equal(resume.executionScope?.connectionMode, 'none');
    }
});

test('choosing a replacement database cannot expand a mixed Work scope', async () => {
    const turnScope = turnSnapshot({ connectionId: null, analysisScope: { connectionIds: ['a', 'b'], connectionMode: 'manual', databasesByConnection: { a: 'sales' } } });
    const history = [{ ...question, connectionId: null, metadata: { turnScope } }, response];
    const global = { ...session, type: 'global' as const, connectionId: null, tabId: null };
    const request = { resumeMessageId: response.id, restartDatabase: { connectionId: 'a', database: 'production' } };
    await assert.rejects(resolveResume(db, owner, global, history, request), /Invalid data source/);
    const result = await resolveResume(db, owner, global, history, { ...request, restartDatabase: { connectionId: 'a', database: 'sales' } });
    assert.deepEqual(result.selection.analysisScope?.connectionIds, ['a']);
    assert.deepEqual(result.selection.analysisScope?.databasesByConnection, { a: 'sales' });
});

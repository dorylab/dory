import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentUIStreamResponse, ToolLoopAgent, type UIMessage } from 'ai';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';

import {
    buildChatCompletionMetadata,
    buildChatResponseMetadata,
    discardRejectedChatTurn,
    getAssistantResponseError,
    getReportSaveError,
    hasLaterAssistantResponse,
} from '@/lib/ai/chat-response-state';

const failed: UIMessage = { id: 'failed', role: 'assistant', parts: [] };
const user: UIMessage = { id: 'user', role: 'user', parts: [{ type: 'text', text: 'Retry' }] };
const answer: UIMessage = { id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'Query returned 12.' }] };

test('a rejected model removes just the pending turn, including an empty stream start', () => {
    assert.deepEqual(discardRejectedChatTurn([answer, user], user.id), [answer]);
    assert.deepEqual(discardRejectedChatTurn([answer, user, failed], user.id), [answer]);
    assert.deepEqual(discardRejectedChatTurn([user, answer], user.id), [user, answer]);
    assert.deepEqual(discardRejectedChatTurn([user, failed], 'another-turn'), [user, failed]);
});

test('a historical empty response is collapsed only after a later usable reply completes', () => {
    assert.equal(hasLaterAssistantResponse([failed], 0, 'ready'), false);
    assert.equal(hasLaterAssistantResponse([failed, user], 0, 'ready'), false);
    assert.equal(hasLaterAssistantResponse([failed, user, answer], 0, 'streaming'), false);
    assert.equal(hasLaterAssistantResponse([failed, user, answer], 0, 'error'), false);
    assert.equal(hasLaterAssistantResponse([failed, user, answer], 0, 'ready'), true);
    assert.equal(hasLaterAssistantResponse([failed, user, answer, user], 0, 'submitted'), true);
});

test('further empty, reasoning-only and failed replies do not imply recovery', () => {
    const reasoning: UIMessage = { id: 'reasoning', role: 'assistant', parts: [{ type: 'reasoning', text: 'Thinking' }] };
    const partialFailure = { ...answer, metadata: buildChatResponseMetadata({}, undefined, 'Connection closed') };
    const legacyFailure = { ...answer, metadata: { finishReason: 'error' } };
    for (const later of [failed, reasoning, partialFailure, legacyFailure]) {
        assert.equal(hasLaterAssistantResponse([failed, user, later], 0, 'ready'), false);
    }
});

test('successful tool output can resolve an earlier empty response without a prose answer', () => {
    const output: UIMessage = {
        id: 'tool',
        role: 'assistant',
        parts: [{ type: 'dynamic-tool', toolCallId: 'sql-1', toolName: 'sqlRunner', state: 'output-available', input: {}, output: { ok: true, rowCount: 1 } }],
    };
    assert.equal(hasLaterAssistantResponse([failed, user, output], 0, 'ready'), true);
    const denied: UIMessage = {
        ...output,
        parts: [{ type: 'dynamic-tool', toolCallId: 'sql-1', toolName: 'sqlRunner', state: 'output-available', input: {}, output: { ok: false, error: 'denied' } }],
    };
    assert.equal(hasLaterAssistantResponse([failed, user, denied], 0, 'ready'), false);
});

test('the actual AI SDK failure stream retains its error in persisted response metadata', async () => {
    const reason = 'Codex CLI rejected approval_mode configuration';
    let responseError: string | null = null;
    let saved: UIMessage | undefined;
    const agent = new ToolLoopAgent({
        model: new MockLanguageModelV4({
            doStream: async () => ({
                stream: simulateReadableStream({ chunks: [{ type: 'error', error: new Error(reason) }] }),
            }),
        }),
    });
    const response = await createAgentUIStreamResponse({
        agent,
        uiMessages: [user],
        onError: error => {
            responseError = error instanceof Error ? error.message : 'AI_SERVICE_UNAVAILABLE';
            return responseError;
        },
        onEnd: event => {
            saved = {
                ...event.responseMessage,
                metadata: { ...buildChatResponseMetadata(event.responseMessage.metadata, event.finishReason, responseError), sessionTitle: 'Keep title' },
            };
        },
    });
    await response.text();
    assert.ok(saved);
    const restored: UIMessage = JSON.parse(JSON.stringify(saved));
    assert.equal(getAssistantResponseError(restored), reason);
    assert.deepEqual(restored.metadata, { sessionTitle: 'Keep title', finishReason: 'error', responseError: reason });
    assert.equal(hasLaterAssistantResponse([failed, user, restored], 0, 'ready'), false);
    assert.equal(hasLaterAssistantResponse([restored, user, answer], 0, 'ready'), true);
    assert.equal(getAssistantResponseError(restored), reason);
});

test('successful responses preserve metadata without an error', () => {
    const metadata = buildChatResponseMetadata({ sessionTitle: 'Keep title' }, 'stop', null);
    assert.deepEqual(metadata, { sessionTitle: 'Keep title', finishReason: 'stop' });
    assert.equal(getAssistantResponseError({ ...answer, metadata }), undefined);
});

test('progress interruption remains a visible failure even when the model ends with SQL text', () => {
    const message: UIMessage = { ...answer, parts: [{ type: 'text', text: 'SELECT COUNT(order_id) FROM orders;' }] };
    const reason = 'Analysis stopped before the query executed. Please retry.';
    const metadata = buildChatCompletionMetadata({ message, finishReason: 'stop', responseError: null, progressError: reason, isAborted: false });
    const restored: UIMessage = JSON.parse(JSON.stringify({ ...message, metadata }));
    assert.equal(metadata.responseStatus, 'failed');
    assert.equal(metadata.finishReason, 'error');
    assert.equal(getAssistantResponseError(restored), reason);
    assert.equal(hasLaterAssistantResponse([failed, user, restored], 0, 'ready'), false);
});

test('a terminal SDK failure without error text never completes a response with partial output', async () => {
    const { summarizeChatCompletion } = await import('@/lib/ai/chat-response-state');
    const metadata = buildChatCompletionMetadata({ message: answer, finishReason: 'error', responseError: null, progressError: null, isAborted: false });
    const result = summarizeChatCompletion({ message: answer, actions: [], failed: metadata.responseStatus === 'failed', aborted: false });
    assert.equal(result.status, 'partial');
    assert.deepEqual(result.unfinished, ['EXECUTION_INTERRUPTED']);
});

test('recovered tool errors do not turn a successful answer into a failure', () => {
    const options = { message: answer, finishReason: 'stop', responseError: 'Temporary tool error', progressError: null, isAborted: false };
    assert.deepEqual(buildChatCompletionMetadata(options), { finishReason: 'stop', responseStatus: 'completed' });
    assert.equal(buildChatCompletionMetadata({ ...options, isAborted: true }).responseStatus, 'aborted');
});

test('report saving failure is distinct from an empty or failed answer and recognizes old history', () => {
    const partial = { ...answer, metadata: { finishReason: 'stop', reportSave: { status: 'failed', error: 'Storage unavailable' } } };
    assert.equal(getReportSaveError(partial), 'Storage unavailable');
    assert.equal(getAssistantResponseError(partial), undefined);
    assert.equal(getReportSaveError({ ...answer, metadata: { reportSave: { status: 'saved' } } }), undefined);
    assert.equal(
        getReportSaveError({ ...answer, metadata: { responseError: 'Create and save the requested report before completing this turn.' } }),
        'Create and save the requested report before completing this turn.',
    );
    assert.equal(getReportSaveError({ ...answer, metadata: { responseError: 'Connection closed' } }), undefined);
});

test('completion distinguishes partial work, recovered tools, unsaved edits and cancellation', async () => {
    const { summarizeChatCompletion, getChatCompletion } = await import('@/lib/ai/chat-response-state');
    const { chatToolFailure } = await import('@dory/shared/types/chat-tool-error');
    const message = { id: 'answer', role: 'assistant' as const, parts: [{ type: 'text' as const, text: 'The verified count is 42.' }] };
    const failed = { id: 'chart', toolName: 'chartBuilder', state: 'failed' as const, failure: chatToolFailure(new Error('Chart fields do not match'), 'chartBuilder') };
    const partial = summarizeChatCompletion({ message, actions: [failed], aborted: false, report: { documentId: 'report', saved: false } });
    assert.equal(partial.status, 'partial');
    assert.ok(partial.unfinished.includes('REPORT_NOT_SAVED'));
    assert.equal(partial.canContinue, true);
    assert.deepEqual(getChatCompletion({ ...message, metadata: { completion: partial } }), partial);
    const recovered = summarizeChatCompletion({ message, actions: [failed, { id: 'fixed', toolName: 'chartBuilder', retryOf: 'chart', state: 'completed' }], aborted: false });
    assert.equal(recovered.status, 'completed');
    assert.deepEqual(recovered.unfinished, []);
    assert.equal(summarizeChatCompletion({ message, actions: [], aborted: true }).status, 'aborted');
});

test('unlinked legacy preflight failures remain visible after another call succeeds', async () => {
    const { summarizeChatCompletion } = await import('@/lib/ai/chat-response-state');
    const parts: UIMessage['parts'] = [{ type: 'dynamic-tool', toolCallId: 'invalid', toolName: 'chartBuilder', state: 'output-error', input: {}, errorText: 'Invalid fields' }];
    const completion = () => summarizeChatCompletion({ message: { id: 'preflight', role: 'assistant', parts }, actions: [], aborted: false });
    assert.equal(completion().status, 'failed');
    assert.deepEqual(completion().unfinished, ['INVALID_FIELDS']);
    parts.push({ type: 'dynamic-tool', toolCallId: 'repaired', toolName: 'chartBuilder', state: 'output-available', input: {}, output: { ok: true } });
    assert.equal(completion().status, 'partial');
    assert.deepEqual(completion().unfinished, ['INVALID_FIELDS']);
});

test('independent SQL calls never repair each other in any reservation or completion order', async () => {
    const { summarizeChatCompletion } = await import('@/lib/ai/chat-response-state');
    const { initialChatCheckpoints, applyCheckpointCommand } = await import('@dory/shared/types/chat-checkpoints');
    const { chatToolFailure } = await import('@dory/shared/types/chat-tool-error');
    const failure = chatToolFailure('Unknown column', 'sqlRunner');
    const parts: UIMessage['parts'] = [
        { type: 'dynamic-tool', toolName: 'sqlRunner', toolCallId: 'sdk-a', state: 'output-error', input: {}, errorText: 'Unknown column' },
        { type: 'dynamic-tool', toolName: 'sqlRunner', toolCallId: 'sdk-b', state: 'output-available', input: {}, output: { ok: true } },
    ];
    for (const reserve of [
        ['a', 'b'],
        ['b', 'a'],
    ]) {
        for (const settle of [
            ['a', 'b'],
            ['b', 'a'],
        ]) {
            const state = initialChatCheckpoints();
            const command = (c: import('@dory/shared/types/chat-checkpoints').CheckpointCommand) => applyCheckpointCommand(state, 'turn', c);
            const completion = () => summarizeChatCompletion({ message: { ...answer, parts }, actions: state.actions, aborted: false });
            for (const id of reserve) command({ kind: 'reserve', id, toolName: 'dory_run_readonly_sql', toolCallId: 'sdk-' + id, stage: 'query', fingerprint: id });
            for (const id of settle) command({ kind: 'settle', id, failed: id === 'a', failure: id === 'a' ? failure : undefined, result: '' });
            assert.equal(completion().status, 'partial');
            assert.deepEqual(completion().unfinished, ['INVALID_FIELDS']);
            assert.deepEqual(completion().completed, ['sqlRunner']);
            const repair = (id: string, retryOf: string) => command({ kind: 'reserve', id, retryOf, toolName: 'dory_run_readonly_sql', stage: 'query', fingerprint: id });
            assert.equal(repair('first', 'sdk-a').accepted, true);
            assert.equal(repair('parallel', 'a').control, 'answer_required');
            command({ kind: 'settle', id: 'first', failed: true, failure, result: '' });
            assert.equal(repair('corrected', 'first').accepted, true);
            command({ kind: 'settle', id: 'corrected', failed: false, result: '' });
            assert.equal(state.recoveryActions, 2);
            assert.equal(completion().status, 'completed');
            assert.deepEqual(completion().unfinished, []);
        }
    }
});

test('recovery budgets follow each operation and preserve its target and turn limits', async () => {
    const { applyCheckpointCommand, initialChatCheckpoints } = await import('@dory/shared/types/chat-checkpoints');
    const { chatToolFailure } = await import('@dory/shared/types/chat-tool-error');
    const state = initialChatCheckpoints();
    const run = (cmd: import('@dory/shared/types/chat-checkpoints').CheckpointCommand) => applyCheckpointCommand(state, 'turn', cmd);
    const reserve = (id: string, retryOf?: string, database = 'sales') =>
        run({ kind: 'reserve', id, toolName: 'sqlRunner', stage: 'query', fingerprint: id, retryOf, target: { database } });
    const fail = (id: string) => run({ kind: 'settle', id, failed: true, result: '', failure: chatToolFailure('Unknown column', 'sqlRunner') });
    assert.ok(reserve('a').accepted);
    fail('a');
    assert.equal(reserve('other-db', 'a', 'other').control, 'answer_required');
    assert.equal(reserve('a1', 'a').accepted, true);
    fail('a1');
    assert.equal(reserve('a2', 'a1').accepted, true);
    fail('a2');
    assert.equal(reserve('a3', 'a2').control, 'answer_required');
    for (const id of ['b', 'c']) {
        assert.equal(reserve(id).accepted, true);
        fail(id);
        assert.equal(reserve(id + '1', id).accepted, true);
        fail(id + '1');
    }
    assert.equal(state.recoveryActions, 4);
    assert.equal(reserve('c2', 'c1').control, 'answer_required');
    assert.equal(reserve('d').accepted, true);
});

test('an SDK step admits one write even if its first submission finishes before the next reserve', async () => {
    const { applyCheckpointCommand, initialChatCheckpoints } = await import('@dory/shared/types/chat-checkpoints');
    const state = initialChatCheckpoints();
    const reserve = (id: string, stepId: number, toolName: string) =>
        applyCheckpointCommand(state, 'turn', { kind: 'reserve', id, stepId, toolName, stage: 'output', fingerprint: id });
    assert.equal(reserve('one', 1, 'workWrite').accepted, true);
    applyCheckpointCommand(state, 'turn', { kind: 'settle', id: 'one', writeOutcome: 'success', failed: false, result: '' });
    assert.equal(reserve('two', 1, 'pluginWrite').control, 'answer_required');
    assert.equal(reserve('three', 2, 'pluginWrite').accepted, true);
});

test('pending approvals and unconfirmed writes never become completed or resumable through UI or checkpoint replay', async () => {
    const { summarizeChatCompletion } = await import('@/lib/ai/chat-response-state');
    const verified = summarizeChatCompletion({ message: answer, actions: [], aborted: false, approvalPending: true });
    assert.equal(verified.status, 'partial');
    assert.deepEqual(verified.unfinished, ['APPROVAL_PENDING']);
    assert.equal(verified.canContinue, false);
    for (const [status, code] of [
        ['pending', 'APPROVAL_PENDING'],
        ['unknown', 'WRITE_UNCONFIRMED'],
        ['duplicate', 'WRITE_UNCONFIRMED'],
    ] as const) {
        const output = { status };
        const parts: UIMessage['parts'] = [{ type: 'dynamic-tool', toolName: 'pluginWrite', toolCallId: 'write', state: 'output-available', input: {}, output }];
        for (const completion of [
            summarizeChatCompletion({ message: { ...answer, parts }, actions: [], aborted: false }),
            summarizeChatCompletion({ message: answer, actions: [{ id: 'write', toolName: 'pluginWrite', state: 'completed', result: JSON.stringify(output) }], aborted: false }),
            summarizeChatCompletion({
                message: answer,
                actions: [{ id: 'write', toolName: 'dory_write', state: 'completed', result: JSON.stringify({ actionId: 'query.change', data: output }) }],
                aborted: false,
            }),
        ]) {
            assert.deepEqual(completion.unfinished, [code]);
            assert.deepEqual(completion.completed, []);
            assert.equal(completion.canContinue, false);
        }
    }
});

test('a linked and verified draft update resolves an earlier report creation failure', async () => {
    const { summarizeChatCompletion } = await import('@/lib/ai/chat-response-state');
    const completion = summarizeChatCompletion({
        message: answer,
        aborted: false,
        report: { documentId: 'saved', revision: 3, saved: true },
        actions: [
            { id: 'create', toolName: 'createWorkReport', state: 'failed' },
            { id: 'update', retryOf: 'create', toolName: 'updateWorkReport', state: 'completed' },
        ],
    });
    assert.equal(completion.status, 'completed');
    assert.deepEqual(completion.unfinished, []);
});

test('repeated continuation retains the original chart request and rejects unavailable history', async () => {
    const { getChatResumeRequest } = await import('@/lib/ai/chat-response-state');
    const root: UIMessage = { id: 'original', role: 'user', parts: [{ type: 'text', text: 'Add a pie chart to this report.' }] };
    const continuation: UIMessage = { id: 'continue', role: 'user', parts: [{ type: 'text', text: 'Continue unfinished steps' }] };
    const completion = { status: 'partial', completed: [], unfinished: ['REPORT_NOT_SAVED'], canContinue: true };
    const first: UIMessage = { id: 'first', role: 'assistant', parts: [], metadata: { userMessageId: root.id, completion } };
    const second: UIMessage = { id: 'second', role: 'assistant', parts: [], metadata: { userMessageId: continuation.id, resumeUserMessageId: root.id, completion } };
    const history = [root, first, continuation, second];
    assert.equal(getChatResumeRequest(history, first.id)?.id, root.id);
    assert.equal(getChatResumeRequest(history, second.id)?.id, root.id);
    assert.equal(getChatResumeRequest(history.slice(1), second.id), null);
    assert.equal(getChatResumeRequest(history, 'unknown'), null);
});

test('a submitted retry clears only its own input preflight and remains pending a decision', async () => {
    const { summarizeChatCompletion } = await import('@/lib/ai/chat-response-state');
    const preflight = { id: 'invalid', state: 'failed', toolName: 'dory_write', writeOutcome: 'preflight' } as const;
    const submitted = { ...preflight, id: 'fixed', operationId: 'invalid', retryOf: 'invalid', writeOutcome: 'pending', receiptId: 'receipt' } as const;
    const completion = summarizeChatCompletion({ message: answer, actions: [preflight, submitted], aborted: false });
    assert.deepEqual(completion.unfinished, ['APPROVAL_PENDING']);
    assert.equal(completion.canContinue, false);
    for (const other of [
        { ...submitted, receiptId: undefined },
        { ...submitted, operationId: 'other' },
        { ...submitted, retryOf: undefined },
    ]) {
        const result = summarizeChatCompletion({ message: answer, actions: [preflight, other], aborted: false });
        assert.deepEqual(result.unfinished, ['TOOL_FAILED', 'APPROVAL_PENDING']);
    }
    const uncertain = summarizeChatCompletion({ message: answer, actions: [{ ...preflight, writeOutcome: 'unknown' }, submitted], aborted: false });
    assert.deepEqual(uncertain.unfinished, ['WRITE_UNCONFIRMED', 'APPROVAL_PENDING']);
});

test('only explicit approval requests constrain tools and instructional prose is not a submission', async () => {
    const { requestsWriteApproval, claimsWorkApproval, missingApproval } = await import('@/lib/server/approval-request');
    for (const prompt of [
        "请向当前 SQLite 数据源 main 库的 REVINFO 表插入一条测试记录，id 为 222，note 为 'approval-demo'。请使用写入工具提交审批，等我审批再执行。请用中文简短回复。",
        '请向 A 表插入数据，不要直接执行，请提交审批。',
        'Do not execute now, submit it for approval.',
        'Envía los cambios para aprobación.',
        '変更の承認を申請してください。',
    ])
        assert.equal(requestsWriteApproval(prompt), true, prompt);
    for (const prompt of ['如何提交审批？', '不要提交审批', '列出等待审批的发票', 'How do I submit it for approval?', '> 请提交审批', '`请提交审批`', 'Explain this SQL']) {
        assert.equal(requestsWriteApproval(prompt), false, prompt);
    }
    assert.equal(claimsWorkApproval('请在 Work 卡片中查看并审批后执行。'), true);
    assert.equal(claimsWorkApproval('I submitted the change for approval.'), true);
    for (const explanation of ['I have not submitted this for approval.', '您可以在 Work 卡片中查看并审批', '`已提交审批`', '数据库需要审批。']) {
        assert.equal(claimsWorkApproval(explanation), false, explanation);
    }
    const summary = { status: 'completed' as const, completed: ['exploreSchema'], unfinished: [], canContinue: false };
    for (const reason of ['APPROVAL_NOT_SUBMITTED', 'WRITE_UNCONFIRMED'] as const) {
        assert.deepEqual(missingApproval(summary, reason), { ...summary, status: 'partial', unfinished: [reason] });
        const failed = { status: 'partial' as const, completed: [], unfinished: ['TOOL_FAILED', 'APPROVAL_PENDING'], canContinue: true };
        assert.deepEqual(missingApproval(failed, reason), { ...failed, canContinue: false, unfinished: ['TOOL_FAILED', reason] });
    }
});

test('approval evidence is specific to the current turn and corrects old false claims without changing stored history', async () => {
    const { verifyHistoricalApprovals, verifyTurnApproval } = await import('@/lib/server/approval-request');
    const owner = { organizationId: 'org', userId: 'user', sessionId: 'session' };
    const prompt = '请把写入请求提交审批。';
    const claim = '请在 Work 卡片中查看并审批后执行。';
    const receipt = { sessionId: owner.sessionId, requestId: 'with-card', status: 'pending' as const, partialWrite: false };
    const reader = {
        receipts: async (scope: typeof owner, targets: { sessionId: string; requestId: string }[]) => {
            assert.deepEqual(scope, owner);
            assert.ok(targets.every(target => target.sessionId === owner.sessionId));
            return targets.some(target => target.requestId === receipt.requestId) ? [receipt] : [];
        },
    };
    assert.equal((await verifyTurnApproval(reader, owner, 'without-card', prompt, 'en')).error, 'APPROVAL_NOT_SUBMITTED');
    assert.match((await verifyTurnApproval(reader, owner, receipt.requestId, prompt, 'en')).answer!, /已提交/);
    const outage = await verifyTurnApproval(
        {
            receipts: async () => {
                throw new Error('offline');
            },
        },
        owner,
        'without-card',
        prompt,
        'en',
    );
    assert.equal(outage.error, 'WRITE_UNCONFIRMED');
    assert.doesNotMatch(outage.answer!, /未查到/);
    const messages = ['without-card', 'with-card'].flatMap(requestId => {
        const base = { ...owner, connectionId: null, createdAt: new Date(), sequence: '1' };
        const userMessageId = 'user-' + requestId;
        const completion = { status: 'completed', completed: [], unfinished: [], canContinue: false };
        return [
            { ...base, id: userMessageId, role: 'user' as const, parts: [{ type: 'text' as const, text: prompt }], metadata: null },
            { ...base, id: 'reply-' + requestId, role: 'assistant' as const, parts: [{ type: 'text' as const, text: claim }], metadata: { requestId, userMessageId, completion } },
        ];
    });
    const projected = await verifyHistoricalApprovals(reader, owner, messages, 'zh');
    assert.deepEqual(projected[1].metadata?.completion, { status: 'partial', completed: [], unfinished: ['APPROVAL_NOT_SUBMITTED'], canContinue: false });
    assert.equal(JSON.stringify(projected[1]).includes(claim), false);
    assert.equal(projected[3], messages[3]);
    assert.equal(messages[1].parts[0].text, claim);
});

test('only an exact legacy approval notice or a marked assistant notice is replaceable', async () => {
    const { isApprovalNotice, originalWriteText } = await import('@/lib/chat-context/approval-display');
    const text = '审批申请已提交，提交时尚未执行写入。请在 Work 卡片中核对操作。';
    const notice: UIMessage = { ...answer, parts: [{ type: 'text', text }] };
    assert.equal(isApprovalNotice(notice), true);
    assert.equal(isApprovalNotice({ ...notice, role: 'user' }), false);
    assert.equal(isApprovalNotice({ ...notice, parts: [{ type: 'text', text: text + '\n还有其他分析。' }] }), false);
    assert.equal(isApprovalNotice({ ...answer, metadata: { approvalNotice: true } }), true);
    assert.equal(isApprovalNotice({ ...answer, metadata: { approvalNotice: true }, parts: [...answer.parts, ...notice.parts] }), false);
    assert.equal(originalWriteText(answer), '');
    assert.equal(
        originalWriteText({ ...user, parts: [...user.parts, { type: 'file', url: 'private', mediaType: 'text/plain' }, { type: 'text', text: 'only the request' }] }),
        'Retry\nonly the request',
    );
});

test('a visible receipt may explain its own outcome but cannot swallow another failure or incomplete report', async () => {
    const { explainsCompletion } = await import('@/lib/chat-context/approval-display');
    const { applyApprovalReceipts } = await import('@dory/shared/utils/approval-completion');
    const rejected = [{ id: 'a', status: 'rejected' as const }];
    const denied = { status: 'aborted' as const, completed: [], unfinished: ['APPROVAL_REJECTED'], canContinue: false };
    assert.equal(explainsCompletion(denied, rejected, 1), true);
    assert.equal(explainsCompletion(denied, rejected, 2), false);
    assert.equal(explainsCompletion({ ...denied, canContinue: true }, rejected, 1), false);
    assert.equal(explainsCompletion({ ...denied, report: { documentId: 'draft', saved: false } }, rejected, 1), false);
    assert.equal(explainsCompletion({ ...denied, unfinished: [...denied.unfinished, 'TOOL_FAILED'] }, rejected, 1), false);
    const receipts = [{ id: 'a', status: 'failed' as const }];
    for (const independent of [true, false]) {
        const projected = applyApprovalReceipts(
            {
                requestId: 'one',
                approvalFailure: undefined as boolean | undefined,
                completion: { ...denied, status: 'partial' as const, unfinished: independent ? ['APPROVAL_PENDING', 'TOOL_FAILED'] : ['APPROVAL_PENDING'] },
            },
            receipts,
        );
        assert.equal(explainsCompletion(projected.completion, receipts, 1, projected.approvalFailure), !independent);
    }
});
test('batch steps preserve confirmed results and distinguish queued, unexecuted and uncertain writes', async () => {
    const { stepStatus, displayWriteTable } = await import('@/lib/chat-context/approval-display');
    const step = { kind: 'insert', table: 'main.t', sql: 'INSERT INTO t VALUES (?)', params: [] };
    assert.equal(stepStatus(step, 'running'), 'queued');
    assert.equal(stepStatus(step, 'failed'), 'skipped');
    assert.equal(stepStatus({ ...step, status: 'running' }, 'unknown'), 'unknown');
    assert.equal(stepStatus({ ...step, status: 'success' }, 'unknown'), 'success');
    assert.equal(stepStatus({ ...step, status: 'failed' }, 'failed'), 'failed');
    assert.equal(displayWriteTable('"main"."approval_check"'), 'main.approval_check');
    assert.equal(displayWriteTable('`db`.`订单`'), 'db.订单');
    assert.equal(displayWriteTable('"my.db"."tab""le"'), '"my.db"."tab""le"');
});

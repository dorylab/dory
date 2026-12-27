import assert from 'node:assert/strict';
import test from 'node:test';
import type { UIMessage } from 'ai';
import type { WorkWriteState } from '@dory/shared/types/work-write';

import { isHighlighted, validRule } from '@/lib/chat-context/result-format';
import { originalQuestion, regenerationDraft, workBranchDraft } from '@/lib/chat-context/work-branch';
import { canRedirectTurn, mergeQueue, restoreQueue, sameQueue, pendingActions, readOnlyPrompt, readQueuedDrafts, saveQueuedDrafts } from '@/lib/chat-context/work-queue';

const state: WorkWriteState = { mode: 'read', writable: false, allowFull: false, batches: [] };
test('missing permission checks, unresolved writes and pending decisions prevent a redirect', () => {
    assert.equal(pendingActions(), true);
    assert.equal(pendingActions(state), false);
    for (const status of ['pending', 'running', 'unknown'] as const) {
        assert.equal(pendingActions({ ...state, batches: [{ requestId: 'r', id: 'q', connection: 'coffee', database: 'main', steps: [], status }] }), true);
        assert.equal(pendingActions({ ...state, actions: [{ requestId: 'r', id: 'a', actionId: 'create', status }] }), true);
    }
});

test('only running read turns between tools are interruptible', () => {
    const text: UIMessage = { id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'Finding results' }] };
    assert.equal(canRedirectTurn(text, true, false), true);
    assert.equal(canRedirectTurn(text, false, false), false);
    assert.equal(canRedirectTurn(text, true, true), false);
    assert.equal(canRedirectTurn({ ...text, role: 'user' }, true, false), false);
    const read = { type: 'dynamic-tool', toolCallId: 'sql', toolName: 'dory_run_readonly_sql', input: {} } as const;
    assert.equal(canRedirectTurn({ ...text, parts: [...text.parts, { ...read, state: 'input-available' }] }, true, false), false);
    assert.equal(canRedirectTurn({ ...text, parts: [...text.parts, { ...read, state: 'output-available', output: {} }] }, true, false), true);
    for (const toolName of ['workWrite', 'pluginWrite', 'workWrite_newPlugin', 'dory_write', 'patchWorkReport', 'unknown']) {
        assert.equal(canRedirectTurn({ ...text, parts: [...text.parts, { ...read, toolName, state: 'output-available', output: {} }] }, true, false), false);
    }
});

test('pending drafts survive only under their own key and never restore attachments or grants', () => {
    const data = new Map<string, string>();
    const storage = {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => data.set(key, value),
        removeItem: (key: string) => data.delete(key),
    };
    const items = [
        { id: crypto.randomUUID(), text: 'First' },
        { id: crypto.randomUUID(), text: 'Second' },
    ];
    assert.equal(saveQueuedDrafts(storage, 'a', items), true);
    assert.deepEqual(readQueuedDrafts(storage, 'a'), items);
    assert.deepEqual(readQueuedDrafts(storage, 'b'), []);
    data.set('a', JSON.stringify([{ ...items[1], writeChoice: { mode: 'full' }, files: ['x'] }]));
    assert.deepEqual(readQueuedDrafts(storage, 'a'), [items[1]]);
    data.set('a', 'invalid');
    assert.deepEqual(readQueuedDrafts(storage, 'a'), []);
    assert.equal(saveQueuedDrafts(storage, 'a', []), true);
    assert.equal(data.has('a'), false);
    assert.equal(
        saveQueuedDrafts(
            {
                ...storage,
                setItem: () => {
                    throw Error('unavailable');
                },
            },
            'a',
            items,
        ),
        false,
    );
});

test('source writes, report turns and SQL handoffs cannot be steered as simple reads', () => {
    const turn: UIMessage = { id: 'question', role: 'user', parts: [{ type: 'text', text: 'How did sales trend?' }] };
    assert.equal(readOnlyPrompt(turn), true);
    assert.equal(readOnlyPrompt({ ...turn, parts: [{ type: 'text', text: '创建运营仪表盘' }] }), false);
    assert.equal(readOnlyPrompt({ ...turn, parts: [{ type: 'text', text: 'Update the report' }] }), false);
    for (const metadata of [{ outputIntent: 'report' }, { sourceMessageId: 'answer' }, { sqlHandoffId: 'handoff' }, { references: [{ kind: 'report', visualMode: 'edit' }] }]) {
        assert.equal(readOnlyPrompt({ ...turn, metadata }), false);
    }
});

test('branching copies editable references and the original prompt, omitting side effects and ephemeral files', () => {
    const draft = workBranchDraft(
        {
            id: 'message',
            role: 'user',
            parts: [
                { type: 'text', text: 'Explain the decline' },
                { type: 'file', mediaType: 'image/png', url: 'file://ignored' },
            ],
            metadata: {
                references: [
                    { kind: 'report', id: 'doc', title: 'Overview', revision: 7, visualId: 'chart', visualMode: 'edit' },
                    { kind: 'artifact', id: 'query', title: 'Expired' },
                ],
                writeChoice: { mode: 'full' },
                retryKey: 'old',
                outputIntent: 'report',
            },
        },
        'work',
    );
    assert.equal(draft.references?.length, 1);
    assert.match(draft.text, /^Explain the decline.*Overview/);
    assert.deepEqual(draft.branchFrom, { sessionId: 'work', messageId: 'message' });
    assert.equal(draft.mentionSpans?.[0]?.referenceKey, 'report:doc:v7');
    assert.deepEqual(draft.files, []);
    for (const key of ['writeChoice', 'retryKey', 'outputIntent']) assert.equal(key in draft, false);
});

test('threshold rules follow the field and type, never a column index or renamed field', () => {
    const rule = { field: 'revenue', type: 'Int', operator: '>=', threshold: 15 } as const;
    const column = { name: 'revenue', type: 'Int' };
    assert.deepEqual(validRule(rule, [{ name: 'base', type: 'Int' }, column]), rule);
    assert.equal(validRule(rule, [column, column]), null);
    assert.equal(validRule(rule, [{ ...column, type: 'String' }]), null);
    assert.equal(validRule(rule, [{ ...column, name: 'base' }]), null);
    assert.equal(isHighlighted('15', rule), true);
    for (const value of [null, '', 'none', false, {}, 14, Infinity]) assert.equal(isHighlighted(value, rule), false);
});

test('queue reconciliation keeps independent edits, drops remote cancellations and lets a concurrent remote edit win', () => {
    const initial = [
        { id: '1', text: 'A' },
        { id: '2', text: 'B' },
        { id: '3', text: 'C' },
    ];
    const local = [
        { id: '1', text: 'Edited A' },
        { id: '2', text: 'Edited B' },
        { id: '3', text: 'Edited C' },
        { id: '4', text: 'Local D' },
    ];
    const remote = [initial[0], { id: '2', text: 'Remote B' }, { id: '5', text: 'Remote E' }];
    const result = mergeQueue(initial, local, remote);
    assert.deepEqual(result, [local[0], remote[1], remote[2], local[3]]);
    assert.equal(sameQueue(initial, result), false);
    assert.equal(sameQueue(remote, mergeQueue([], [], remote)), true);
    assert.deepEqual(mergeQueue(initial, [], initial), []);
});

test('regeneration follows the original user ID, preserving the read-only references while dropping prior write grants', () => {
    const first: UIMessage = {
        id: '1',
        role: 'user',
        parts: [{ type: 'text', text: 'Count orders' }],
        metadata: { writeChoice: { mode: 'full' }, references: [{ kind: 'report', id: 'r', revision: 2, title: 'Sales' }] },
    };
    const last: UIMessage = { id: '2', role: 'user', parts: [{ type: 'text', text: 'Continue' }] };
    const answer: UIMessage = { id: 'answer', role: 'assistant', parts: [], metadata: { userMessageId: '2', resumeUserMessageId: '1' } };
    const history = [first, last, answer];
    assert.equal(originalQuestion(history, 'answer'), first);
    assert.deepEqual(regenerationDraft(history, 'answer')?.writeChoice, { mode: 'read' });
    const reference = regenerationDraft(history, 'answer')?.references?.[0];
    assert.ok(reference?.kind === 'report');
    assert.equal(reference.id, 'r');
    assert.equal(regenerationDraft(history.slice(1), 'answer'), null);
    assert.equal(regenerationDraft([{ ...first, parts: [{ type: 'text', text: 'Create a dashboard' }] }, answer], 'answer'), null);
    assert.equal(regenerationDraft([{ ...first, parts: [{ type: 'file', url: 'file:///secret', mediaType: 'text/plain' }] }, answer], 'answer'), null);
    assert.equal(regenerationDraft([first, { ...answer, metadata: { reportDocumentId: 'r' } }], 'answer'), null);
});

test('an old tab cannot resurrect cancelled or delivered messages but unsynced browser drafts still recover', () => {
    const local = [
        { id: 'delivered', text: 'Question A' },
        { id: 'cancelled', text: 'Question B' },
        { id: 'unsynced', text: 'Question C' },
    ];
    const remote = [{ id: 'new', text: 'Question D' }];
    assert.deepEqual(restoreQueue(local, remote, ['delivered', 'cancelled']), [remote[0], local[2]]);
    assert.deepEqual(restoreQueue(local, [], null), local);
    assert.deepEqual(restoreQueue(local, remote, 'invalid'), [...remote, ...local]);
});

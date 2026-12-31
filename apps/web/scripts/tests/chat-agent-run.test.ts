import assert from 'node:assert/strict';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { user, organizations, organizationMembers } from '@dory/database/postgres/schemas';
import { drizzle } from 'drizzle-orm/pglite';

import { PostgresChatRepository } from '@dory/database/postgres/impl/chat';
import { applyApprovalReceipts, reconcileApprovalCompletion } from '@dory/shared/utils/approval-completion';
import type { ChatCompletion } from '@dory/shared/types/chat-completion';
import { PostgresWorksRepository } from '@dory/database/postgres/impl/works';
import type { PostgresDBClient } from '@dory/shared';
import { summarizeChatCompletion } from '@/lib/ai/chat-response-state';
import { workActivity, workStatus } from '@/lib/work-documents/work-summary';
import { createChatAgentRunLifecycle } from '@/lib/server/chat-agent-run';

async function setupWorks() {
    const client = new PGlite();
    const db = drizzle(client);
    await migrate(db, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    await db.insert(user).values({ id: 'user', name: 'Work owner', email: 'work@example.test' });
    await db.insert(organizations).values({ id: 'org', name: 'Works', ownerUserId: 'user' });
    await db.insert(organizationMembers).values({ organizationId: 'org', userId: 'user', role: 'owner', status: 'active' });
    const works = new PostgresWorksRepository();
    await works.init(db as unknown as PostgresDBClient);
    return { client, works, db: db as unknown as PostgresDBClient };
}

test('Chat Run lifecycle persists terminal states and isolates overlapping turns', async t => {
    const { client, works } = await setupWorks();
    const scope = { organizationId: 'org', userId: 'user' };
    const lifecycle = (requestId: string, signal = new AbortController().signal) =>
        createChatAgentRunLifecycle({ works, ...scope, requestId, chatId: 'chat', connectionId: 'connection', signal });
    const first = lifecycle('turn-1');

    try {
        const [work, duplicate] = await Promise.all([first.resolve(), first.resolve()]);
        assert.equal(work.workId, duplicate.workId);
        const owned = { ...scope, workId: work.workId };

        await t.test('MCP initialization explicitly reuses the Chat Run across credentials', async () => {
            const reused = await works.create({
                ...scope,
                workId: work.workId,
                externalSessionId: 'external-agent',
                tokenId: 'mcp-token',
                connectionId: 'connection',
                metadata: { shouldNotReplaceChat: true },
            });
            assert.equal(reused.workId, work.workId);
            assert.equal(reused.externalSessionId, 'chat:chat');
            assert.equal(reused.tokenId, null);
            assert.equal(reused.metadata?.source, 'internal_chat');
            assert.equal((reused.metadata?.chatTurn as { requestId: string }).requestId, 'turn-1');
            await assert.rejects(() => works.create({ ...scope, workId: work.workId, connectionId: 'other-connection' }), { code: 'WORK_CONNECTION_MISMATCH' });
            for (const invalid of [
                { ...scope, workId: 'missing' },
                { ...owned, userId: 'other' },
                { ...owned, organizationId: 'other' },
            ]) {
                await assert.rejects(() => works.create({ ...invalid, externalSessionId: 'chat:chat' }), { code: 'WORK_NOT_FOUND' });
            }
            const result = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM works');
            assert.equal(result.rows[0].count, 1);
        });

        await t.test('successful completion preserves summary and context metadata', async () => {
            await client.query(`UPDATE works SET metadata = metadata || '{"agentRunSummary":{"findings":["existing finding"]}}'::jsonb`);
            await first.finish({ outcome: { status: 'completed' }, finishReason: 'stop' });
            const saved = await works.getById(owned);
            assert.equal(saved?.status, 'completed');
            assert.equal(saved?.metadata?.source, 'internal_chat');
            assert.deepEqual(saved?.metadata?.agentRunSummary, { findings: ['existing finding'] });
            assert.equal((saved?.metadata?.chatTurn as { outcome: string }).outcome, 'completed');
        });

        await t.test('a later turn reopens the same Run and cancellation closes it as an error', async () => {
            const controller = new AbortController();
            const next = lifecycle('turn-2', controller.signal);
            assert.equal((await next.resolve()).workId, work.workId);
            assert.equal((await works.getById(owned))?.status, 'active');
            controller.abort();
            await next.finish({ outcome: { status: 'completed' } });
            const saved = await works.getById(owned);
            assert.equal(saved?.status, 'error');
            assert.equal((saved?.metadata?.chatTurn as { outcome: string }).outcome, 'aborted');
        });

        await t.test('a stream error cannot be overwritten by a later completion callback', async () => {
            const next = lifecycle('turn-3');
            await next.resolve();
            await Promise.all([next.fail(), next.finish({ outcome: { status: 'completed' } })]);
            assert.equal((await works.getById(owned))?.status, 'error');
        });

        await t.test('a terminal failure wins over SDK stop, persists after reload and clears on retry', async () => {
            const requestId = 'gateway-rejected';
            const next = lifecycle(requestId);
            await next.resolve();
            const completion = summarizeChatCompletion({
                message: { id: 'empty', role: 'assistant', parts: [] },
                actions: [],
                aborted: false,
                failed: true,
            });
            await works.setChatCompletion({ ...owned, requestId, completion });
            await next.finish({ outcome: { status: 'completed' }, finishReason: 'stop' }, completion);
            const saved = await works.getById(owned);
            assert.equal(saved?.status, 'error');
            assert.equal((saved?.metadata?.chatTurn as { outcome: string }).outcome, 'failed');
            assert.equal(workStatus(saved?.status, saved?.metadata ?? null), 'failed');
            const retry = lifecycle('gateway-retry');
            await retry.resolve();
            await retry.finish({ finishReason: 'stop' });
            const recovered = await works.getById(owned);
            assert.equal(workStatus(recovered?.status, recovered?.metadata ?? null), 'completed');
        });

        await t.test('only a successful approval handoff can leave a partial run eligible for explicit approval', async () => {
            for (const failed of [false, true]) {
                const requestId = 'pending-' + failed;
                const next = lifecycle(requestId);
                await next.resolve();
                const completion = summarizeChatCompletion({
                    message: { id: 'proposal', role: 'assistant', parts: [] },
                    actions: [
                        {
                            id: 'bad-input',
                            toolName: 'pluginWrite',
                            state: 'failed',
                            writeOutcome: 'preflight',
                            failure: { code: 'INVALID_FIELDS', message: 'Invalid count', retryable: true, recovery: 'Correct the count', affectedTool: 'pluginWrite' },
                        },
                        { id: 'pending', toolName: 'pluginWrite', state: 'completed', result: JSON.stringify({ status: 'pending' }) },
                    ],
                    failed,
                    aborted: false,
                });
                assert.equal(completion.status, 'partial');
                assert.equal(completion.canContinue, false);
                await works.setChatCompletion({ ...owned, requestId, completion });
                await next.finish({ finishReason: 'stop' }, completion);
                const saved = await works.getById(owned);
                assert.equal(saved?.status, failed ? 'error' : 'completed');
                assert.equal(workStatus(saved?.status, saved?.metadata ?? null), 'partial');
            }
        });

        await t.test('Chat completion preserves a terminal MCP status and its summary', async () => {
            for (const status of ['completed', 'error']) {
                const next = lifecycle(`mcp-finished-${status}`);
                await next.resolve();
                await client.query(`UPDATE works SET status = $1, metadata = metadata || '{"agentRunSummary":{"findings":["MCP finding"]}}'::jsonb WHERE work_id = $2`, [
                    status,
                    work.workId,
                ]);
                await next.finish({ outcome: { status: 'completed' } });
                const saved = await works.getById(owned);
                assert.equal(saved?.status, status);
                assert.deepEqual(saved?.metadata?.agentRunSummary, { findings: ['MCP finding'] });
            }
        });

        await t.test('an old turn cannot finish a newer turn in the same conversation', async () => {
            const old = lifecycle('turn-4');
            const current = lifecycle('turn-5');
            await old.resolve();
            await current.resolve();
            await old.finish({ outcome: { status: 'completed' } });
            assert.equal((await works.getById(owned))?.status, 'active');
            await current.finish({ outcome: { status: 'completed' } });
            assert.equal((await works.getById(owned))?.status, 'completed');
        });

        await t.test('interrupted streams without a final outcome are not marked successful', async () => {
            const next = lifecycle('turn-6');
            await next.resolve();
            await next.finish({ outcome: { status: 'unknown' } });
            assert.equal((await works.getById(owned))?.status, 'error');
        });

        await t.test('finishing is scoped to the owner and never revives archived Runs', async () => {
            const next = lifecycle('turn-7');
            await next.resolve();
            assert.equal(await works.finishChatTurn({ ...owned, userId: 'other', requestId: 'turn-7', outcome: 'completed' }), null);
            assert.equal(await works.finishChatTurn({ ...owned, organizationId: 'other', requestId: 'turn-7', outcome: 'completed' }), null);
            await client.query(`UPDATE works SET status = 'archived', archived_at = now()`);
            await next.finish({ outcome: { status: 'completed' } });
            assert.equal((await works.getById(owned))?.status, 'archived');
            await assert.rejects(() => works.create({ ...owned, externalSessionId: 'new-session' }), { code: 'WORK_NOT_FOUND' });
        });

        await t.test('ending a request with no Run does not create an empty Run', async () => {
            await lifecycle('unused').finish({ outcome: { status: 'completed' } });
            const result = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM works');
            assert.equal(result.rows[0].count, 1);
        });
    } finally {
        await client.close();
    }
});

test('external Run initialization reuses the authenticated session and supports explicit handoff', async () => {
    const { client, works } = await setupWorks();
    const scope = { organizationId: 'org', userId: 'user', tokenId: 'token', externalSessionId: 'session', title: 'Same question' };
    try {
        const first = await works.create(scope);
        const retry = await works.create({ ...scope, connectionId: 'connection' });
        assert.equal(first.workId, retry.workId);
        const handedOff = await works.create({ ...scope, tokenId: 'second-token', externalSessionId: 'second-session', workId: first.workId });
        assert.equal(handedOff.workId, first.workId);
        assert.equal(handedOff.externalSessionId, 'session');
        const other = await works.create({ ...scope, externalSessionId: 'other' });
        assert.notEqual(other.workId, first.workId);
        const otherToken = await works.create({ ...scope, tokenId: 'other-token' });
        assert.notEqual(otherToken.workId, first.workId);
        const independent = await works.create({ ...scope, externalSessionId: null });
        assert.notEqual(independent.workId, (await works.create({ ...scope, externalSessionId: null })).workId);
        assert.equal((await client.query<{ count: number }>('SELECT count(*)::int AS count FROM works')).rows[0].count, 5);
    } finally {
        await client.close();
    }
});

const pending: ChatCompletion = { status: 'partial', completed: [], unfinished: ['APPROVAL_PENDING'], canContinue: false };

test('only complete approval receipts can settle a pending message without erasing independent failures', () => {
    const success = { status: 'success' as const };
    const message = { requestId: 'one', completion: pending, responseStatus: 'partial' };
    assert.equal(applyApprovalReceipts(message, []), message);
    assert.equal(applyApprovalReceipts(message, [success, { status: 'pending' }]), message);
    assert.equal(applyApprovalReceipts(message, [{ status: 'running' }]), message);
    assert.equal(applyApprovalReceipts(message, [success]).responseStatus, 'completed');
    assert.equal(applyApprovalReceipts(message, [{ status: 'rejected' }]).responseStatus, 'aborted');
    for (const [status, reason] of [
        ['unknown', 'WRITE_UNCONFIRMED'],
        ['failed', 'TOOL_FAILED'],
        ['expired', 'APPROVAL_EXPIRED'],
        ['rejected', 'APPROVAL_REJECTED'],
    ] as const) {
        const result = reconcileApprovalCompletion(pending, [{ status }, success]);
        assert.deepEqual(result, { ...pending, unfinished: [reason] });
        assert.equal(result.canContinue, false);
    }
    const other = { ...pending, completed: ['sqlRunner'], unfinished: ['APPROVAL_PENDING', 'CHART_NOT_CREATED'] };
    assert.deepEqual(reconcileApprovalCompletion(other, [success]), { ...other, unfinished: ['CHART_NOT_CREATED'] });
    assert.equal(reconcileApprovalCompletion({ ...pending, status: 'aborted' }, [success]).status, 'aborted');
});

test('Work and message reads follow approval receipts by owner, session and request without changing stored snapshots', async t => {
    const { client, db, works } = await setupWorks();
    t.after(() => client.close());
    const owner = { organizationId: 'org', userId: 'user' };
    const chat = new PostgresChatRepository();
    await chat.init(db);
    const requestId = 'shared-request';
    const sessionIds = ['approved', 'declined', 'expired', 'unconfirmed', 'not-found', 'partly-written'];
    for (const sessionId of sessionIds) {
        await chat.createGlobalSession({ ...owner, id: sessionId });
        const run = createChatAgentRunLifecycle({ works, ...owner, requestId, chatId: sessionId, signal: new AbortController().signal });
        const { workId } = await run.resolve();
        const receiptRequestId = sessionId === 'not-found' ? 'unrelated' : requestId;
        await chat.writes.save({ ...owner, sessionId, mode: 'ask', revision: 'r', policyRevision: 'p', targets: [], requestId: receiptRequestId });
        await works.setChatCompletion({ ...owner, workId, requestId, completion: pending });
        await chat.appendMessage({
            ...owner,
            sessionId,
            message: {
                ...owner,
                sessionId,
                role: 'assistant',
                parts: [{ type: 'text', text: 'Submitted' }],
                metadata: { requestId, agentRunId: workId, completion: pending, responseStatus: 'partial' },
            },
        });
        await run.finish({ finishReason: 'stop' }, pending);
        const proposal = { id: sessionId, sessionId, workId, requestId: receiptRequestId };
        if (sessionId === 'declined') {
            await chat.actions.propose({ ...proposal, ...owner, actionId: 'connection.createLocalSample', status: 'pending', fingerprint: 'action' });
        } else {
            await chat.writes.propose({
                ...proposal,
                revision: 'r',
                messageId: 'input',
                connectionId: 'sqlite',
                connection: 'test',
                database: 'main',
                steps: [],
                target: 'target',
                status: sessionId === 'unconfirmed' ? 'running' : sessionId === 'not-found' ? 'success' : 'pending',
                updatedAt: sessionId === 'expired' || sessionId === 'unconfirmed' ? new Date(0) : new Date(),
            });
        }
    }
    const targets = sessionIds.map(sessionId => ({ sessionId, requestId }));
    assert.deepEqual(await chat.actions.receipts({ ...owner, userId: 'other' }, targets), []);
    assert.deepEqual(await chat.actions.receipts({ ...owner, organizationId: 'other' }, targets), []);
    const initial = await chat.actions.receipts(owner, targets);
    assert.deepEqual(
        initial
            .filter(row => row.status === 'pending')
            .map(row => row.sessionId)
            .sort(),
        ['approved', 'declined', 'partly-written'],
    );
    assert.equal(initial.length, 5);
    const activity = async (id: string) => {
        const [run] = (await chat.listWorkSources(owner, [id])).runs;
        return workActivity(run.status, run.metadata);
    };
    assert.equal((await activity('approved')).needsInput, 'approval');
    assert.equal((await activity('declined')).needsInput, 'approval');
    assert.equal((await activity('expired')).needsInput, undefined);
    assert.equal((await activity('not-found')).needsInput, undefined);
    assert.ok(await chat.writes.claim({ ...owner, sessionId: 'partly-written' }, 'partly-written', 'r', true));
    const step = { kind: 'insert', table: 'items', sql: 'INSERT INTO items VALUES (?)', params: [] };
    await chat.writes.progress(
        'partly-written',
        [
            { ...step, status: 'success', affected: 1 },
            { ...step, status: 'failed' },
        ],
        'failed',
    );
    assert.ok(await chat.writes.claim({ ...owner, sessionId: 'approved' }, 'approved', 'r', true));
    assert.deepEqual(await activity('approved'), { status: 'running' });
    await chat.writes.progress('approved', [], 'success');
    assert.deepEqual(await activity('approved'), { status: 'completed', unreadRequestId: requestId });
    assert.ok(await chat.actions.claim({ ...owner, sessionId: 'declined' }, 'declined', false));
    const sources = await chat.listWorkSources(owner, sessionIds);
    const expected = [
        ['approved', 'completed', 'completed', []],
        ['declined', 'aborted', 'stopped', ['APPROVAL_REJECTED']],
        ['expired', 'failed', 'failed', ['APPROVAL_EXPIRED']],
        ['unconfirmed', 'failed', 'failed', ['WRITE_UNCONFIRMED']],
        ['not-found', 'partial', 'partial', ['APPROVAL_PENDING']],
        ['partly-written', 'partial', 'partial', ['TOOL_FAILED']],
    ] as const;
    for (const [sessionId, status, summary, unfinished] of expected) {
        const run = sources.runs.find(row => row.metadata?.chatId === sessionId);
        assert.equal(workStatus(run?.status, run?.metadata ?? null), summary, sessionId);
        const [message] = await chat.listMessages({ ...owner, sessionId });
        assert.deepEqual(message.metadata?.completion, { ...pending, status, unfinished });
        assert.equal(message.metadata?.responseStatus, status);
    }
    // A hidden sibling in another receipt table must not turn partial success into success.
    const sessionId = 'approved';
    const workId = sources.runs.find(row => row.metadata?.chatId === sessionId)!.id;
    const action = { ...owner, sessionId, requestId, workId, actionId: 'connection.createLocalSample' };
    await chat.actions.propose({ ...action, id: 'failed-sibling', fingerprint: 'old', status: 'failed', updatedAt: new Date(0) });
    for (let index = 0; index < 20; index++) {
        const id = 'event-' + index;
        await chat.actions.propose({ ...action, id, fingerprint: id, status: 'success' });
    }
    const receipts = await chat.actions.receipts(owner, [{ sessionId, requestId }]);
    assert.equal(receipts.filter(row => row.status === 'success').length, 21);
    const cards = await chat.actions.list({ ...owner, sessionId });
    assert.equal(cards.length, 20);
    assert.ok(cards.every(card => card.status === 'success'));
    const [message] = await chat.listMessages({ ...owner, sessionId });
    assert.deepEqual(message.metadata?.completion, { ...pending, unfinished: ['TOOL_FAILED'] });
    const [run] = (await chat.listWorkSources(owner, [sessionId])).runs;
    assert.equal(workStatus(run.status, run.metadata), 'partial');
    assert.equal((await client.query("select 1 from chat_messages where metadata->>'responseStatus' = 'partial'")).rows.length, sessionIds.length);
    assert.equal((await client.query("select 1 from work_write_batches where id='expired' and status='pending'")).rows.length, 1);
});

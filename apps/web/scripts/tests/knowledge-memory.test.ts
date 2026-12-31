import assert from 'node:assert/strict';
import test from 'node:test';
import type { DBService } from '@dory/database';
import { publishMemoryText, appendMemoryText, type MemoryScope } from '@dory/shared/types/knowledge-memory';
import { readMemoryContext, memoryExcerpt } from '../../lib/server/knowledge-memory/context';
import { claimSuggestion, explicitCorrection, ruleKey } from '../../lib/server/knowledge-memory/suggestions';
import { createTurnMemory, safeDefinitionReview } from '../../lib/server/knowledge-memory/turn';
import { definitionQuestion, reviewKnowledgeDefinitions } from '../../lib/server/knowledge-definition-review';
import { authorizeSourceAction } from '../../lib/actions/server/source-access';

const owner = { organizationId: 'org', userId: 'a', connectionId: 'orders' };
const scope = { ...owner, includePersonal: true, includeTeam: true, allowedConnectionIds: ['orders', 'sales'], modelIds: ['finance'] };
function fakeStore() {
    const claimed = new Set<string>();
    const reads: MemoryScope[] = [];
    const db = {
        knowledge: {
            objects: { readContext: async () => ({ documents: [], memories: [] }) },
            listModels: async () => [
                { id: 'finance', dataSources: [{ connectionId: 'orders' }] },
                { id: 'growth', dataSources: [{ connectionId: 'orders' }, { connectionId: 'other' }] },
                { id: 'unrelated', dataSources: [{ connectionId: 'sales' }] },
            ],
            memory: {
                read: async (input: MemoryScope) => {
                    reads.push(input);
                    const knowledgeModelId = input.knowledgeModelId ?? null;
                    if (input.connectionId !== 'orders' || (!knowledgeModelId && input.userId !== 'a')) return null;
                    return {
                        id: knowledgeModelId ?? 'private-doc',
                        connectionId: input.connectionId,
                        knowledgeModelId,
                        revision: 1,
                        contentText: knowledgeModelId ? 'Use created_at' : 'Use paid_at',
                    };
                },
                claim: async ({ key }: { key: string }) => {
                    if (claimed.has(key)) return false;
                    claimed.add(key);
                    return true;
                },
            },
        },
    } as unknown as DBService;
    return { db, reads };
}

test('manual KB selection never expands the actual connection or the grants of a member', async () => {
    const { db, reads } = fakeStore();
    assert.deepEqual(await readMemoryContext(db, { ...scope, allowedConnectionIds: [] }), []);
    assert.equal(reads.length, 0);
    const docs = await readMemoryContext(db, scope);
    assert.deepEqual(
        docs.map(d => d.contentText),
        ['Use paid_at', 'Use created_at'],
    );
    assert.equal(reads.length, 2);
    assert.deepEqual(await readMemoryContext(db, { ...scope, connectionId: 'sales', modelIds: ['finance'] }), []);
    assert.equal((await readMemoryContext(db, { ...scope, userId: 'b' })).length, 1);
    assert.equal((await readMemoryContext(db, { ...scope, includeTeam: false }))[0]?.contentText, 'Use paid_at');
    assert.equal((await readMemoryContext(db, { ...scope, includePersonal: false }))[0]?.contentText, 'Use created_at');
    assert.equal((await readMemoryContext(db, { ...scope, modelIds: ['growth'] })).length, 1);
});

test('a scoped action requires a signed-in source reader, and only a writer can publish to a fully accessible team', async () => {
    const ctx = {
        access: { isMember: true, sourceScope: { read: ['orders'] }, permissions: { knowledge: { read: true, write: false } } },
        actor: { type: 'user', id: 'a' },
        runtime: 'web',
        ...owner,
        services: {
            req: {},
            db: {
                connections: { getById: async () => ({ connection: { id: 'orders' } }) },
                knowledge: { getModel: async () => ({ dataSources: [{ connectionId: 'orders' }] }) },
            },
        },
    };
    const run = (input: unknown, action = 'knowledge.readMemory', actor: unknown = ctx) =>
        authorizeSourceAction(actor as Parameters<typeof authorizeSourceAction>[0], action, input);
    await run(owner);
    const team = { ...owner, knowledgeModelId: 'finance' };
    await run(team);
    await assert.rejects(run(team, 'knowledge.publishMemory'));
    ctx.access.permissions.knowledge.write = true;
    await run(team, 'knowledge.publishMemory');
    await assert.rejects(run({ ...owner, connectionId: 'other' }));
    await assert.rejects(run(team, 'knowledge.readMemory', { ...ctx, actor: { type: 'user', id: 'b' } }));
    await assert.rejects(run(owner, 'knowledge.readMemory', { ...ctx, runtime: 'headless' }));
    await assert.rejects(run(owner, 'knowledge.readMemory', { ...ctx, services: {} }));
    ctx.services.db.knowledge.getModel = async () => ({ dataSources: [{ connectionId: 'orders' }, { connectionId: 'other' }] });
    await assert.rejects(run(team, 'knowledge.publishMemory'));
});

test('conflicting sources stop automatic SQL until an explicit choice, and keep private references out of chat text', async () => {
    const { db, reads } = fakeStore();
    const turn = createTurnMemory(db, scope, 'zh');
    assert.equal(turn.instruction(), '');
    assert.equal(reads.length, 0);
    let calls = 0;
    turn.setReviewer(async () => {
        calls++;
        return '请先选择口径';
    });
    await Promise.all([turn.inspect('orders', false), assert.rejects(turn.inspect('orders', true))]);
    assert.equal(calls, 1);
    assert.equal(turn.blocked, true);
    assert.match(turn.instruction(), /请先选择口径/);
    await assert.rejects(turn.inspect('orders', true));
    const sources = await turn.definitions('orders');
    const decision = { kind: 'ask', question: 'Use paid_at or created_at?', options: sources.map(s => ({ id: s.id, quote: s.rules })) };
    const input = { sources, conversation: [], question: 'Revenue?', previous: null, generate: async () => JSON.stringify(decision) };
    const review = safeDefinitionReview(await reviewKnowledgeDefinitions(input), 'zh', 'orders');
    assert.ok(review);
    assert.doesNotMatch(JSON.stringify(review), /private-doc|paid_at|created_at/);
    assert.doesNotMatch(definitionQuestion(review), /memory:|private-doc|paid_at|created_at/);
    const chosen = await reviewKnowledgeDefinitions({ ...input, previous: review, question: '1', generate: async () => assert.fail() });
    assert.equal(chosen?.selectedId, sources[0].id);
    const changed = await reviewKnowledgeDefinitions({ ...input, previous: review, question: '1', sources: sources.map(s => ({ ...s, revision: '2' })) });
    assert.equal(changed?.selectedId, undefined);
    assert.equal(changed?.question, 'Revenue?');
});

test('automatic connections receive request-local guidance only after discovery', async () => {
    const { db } = fakeStore();
    const turn = createTurnMemory(db, { ...scope, includeTeam: false }, 'en');
    await assert.rejects(turn.inspect('orders', true));
    assert.equal(turn.singleConnection, 'orders');
    assert.match(turn.instruction(), /RULES.md.*\n.*paid_at/);
    await turn.inspect('orders', true);
    await turn.inspect('sales', false);
    assert.equal(turn.singleConnection, undefined);
    const excerpt = memoryExcerpt('# Users\n' + 'Other information '.repeat(100) + '\n# orders\nUse paid_at', 'orders', 60);
    assert.match(excerpt, /paid_at/);
    assert.ok(excerpt.length <= 60);
});

test('use the human correction verbatim, suppress one-off requests, speculation, quotes and secrets', async () => {
    for (const text of ['我们公司的收入要扣退款', 'We exclude test orders', 'Revenue must deduct refunds', '売上は必ず返金を除く', 'Los ingresos deben excluir reembolsos']) {
        assert.equal(explicitCorrection(text), text);
    }
    for (const text of [
        '这次先不扣退款',
        '有人说收入要扣退款',
        '“我们公司的收入要扣退款”',
        '今天收入要扣退款',
        'Income today?',
        '收入要扣退款吗？',
        'If revenue must deduct refunds',
        'Revenue must deduct refunds, contact me@example.com',
        '日期应该是 12 月',
        'Revenue must deduct refunds API_KEY=abc',
        '本次收入按订单日期统计',
    ]) {
        assert.equal(explicitCorrection(text), null, text);
    }
    const { db } = fakeStore();
    assert.equal(await claimSuggestion(db, owner, 'Use paid_at', 1000), null);
    const pair = await Promise.all([claimSuggestion(db, owner, 'We exclude test orders', 1000), claimSuggestion(db, owner, 'We exclude test orders.', 1000)]);
    assert.equal(pair.filter(Boolean).length, 1);
    assert.equal(ruleKey('`orders.is_test = false`'), ruleKey('orders.is_test=false'));
    assert.equal(appendMemoryText('A\n\nB', 'A'), null);
    assert.equal(publishMemoryText('A B C', 'X', 'B'), 'A X C');
    assert.equal(publishMemoryText('A B B C', 'X', 'B'), null);
    assert.equal(publishMemoryText('A C', 'X', 'B'), null);
    assert.equal(appendMemoryText('A', 'B'), 'A\n\nB');
});

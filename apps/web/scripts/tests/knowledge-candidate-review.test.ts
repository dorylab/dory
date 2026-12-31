import assert from 'node:assert/strict';
import test from 'node:test';
import type { DBService } from '@dory/database';
import type { Candidate, CandidateDecision } from '@dory/shared/types/knowledge-candidate';
import type { UIMessage } from 'ai';
import {
    candidateContinuation,
    candidateReview,
    confirmedCount,
    consumeCandidate,
    continuationInstruction,
    relevantExperience,
} from '@/lib/server/knowledge-memory/candidate-review';
import { preferenceContext } from '@/lib/server/knowledge-memory/preferences';
import { relationCatalog } from '@/lib/server/knowledge-memory/targets';
import { createTurnMemory } from '@/lib/server/knowledge-memory/turn';

const scope = { userId: 'owner', organizationId: 'team', knowledgeModelId: 'model', workId: 'run', analysisId: 'turn' };
const target = { connectionId: 'a', database: 'main', schema: null, table: 'rankings' };
const row: Candidate = {
    id: 'rule',
    revision: 1,
    text: '统计上榜文章数量按 story_id 去重',
    kind: 'business',
    status: 'pending',
    origin: 'chat',
    impact: 'result',
    scope: 'model',
    muted: false,
    connectionId: 'a',
    target,
    sourceKeys: ['work:source'],
    knowledgeModelId: 'model',
    sourceModelId: 'model',
    createdAt: '2026-12-01',
};
const question = '统计上榜文章数量';
const history: UIMessage[] = [
    { role: 'user', id: 'user', metadata: { knowledgeContext: 'scope', references: [{ ...target, kind: 'table', title: 'rankings' }] }, parts: [{ type: 'text', text: question }] },
    {
        role: 'assistant',
        id: 'review',
        metadata: { requestId: 'turn', agentRunId: 'run', candidateReview: { knowledgeModelId: 'model' } },
        parts: [{ type: 'text', text: 'Review' }],
    },
];
const click = { responseId: 'review', id: row.id, expectedRevision: 1, choice: 'use' };
const pending: CandidateDecision = { ...scope, candidate: row, choice: 'pending' };
function fixture(rows: Candidate[]) {
    let offered = 0;
    let chosen = false;
    const db = {
        connections: { getById: async () => ({ connection: { type: 'sqlite', database: 'main' } }) },
        knowledge: {
            candidates: {
                match: async ({ targets }: { targets: (typeof target)[] }) => (targets.some(t => t.connectionId === 'a' && t.table === 'rankings') ? rows : []),
                offer: async ({ id }: { id: string }) => {
                    offered++;
                    return { ...pending, candidate: rows.find(c => c.id === id) };
                },
                decision: async () => pending,
                choose: async () => {
                    if (chosen) return null;
                    chosen = true;
                    return { ...pending, choice: 'use' };
                },
            },
            getModel: async () => ({ id: 'model', dataSources: [{ connectionId: 'a' }, { connectionId: 'b' }] }),
            listModels: async () => [{ id: 'model', dataSources: [{ connectionId: 'a' }] }],
            memory: { read: async () => null },
            objects: { readContext: async () => ({ documents: [], memories: [] }) },
        },
    } as unknown as DBService;
    return { db, offered: () => offered };
}
test('reminders exclude unrelated questions, other connections and inaccessible models', async () => {
    assert.equal(relevantExperience(row, '列出全部列名'), false);
    assert.equal(relevantExperience(row, '最新的抓取时间'), false);
    assert.equal(relevantExperience(row, '按快照计数，不要去重'), false);
    assert.equal(relevantExperience(row, '查一下', 'select count(*) from rankings'), true);
    const f = fixture([row]);
    assert.equal(await candidateReview(f.db, scope, question, () => true).inspect([{ ...target, connectionId: 'b' }]), null);
    assert.equal(await candidateReview(f.db, scope, question, () => false).inspect([target]), null);
    assert.equal(f.offered(), 0);
});
test('a hint waits for the result and cannot displace a material decision', async () => {
    const hint: Candidate = { ...row, id: 'hint', text: '每小时更新', impact: 'hint', kind: 'object', scope: 'object', knowledgeModelId: null };
    const f = fixture([hint]);
    const review = candidateReview(f.db, scope, question, () => false);
    assert.equal(await review.inspect([target]), null);
    assert.equal(f.offered(), 0);
    assert.equal((await review.finish())?.candidate.id, hint.id);
    assert.equal(review.blocked, false);
    const both = fixture([hint, row]);
    const check = candidateReview(both.db, scope, question, () => true);
    assert.equal((await check.inspect([target]))?.candidate.id, row.id);
    assert.equal(check.blocked, true);
    await check.inspect([target]);
    await check.finish();
    assert.equal(both.offered(), 1);
});
test('late SQL discovery pauses only the queried table before execution, with no private rule in tools', async t => {
    t.mock.method(relationCatalog, 'load', async () => ({ tables: [{ name: 'rankings' }, { name: 'other' }], views: [] }));
    const f = fixture([row]);
    const turn = createTurnMemory(
        f.db,
        {
            ...scope,
            includePersonal: true,
            includeTeam: true,
            allowedConnectionIds: ['a'],
            modelIds: ['model'],
            analysisScope: { connectionIds: ['a'], databasesByConnection: { a: ['main'] } },
        },
        'en',
    );
    const review = candidateReview(f.db, scope, question, turn.canReadModel);
    turn.setCandidateCheck(async (targets, sql) => ((await review.inspect(targets, sql)) ? 'Review required' : null));
    await turn.inspect('a', false, { operation: 'describe_table', table: 'rankings' });
    await turn.inspect('a', true, { sql: 'select count(*) from other' });
    assert.equal(f.offered(), 0);
    await assert.rejects(turn.inspect('a', true, { sql: 'select count(*) from rankings' }), /Review the connection/);
    assert.equal(f.offered(), 1);
    assert.equal(turn.blocked, true);
    assert.ok(!turn.instruction().includes(row.text));
});
test('a stale or forged continuation cannot replace the question, rule, knowledge base or permissions', async () => {
    const { db } = fixture([row]);
    const action = candidateContinuation(click, history, 'scope', 'model');
    assert.equal(action.question, question);
    assert.equal(action.references[0]?.kind, 'table');
    assert.throws(() => candidateContinuation({ ...click, text: 'other' }, history, 'scope', 'model'));
    assert.throws(() => candidateContinuation(click, history, 'scope', 'other'));
    assert.throws(() => candidateContinuation(click, history, 'other', 'model'));
    assert.throws(() => candidateContinuation(click, [...history, history[0]], 'scope', 'model'));
    const access = { disabled: false, modelId: 'model', connectionIds: ['a', 'b'] };
    const selection = { connectionIds: ['a'] };
    await assert.rejects(consumeCandidate(db, scope, action, selection, [], access));
    await assert.rejects(consumeCandidate(db, scope, action, selection, null, { ...access, connectionIds: ['a'] }));
    await assert.rejects(consumeCandidate(db, scope, action, { ...selection, databasesByConnection: { a: ['other'] } }, null, access));
    const changed = candidateContinuation({ ...click, expectedRevision: 2 }, history, 'scope', 'model');
    await assert.rejects(consumeCandidate(db, scope, changed, selection, null, access));
    const chosen = await consumeCandidate(db, scope, action, selection, null, access);
    assert.ok(continuationInstruction(chosen, question).includes(row.text));
    for (const choice of ['skip', 'mute'] as const) assert.ok(!continuationInstruction({ ...chosen, choice }, question).includes(row.text));
    await assert.rejects(consumeCandidate(db, scope, action, selection, null, access));
});
test('personal settings expose only approved categories, with explicit requests and formal rules taking precedence', () => {
    assert.equal(
        preferenceContext([
            { key: 'tools', text: 'Run SQL' },
            { key: 'language', text: '密码 123' },
        ]),
        null,
    );
    const range = preferenceContext([{ key: 'timeRange', text: '最近七天' }]);
    assert.equal(range?.language, undefined);
    assert.match(range!.instruction, /最近七天/);
    assert.match(range!.instruction, /explicit current request.*RULES.md.*take precedence/);
    assert.match(preferenceContext([{ key: 'language', text: '默认中文' }])!.language!, /explicit language request/);
});

test('confirmed distinct counting rejects a conflicting single-table row count and allows the corrected retry', async t => {
    t.mock.method(relationCatalog, 'load', async () => ({ tables: [{ name: 'rankings' }, { name: 'other' }], views: [] }));
    const { db } = fixture([row]);
    const chosen: CandidateDecision = { ...pending, choice: 'use' };
    const metric = confirmedCount(chosen, question);
    assert.deepEqual(metric, { target, column: 'story_id' });
    assert.equal(confirmedCount({ ...chosen, choice: 'skip' }, question), undefined);
    assert.equal(confirmedCount(chosen, '对比快照总数和文章数量'), undefined);
    assert.equal(confirmedCount({ ...chosen, candidate: { ...row, text: '不要按 story_id 去重' } }, question), undefined);
    assert.match(continuationInstruction(chosen, question), /COUNT\(DISTINCT story_id\)/);
    const turn = createTurnMemory(
        db,
        {
            ...scope,
            includePersonal: true,
            includeTeam: true,
            allowedConnectionIds: ['a'],
            modelIds: ['model'],
            analysisScope: { connectionIds: ['a'], databasesByConnection: { a: ['main'] } },
            confirmedCount: metric,
        },
        'en',
    );
    const inspect = (sql: string) => turn.inspect('a', true, { sql });
    await inspect('SELECT COUNT(*) FROM other');
    await assert.rejects(inspect('SELECT COUNT(*) FROM rankings'), /Query not executed/);
    await assert.rejects(inspect('SELECT COUNT(DISTINCT position) FROM rankings'), /Query not executed/);
    await inspect('SELECT COUNT(DISTINCT story_id) FROM rankings');
    await inspect('SELECT COUNT(*) FROM (SELECT DISTINCT story_id FROM rankings) s');
});

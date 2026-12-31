import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore } from 'jotai';
import type { DBService } from '@dory/database';
import type { MemorySuggestion } from '@dory/shared/types/knowledge-memory';
import { appliedDraftsAtom, applySqlDraftAtom, proofForExecution } from '@/app/(app)/[organization]/[connectionId]/sql-console/memory-run';
import { relationCatalog } from '@/lib/server/knowledge-memory/targets';
import { detectSqlCorrection, suggestSqlCorrection } from '@/lib/server/knowledge-memory/sql-correction';
import { readSqlDraftProof, withSqlDraftProof } from '@/lib/server/knowledge-memory/sql-draft';
import { memoryActions } from '@/lib/actions/server/domains/knowledge/memory';

const owner = { organizationId: 'org', userId: 'alice', connectionId: 'ch' };
const source = { connectionId: 'ch', database: 'hacker_news', dialect: 'clickhouse' };
const before = 'SELECT count(*) FROM rankings';
const after = 'SELECT count(DISTINCT story_id) FROM rankings';
const target = { connectionId: 'ch', database: 'hacker_news', schema: null, table: 'rankings' };
const tabId = 'sql1';
const execution = () => ({ sessionId: 'exec', setIndex: 0, sql: after, database: source.database, dialect: source.dialect, createdAt: new Date(), tabId });
async function proof() {
    const result = await withSqlDraftProof({ ...owner, sql: '', database: source.database, dialect: 'clickhouse' }, tabId, {
        fixedSql: before,
        explanation: '',
        risk: 'low',
        title: '',
    });
    assert.ok(result.sqlDraftProof);
    return result.sqlDraftProof;
}

test('identify only a high confidence COUNT correction on the same target', async () => {
    assert.deepEqual(await detectSqlCorrection(source, before, after + ' limit 1000'), {
        target,
        kind: 'distinct',
        expression: 'COUNT(DISTINCT story_id)',
        column: 'story_id',
    });
    const ch = await detectSqlCorrection(source, 'SELECT count() FROM `hacker_news`.`rankings`', 'SELECT uniqExact(r.story_id) FROM hacker_news.rankings r');
    assert.deepEqual(ch, { target, kind: 'distinct', column: 'story_id', expression: 'uniqExact(story_id)' });
    const mixedCase = await detectSqlCorrection(source, 'SELECT count(1) FROM News.LiveRanks', 'SELECT countDistinct(storyId) FROM News.LiveRanks');
    assert.deepEqual(mixedCase, { target: { ...target, database: 'News', table: 'LiveRanks' }, kind: 'distinct', column: 'storyId', expression: 'countDistinct(storyId)' });
    assert.equal(await detectSqlCorrection(source, before, after.replace('rankings', 'Rankings')), null);
    const pg = await detectSqlCorrection({ ...source, dialect: 'postgres' }, 'select count(distinct x) from reports.orders', 'select count(distinct y) from reports.orders');
    assert.deepEqual(pg?.target, { ...target, schema: 'reports', table: 'orders' });
    assert.equal(pg?.kind, 'distinct');
    for (const sql of [
        before + ' order by 1 limit 30',
        'SELECT COUNT(*) as total FROM rankings;',
        after.replace('rankings', 'data.rankings'),
        after + ' where user_id = 123',
        after + '; SELECT 2',
        after + ' r JOIN logs l ON r.id=l.id',
        after + ' WHERE EXISTS (SELECT 1 FROM logs)',
        after.replace('story_id', 'api_token'),
        'SELECT x FROM rankings',
        'SELECT COUNT(DISTINCT story_id) OVER () FROM rankings',
        'SELECT COUNT(DISTINCT user_id), max(score) FROM rankings',
        'select x',
        'not a query',
    ])
        assert.equal(await detectSqlCorrection(source, before, sql), null, sql);
});

test('recognize a single stable filter or a change in temporal grouping, omit values and one-off edits', async () => {
    assert.deepEqual(await detectSqlCorrection(source, before, before + ' WHERE is_test=false'), { target, kind: 'filter', condition: 'is_test = false' });
    const base = before + ' WHERE score > 3';
    assert.deepEqual(await detectSqlCorrection(source, base, base + " AND status='paid'"), { target, kind: 'filter', condition: "status = 'paid'" });
    for (const filter of [
        "email='private@example.org'",
        "status='someone@example.org'",
        'id=3',
        'is_test=0 OR is_deleted=0',
        "captured_at='2024-01-01'",
        'is_hidden=1 AND is_test=0',
    ])
        assert.equal(await detectSqlCorrection(source, before, before + ' WHERE ' + filter), null);
    const group = (exp: string) => 'SELECT ' + exp + ', count(*) FROM rankings GROUP BY ' + exp;
    assert.deepEqual(await detectSqlCorrection(source, group('toStartOfDay(recorded_at)'), group('toStartOfMonth(recorded_at)')), {
        target,
        kind: 'grain',
        expression: 'toStartOfMonth(recorded_at)',
    });
    const pg = { ...source, dialect: 'postgres' };
    const grain = await detectSqlCorrection(pg, group("date_trunc('hour',created_at)"), group("date_trunc('day',created_at)"));
    assert.equal(grain?.kind, 'grain');
    for (const key of ['1', 'period']) {
        const grainBy = (unit: string) => "SELECT date_trunc('" + unit + "',created_at) as period, count(*) FROM rankings GROUP BY " + key;
        assert.equal((await detectSqlCorrection(pg, grainBy('day'), grainBy('month')))?.kind, 'grain');
    }
    assert.equal(await detectSqlCorrection(pg, group("date_trunc('hour',created_at)"), group("date_trunc('day',updated_at)")), null);
});

test('bind short-lived AI proof to organization, user, source, database, tab and a later execution', async () => {
    const token = await proof();
    const row = execution();
    assert.ok(!token.includes(before));
    assert.deepEqual(await readSqlDraftProof(token, owner, row), { sql: before, schema: null });
    for (const change of [{ tabId: 'other' }, { database: 'prod' }, { createdAt: new Date(0) }]) assert.equal(await readSqlDraftProof(token, owner, { ...row, ...change }), null);
    for (const change of [{ userId: 'eve' }, { organizationId: 'other' }, { connectionId: 'staging' }])
        assert.equal(await readSqlDraftProof(token, { ...owner, ...change }, row), null);
    assert.equal(await readSqlDraftProof('bad:' + token, owner, row), null);
    assert.equal(await readSqlDraftProof(token.slice(1), owner, row), null);
});

test('an edited selection must still be the full applied statement within its original tab', () => {
    const store = createStore();
    const prefix = 'select 2;\n',
        suffix = ';\nselect 3';
    store.set(applySqlDraftAtom, { tabId, sql: before, proof: 'token', editor: prefix + before + suffix, schema: 'public' });
    const draft = store.get(appliedDraftsAtom)[tabId];
    const editor = prefix + after + suffix;
    assert.equal(proofForExecution(draft, editor, after, 'public'), 'token');
    assert.equal(proofForExecution(draft, editor, after, 'other'), undefined);
    assert.equal(proofForExecution(draft, editor, 'select 3', 'public'), undefined);
    assert.equal(proofForExecution(draft, editor, editor, 'public'), undefined);
    assert.equal(proofForExecution(draft, editor, 'count(DISTINCT story_id)', 'public'), undefined);
    assert.equal(proofForExecution(draft, after, after, 'public'), undefined);
    store.set(applySqlDraftAtom, { tabId, sql: before, editor: before });
    assert.equal(store.get(appliedDraftsAtom)[tabId], undefined);
});

test('console audit and Work never infer a knowledge base from the only eligible model and share cooldown within scope', async t => {
    const catalog = t.mock.method(relationCatalog, 'load', async () => ({ tables: [{ name: 'rankings' }], views: [] }));
    const claims = new Set<string>();
    const row = { ...execution(), auditId: 'verified-event' };
    const sqlDraftProof = await proof();
    row.createdAt = new Date();
    const db = {
        connections: { getById: async () => ({ connection: { type: source.dialect } }) },
        knowledge: {
            memory: {
                history: async () => ({ rows: [row] }),
                claim: async ({ key }: { key: string }) => !claims.has(key) && !!claims.add(key),
            },
            objects: { read: async () => ({ memories: [] }) },
            candidates: {
                capture: async (input: { text: string; sourceKey: string; knowledgeModelId: string | null; target: typeof target; kind: string }) => {
                    assert.equal(input.sourceKey, 'sql:verified-event');
                    assert.equal(input.kind, 'business');
                    assert.equal(input.knowledgeModelId, null);
                    claims.add(JSON.stringify(input.target));
                    return { ...input, id: 'captured', status: 'pending' };
                },
            },
            listModels: async () => [
                { id: 'news', dataSources: [{ connectionId: 'ch' }] },
                { id: 'other', dataSources: [{ connectionId: 'ch' }, { connectionId: 'private' }] },
            ],
        },
    } as unknown as DBService;
    const ctx = {
        ...owner,
        locale: 'en',
        access: { permissions: { sql: { read: true }, knowledge: { read: true } }, sourceScope: { read: ['ch'] } },
        actor: { type: 'user', id: 'alice' },
        services: { db },
    };
    const action = memoryActions.find(a => a.id === 'knowledge.suggestMemory')!;
    async function run(token: string) {
        const input = action.inputSchema.parse({ connectionId: owner.connectionId, sessionId: row.sessionId, setIndex: 0, sqlDraftProof: token, sql: 'SELECT 1' });
        return action.outputSchema.parse(await action.handler(ctx as never, input as never)) as MemorySuggestion | null;
    }
    assert.equal(await run('untrusted'), null);
    assert.equal(claims.size, 0);
    const suggestion = await run(sqlDraftProof);
    assert.deepEqual(suggestion?.target, target);
    assert.equal(suggestion?.candidateId, 'captured');
    assert.equal(suggestion?.sourceKey, 'sql:verified-event');
    assert.equal(suggestion?.knowledgeModelId, undefined);
    assert.equal(suggestion?.origin, 'sql');
    assert.match(suggestion?.text ?? '', /COUNT\(DISTINCT story_id\)/);
    const correction = await detectSqlCorrection(source, before, after);
    assert.ok(correction);
    const scope = { connectionIds: ['ch'], knowledgeMode: 'manual' as const, knowledgeModelIds: ['news'] };
    const selected = await suggestSqlCorrection(db, owner, correction, 'en', scope, ['ch']);
    assert.equal(selected?.knowledgeModelId, 'news');
    assert.equal(await suggestSqlCorrection(db, owner, correction, 'en', scope, ['ch']), null);
    assert.equal(await suggestSqlCorrection(db, owner, correction, 'en', { ...scope, knowledgeMode: 'none' }), null);
    assert.equal(claims.size, 2);
    const personal = await suggestSqlCorrection(db, owner, correction, 'en', undefined, []);
    assert.equal(personal, null);
    assert.equal(claims.size, 2);
    catalog.mock.mockImplementation(async () => ({ tables: [], views: [{ name: 'rankings' }] }));
    const view = await run(sqlDraftProof);
    assert.deepEqual(view?.target, { ...target, objectType: 'view' });
    assert.equal(claims.size, 3);
    catalog.mock.mockImplementation(async () => ({ tables: [{ name: 'rankings' }], views: [{ name: 'rankings' }] }));
    assert.equal(await run(sqlDraftProof), null);
    catalog.mock.mockImplementation(async () => {
        throw new Error('Metadata unavailable');
    });
    assert.equal(await run(sqlDraftProof), null);
    assert.equal(claims.size, 3);
});

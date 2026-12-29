import assert from 'node:assert/strict';
import test from 'node:test';
import type { MemoryHistoryRow } from '@dory/database/postgres/impl/knowledge';
import { collectSamples, repeatedCondition } from '../../lib/server/knowledge-memory/samples';
import { generateLearning, previewLearning, type LearningContext } from '../../lib/server/knowledge-memory/learn';
import { applyMemoryUpdates } from '../../lib/server/knowledge-memory/patch';

function row(index: number, sql = 'SELECT count(*) FROM orders WHERE is_test = false AND customer_id = ' + index): MemoryHistoryRow {
    return { sessionId: 's' + index, setIndex: 0, sql, database: 'main', createdAt: new Date(1_800_000_000_000 - index * 1000) };
}

test('history normalizes dates and ids while retaining aggregates, units and known business states', async () => {
    const rows = Array.from({ length: 100 }, (_, i) =>
        row(
            i,
            `-- SELECT 不可见
       SELECT sum(amount) / 100 FROM orders /* private */ WHERE status='paid' AND paid_at > '2025-01-${i + 1}' AND user_id = ${i} AND contact='private@example.org' LIMIT ${i + 10};`,
        ),
    );
    rows.push(row(100, rows[0].sql.replace('paid', 'refunded')), { ...rows[0], database: 'archive' });
    const { total, samples } = await collectSamples(rows, 'postgres');
    assert.equal(total, 102);
    assert.equal(samples.length, 3);
    assert.equal(samples[0].occurrences, 100);
    assert.match(samples[0].sql, /sum.*\/ 100.*status = 'paid'.*paid_at > \?.*user_id = \?.*limit \?/);
    assert.ok(samples.some(item => item.sql.includes("'refunded'")));
    assert.doesNotMatch(JSON.stringify(samples), /不可见|private|2025|example/);
});

test('history fails closed on metadata, ambiguous dialects, writes, functions, multi-statements and unsafe identifiers', async () => {
    const rows = [
        'SELECT 1',
        'SELECT * FROM orders',
        'DELETE FROM orders',
        'CREATE TABLE sales AS SELECT * FROM orders',
        'SELECT count(*) FROM orders; SELECT 1',
        'SELECT * FROM orders WHERE active = true FOR UPDATE',
        'WITH x AS (DELETE FROM orders RETURNING *) SELECT * FROM x',
        'SELECT count(*) FROM information_schema.tables',
        'SELECT foo() FROM orders WHERE id = 1',
        'SELECT count(*) FROM orders WHERE password = 42',
        'SELECT count(*) FROM orders WHERE nickname = $$secret$$',
        'SELECT count(*) FROM "private data"',
        'SELECT count(*) FROM orders /*! MYSQL */',
    ].map((sql, i) => row(i, sql));
    rows.push({ ...row(0), setIndex: 1 }, { ...row(0), dialect: 'mysql' }, { ...row(0), database: 'private@example.org' });
    assert.deepEqual(await collectSamples(rows, 'postgres'), { total: 0, samples: [] });
    assert.equal((await collectSamples([row(0)], 'mongodb')).total, 0);
    assert.equal((await collectSamples([row(0, 'SELECT count(*) FROM \`orders\` WHERE is_test = 0')], 'mysql')).total, 1);
    assert.equal((await collectSamples([row(0, 'SELECT count(*) FROM orders WHERE note="private"')], 'mysql')).total, 0);
});

test('SQL reminders require the same predicate and three distinct recent sessions in the same database', async () => {
    const current = row(0);
    assert.equal(
        await repeatedCondition(
            [current, row(1), row(1), { ...row(2), database: 'archive' }, row(604801), row(-1), row(4, 'SELECT * FROM other WHERE is_test=false')],
            current,
            'postgres',
        ),
        null,
    );
    assert.equal(await repeatedCondition([row(1), row(2, 'SELECT price FROM orders o WHERE o.is_test = false')], current, 'postgres'), '`orders.is_test = false`');
    for (const where of ['user_id=1', "login='private'", "status='customer@example.org'", 'is_test=false OR x=1', 'NOT (is_test=true)']) {
        const rows = [0, 1, 2].map(i => row(i, 'SELECT * FROM orders WHERE ' + where));
        assert.equal(await repeatedCondition(rows, rows[0], 'postgres'), null);
    }
});

function fixture() {
    const claimed = new Set<string>();
    const rows = [row(0), row(1)];
    const doc = { id: 'doc', connectionId: 'source', knowledgeModelId: null, contentText: '# Metrics\nSales in USD\nprivate@example.org', revision: 2 };
    const ctx: LearningContext = {
        scope: { organizationId: 'org', connectionId: 'source', userId: 'owner' },
        dialect: 'postgres',
        locale: 'en',
        model: { name: 'fake', provider: 'fake', configId: null, transport: 'local', guest: false },
        store: {
            read: async () => doc,
            history: async ({ cursor }) => ({ rows: cursor ? rows.slice(1) : rows.slice(0, 1), nextCursor: cursor ? null : 'next' }),
            claim: async ({ key }) => {
                if (claimed.has(key)) return false;
                claimed.add(key);
                return true;
            },
        },
    };
    return { ctx, claimed, rows, doc };
}
const addition = { oldText: '', newText: '- Exclude test orders.', reason: 'Repeated filter' };
test('manual learning sends exactly the approved data and claims a generation once across concurrent confirmations', async () => {
    const { ctx, claimed, doc } = fixture();
    const preview = await previewLearning(ctx, 30);
    assert.equal(claimed.size, 0);
    assert.equal(preview.total, 2);
    assert.equal(preview.queries[0].occurrences, 2);
    assert.doesNotMatch(JSON.stringify(preview), /private@example/);
    let calls = 0;
    const submit = () =>
        generateLearning(ctx, preview.token, async ({ prompt, maxOutputTokens }) => {
            calls++;
            assert.deepEqual(JSON.parse(prompt), { locale: 'en', dialect: 'postgres', queries: preview.queries, memory: preview.memory });
            assert.equal(maxOutputTokens, preview.outputTokens);
            return { updates: [addition] };
        });
    const results = await Promise.allSettled([submit(), submit()]);
    assert.equal(calls, 1);
    assert.equal(claimed.size, 1);
    assert.deepEqual(results.find(result => result.status === 'fulfilled')?.value, { revision: 2, contentText: doc.contentText, updates: [addition] });
    assert.equal(results.filter(result => result.status === 'rejected').length, 1);
    await assert.rejects(submit(), /MEMORY_PREVIEW_EXPIRED/);
});

test('learning rejects changed identity, connection, model, budget, locale, sample, revision or expired token before generation', async t => {
    const { ctx, rows, doc, claimed } = fixture();
    const { token } = await previewLearning(ctx, 7);
    const model = async () => assert.fail('unexpected model invocation');
    for (const overrides of [
        { scope: { ...ctx.scope, userId: 'peer' } },
        { scope: { ...ctx.scope, connectionId: 'other' } },
        { scope: { ...ctx.scope, organizationId: 'other' } },
        { model: { ...ctx.model, name: 'other' } },
        { model: { ...ctx.model, maxOutputTokens: 20 } },
        { locale: 'zh' },
    ]) {
        await assert.rejects(generateLearning({ ...ctx, ...overrides }, token, model), /MEMORY_PREVIEW_EXPIRED/);
    }
    await assert.rejects(generateLearning(ctx, token + ':changed', model), /MEMORY_PREVIEW_EXPIRED/);
    rows.push(row(3));
    await assert.rejects(generateLearning(ctx, token, model), /MEMORY_PREVIEW_EXPIRED/);
    rows.pop();
    doc.revision++;
    await assert.rejects(generateLearning(ctx, token, model), /MEMORY_PREVIEW_EXPIRED/);
    doc.revision--;
    const afterExpiry = Date.now() + 601000;
    t.mock.method(Date, 'now', () => afterExpiry);
    await assert.rejects(generateLearning(ctx, token, model), /MEMORY_PREVIEW_EXPIRED/);
    assert.equal(claimed.size, 0);
});

test('failures never release a claim or cause a repair attempt, and unsafe proposals cannot replace private content', async () => {
    const { ctx } = fixture();
    for (const response of [
        new Error('timeout'),
        new Error('429'),
        'bad json',
        { updates: [{ ...addition, oldText: 'private@example.org' }] },
        { updates: [{ ...addition, newText: 'user@example.com' }] },
        { updates: [{ ...addition, newText: '' }] },
        { updates: [{ ...addition, target: 'RULES.md' }] },
    ]) {
        const { token } = await previewLearning(ctx, 90);
        let calls = 0;
        const submit = () =>
            generateLearning(ctx, token, async () => {
                calls++;
                if (response instanceof Error) throw response;
                return response;
            });
        await assert.rejects(submit());
        await assert.rejects(submit(), /MEMORY_PREVIEW_EXPIRED/);
        assert.equal(calls, 1);
    }
});

test('empty history cannot be submitted and all-history sampling obeys the prompt budget', async () => {
    const { ctx, rows } = fixture();
    rows.length = 0;
    assert.equal((await previewLearning(ctx, 0)).token, '');
    for (let i = 0; i < 80; i++) rows.push(row(i, 'SELECT count(*) FROM orders_' + i + ' WHERE is_test=false'));
    const preview = await previewLearning(ctx, 0);
    assert.equal(preview.total, 80);
    assert.equal(preview.queries.length, 20);
    const result = await generateLearning(ctx, preview.token, async ({ prompt, instructions }) => {
        assert.ok(Buffer.byteLength(prompt + instructions) <= 7500);
        return { updates: [] };
    });
    assert.deepEqual(result.updates, []);
});

test('patches target only unique unchanged base passages without cascading or replacing the whole document', () => {
    const base = 'abc ab cd';
    const change = (oldText: string, newText = 'new') => ({ ...addition, oldText, newText });
    for (const changes of [[change('ab')], [change('abc'), change('bc')], [change(base)], [change('abc', '')], [change('abc'), change('new')]]) {
        assert.throws(() => applyMemoryUpdates(base, changes), /MEMORY_PATCH_CONFLICT/);
    }
    assert.equal(applyMemoryUpdates(base, [change('abc', 'cd'), change('cd'), addition, addition]), 'cd ab new\n\n' + addition.newText);
});

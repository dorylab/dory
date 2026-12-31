import assert from 'node:assert/strict';
import test from 'node:test';
import type { DBService } from '@dory/database';
import type { KnowledgeTarget, ObjectMemory } from '@dory/shared/types/knowledge-object';
import { authorizeSourceAction } from '@/lib/actions/server/source-access';
import { knowledgeTarget, targetKey } from '@/lib/knowledge-target';
import { readMemoryContext } from '@/lib/server/knowledge-memory/context';
import { explicitCorrection, claimObjectSuggestion } from '@/lib/server/knowledge-memory/suggestions';
import { queryTargets, relationCatalog } from '@/lib/server/knowledge-memory/targets';
import { createTurnMemory } from '@/lib/server/knowledge-memory/turn';

const owner = { organizationId: 'org', userId: 'me', connectionId: 'news' };
const target: KnowledgeTarget = { connectionId: 'news', database: 'hacker_news', schema: 'public', table: 'rankings' };
const scope = { ...owner, includePersonal: true, includeTeam: true, allowedConnectionIds: ['news'], modelIds: ['team'], question: 'How many stories?' };
function fixture() {
    const reads: Parameters<DBService['knowledge']['objects']['readContext']>[0][] = [];
    const claims = new Set<string>();
    const note: ObjectMemory = { id: 'one', knowledgeModelId: null, revision: 1, origin: 'chat', text: 'Only I see this', target };
    const db = {
        connections: { getById: async () => ({ connection: { type: 'postgres', database: 'hacker_news' } }) },
        knowledge: {
            listModels: async () => [
                { id: 'team', name: 'Finance', dataSources: [{ connectionId: 'news' }] },
                { id: 'ops', name: 'Operations', dataSources: [{ connectionId: 'news' }] },
                { id: 'secret', name: 'Secret', dataSources: [{ connectionId: 'news' }, { connectionId: 'denied' }] },
            ],
            memory: {
                read: async () => null,
                claim: async ({ key }: { key: string }) => {
                    if (claims.has(key)) return false;
                    claims.add(key);
                    return true;
                },
            },
            objects: {
                read: async () => ({ document: null, memories: [note] }),
                readContext: async (input: (typeof reads)[number]) => {
                    reads.push(input);
                    return {
                        documents: input.knowledgeModelIds.flatMap(knowledgeModelId =>
                            input.targets.map(t => ({
                                target: t,
                                knowledgeModelId,
                                revision: 1,
                                sourceId: knowledgeModelId + targetKey(t),
                                contentText: knowledgeModelId + ':' + (t.table ?? t.schema ?? (t.database || 'connection')),
                            })),
                        ),
                        memories: [
                            note,
                            { ...note, id: 'denied', knowledgeModelId: 'secret', text: 'Denied' },
                            { ...note, id: 'other', target: { ...target, schema: 'other' }, text: 'Other schema' },
                        ],
                    };
                },
            },
        },
    } as unknown as DBService;
    return { db, reads, claims };
}

test('only current authorized objects are retrieved, with parent documentation and personal notes isolated from other targets', async () => {
    const { db, reads } = fixture();
    const targets = [target, target, { ...target, connectionId: 'other' }];
    assert.deepEqual(await readMemoryContext(db, { ...scope, targets, allowedConnectionIds: [] }), []);
    assert.equal(reads.length, 0);
    const docs = await readMemoryContext(db, { ...scope, targets });
    assert.deepEqual(reads[0]?.knowledgeModelIds, ['team']);
    assert.deepEqual(reads[0]?.targets, [
        target,
        { ...target, table: null, objectType: 'schema' },
        { ...target, schema: null, table: null },
        { connectionId: 'news', database: '', schema: null, table: null, objectType: 'connection' },
    ]);
    assert.deepEqual(
        docs.map(x => x.contentText),
        ['team:rankings', 'team:public', 'team:hacker_news', 'team:connection', 'Only I see this'],
    );
    for (const modelIds of [undefined, ['team', 'ops'], ['team', 'secret'], ['secret']]) {
        const generic = await readMemoryContext(db, { ...scope, targets, modelIds });
        assert.deepEqual(
            generic.map(doc => doc.contentText),
            ['Only I see this'],
        );
        assert.deepEqual(reads.at(-1)?.knowledgeModelIds, []);
    }
    assert.deepEqual(
        (await readMemoryContext(db, { ...scope, targets, authorizedSourceIds: [] })).map(x => x.contentText),
        ['Only I see this'],
    );
    assert.deepEqual(await readMemoryContext(db, { ...scope, targets, modelIds: [], includePersonal: false }), []);
    assert.equal((await readMemoryContext(db, { ...scope, targets, includePersonal: false })).length, 4);
    assert.equal((await readMemoryContext(db, { ...scope, targets: [{ ...target, table: 'comments' }], includeTeam: false })).length, 0);
});

test('a late schema lookup invalidates the previous step and an unresolved conflict blocks SQL', async t => {
    const { db, reads } = fixture();
    t.mock.method(relationCatalog, 'load', async () => ({ tables: [{ name: 'rankings' }, { name: 'comments' }], views: [] }));
    const turn = createTurnMemory(db, { ...scope, analysisScope: { connectionIds: ['news'], databasesByConnection: { news: ['hacker_news'] } } }, 'en');
    const initial = await turn.definitions('news');
    assert.equal(initial.length, 1);
    assert.equal(initial[0]?.rules, 'team:connection');
    assert.deepEqual(reads[0]?.targets, [{ connectionId: 'news', database: '', schema: null, table: null, objectType: 'connection' }]);
    await turn.inspect('news', false, { table: 'rankings', database: 'another' });
    assert.equal(reads.length, 1);
    let reviews = 0;
    turn.setReviewer(async docs => {
        reviews++;
        assert.equal(docs.length, 5);
        return 'Choose a definition';
    });
    await Promise.all([
        turn.inspect('news', false, { operation: 'describe_table', table: 'public.rankings' }),
        assert.rejects(turn.inspect('news', true, { sql: 'SELECT count(*) FROM rankings' })),
    ]);
    assert.equal(reviews, 1);
    assert.equal(reads.length, 2);
    assert.equal(turn.singleModel, 'team');
    assert.deepEqual(turn.singleTarget, target);
    assert.match(turn.instruction(), /Choose a definition/);
    assert.doesNotMatch(turn.instruction(), /Only I see this/);
    await assert.rejects(turn.inspect('news', true, { sql: 'SELECT 1' }));
    await turn.inspect('news', false, { focusTables: [{ name: 'comments', schema: 'public' }] });
    assert.equal(turn.ambiguousTargets, true);
    assert.equal(turn.singleTarget, undefined);
});

test('qualified names preserve case, schema and dialect, and CTE names and string literals are excluded', async () => {
    assert.deepEqual(knowledgeTarget({ ...target, schema: null }, 'neon'), target);
    assert.deepEqual(await queryTargets('news', 'hacker_news', 'postgres', `WITH x AS (SELECT * FROM public.rankings) SELECT 'FROM decoy' FROM x`), [target]);
    assert.deepEqual(await queryTargets('news', 'hacker_news', 'postgres', 'WITH rankings AS (SELECT * FROM "Sales"."rankings") SELECT * FROM rankings'), [
        { ...target, schema: 'Sales' },
    ]);
    assert.deepEqual(await queryTargets('news', 'default', 'clickhouse', 'SELECT count() FROM HackerNews.Rankings'), [
        { ...target, database: 'HackerNews', schema: null, table: 'Rankings' },
    ]);
    assert.deepEqual(await queryTargets('news', 'default', 'postgres', 'select * from a; select * from b'), []);
});

test('chat corrections accept explicit deduplication, preserve scope and share the SQL recommendation cooldown', async () => {
    const { db, claims } = fixture();
    const text = '文章按 story_id 去重';
    assert.equal(explicitCorrection('文章按 `story_id` 去重'), text);
    assert.equal(explicitCorrection('这次文章按 story_id 去重'), null);
    assert.equal(await claimObjectSuggestion(db, owner, target, 'Only I see this', 'team'), null);
    assert.equal((await claimObjectSuggestion(db, owner, target, text, 'team', 'sql'))?.origin, 'sql');
    assert.equal(await claimObjectSuggestion(db, owner, target, text + '。', 'team'), null);
    assert.equal((await claimObjectSuggestion(db, owner, target, text, 'ops'))?.knowledgeModelId, 'ops');
    assert.equal(claims.size, 2);
});

test('moving memory from a revoked model to universal cannot bypass the original source grant', async () => {
    const ctx = {
        ...owner,
        actor: { type: 'user', id: owner.userId },
        runtime: 'web',
        access: { isMember: true, sourceScope: { read: ['news'] }, permissions: { knowledge: { read: true, write: false } } },
        services: {
            req: {},
            db: {
                connections: { getById: async () => ({ connection: { id: 'news' } }) },
                knowledge: {
                    getModel: async ({ knowledgeModelId }: { knowledgeModelId: string }) => ({
                        dataSources: [{ connectionId: knowledgeModelId === 'revoked' ? 'denied' : 'news' }],
                    }),
                },
            },
        },
    } as unknown as Parameters<typeof authorizeSourceAction>[0];
    const input = { target, knowledgeModelId: null };
    await authorizeSourceAction(ctx, 'knowledge.saveObjectMemory', { ...input, previousKnowledgeModelId: 'team' });
    await assert.rejects(authorizeSourceAction(ctx, 'knowledge.saveObjectMemory', { ...input, previousKnowledgeModelId: 'revoked' }));
    await assert.rejects(authorizeSourceAction(ctx, 'knowledge.saveObjectDocument', { ...input, knowledgeModelId: 'team' }));
    await assert.rejects(authorizeSourceAction(ctx, 'knowledge.readObject', { ...input, target: { ...target, connectionId: 'denied' }, connectionId: 'news' }));
    await assert.rejects(authorizeSourceAction(ctx, 'knowledge.readMemory', { ...input, connectionId: 'denied' }));
});

test('schema and view lookups keep the catalog, scope and object type while loading only their parents', async () => {
    const { db, reads } = fixture();
    const turn = createTurnMemory(db, scope, 'en');
    await turn.inspect('news', false, { operation: 'list_tables', catalog: 'catalog', schema: 'events' });
    await turn.inspect('news', false, { operation: 'describe_table', catalog: 'catalog', schema: 'events', table: 'rankings', objectType: 'view' });
    assert.deepEqual(reads[1]?.targets[0], { ...target, catalog: 'catalog', table: null, schema: 'events', objectType: 'schema' });
    assert.deepEqual(reads[2]?.targets[0], { ...target, catalog: 'catalog', schema: 'events', objectType: 'view' });
    assert.deepEqual(reads[2]?.targets.slice(1), reads[1]?.targets);
    assert.doesNotMatch(turn.instruction(), /Only I see this/);
});

test('connection-only Work reads the root once and excludes all child objects until they are referenced', async t => {
    const { db, reads } = fixture();
    const root = { connectionId: 'news', database: '', schema: null, table: null, objectType: 'connection' as const };
    const read = db.knowledge.objects.readContext.bind(db.knowledge.objects);
    t.mock.method(db.knowledge.objects, 'readContext', async (input: Parameters<typeof read>[0]) => {
        const result = await read(input);
        return {
            ...result,
            memories: [
                ...result.memories,
                { id: 'mine', target: root, knowledgeModelId: null, text: 'My connection note', visibility: 'personal', revision: 1 },
                { id: 'shared', target: root, knowledgeModelId: null, text: 'Shared note', visibility: 'team', revision: 1 },
            ],
        };
    });
    const turn = createTurnMemory(db, scope, 'en');
    await turn.definitions('news');
    await turn.definitions('news');
    assert.equal(reads.length, 1);
    assert.match(turn.instruction(), /team:connection/);
    assert.match(turn.instruction(), /Shared note/);
    assert.match(turn.instruction(), /My connection note/);
    assert.doesNotMatch(turn.instruction(), /Only I see this|rankings|public/);
    const noBase = await readMemoryContext(db, { ...scope, modelIds: [] });
    assert.deepEqual(
        noBase.map(row => row.contentText),
        ['My connection note', 'Shared note'],
    );
    const privateOnly = await readMemoryContext(db, { ...scope, includeTeam: false });
    assert.deepEqual(
        privateOnly.map(row => row.contentText),
        ['My connection note'],
    );
});

test('direct SQL resolves a view using the authorized catalog and ignores a same-named table in another schema', async t => {
    const { db, reads } = fixture();
    const lookup = t.mock.method(relationCatalog, 'load', async () => ({ tables: [{ name: 'rankings', schema: 'other' }], views: [{ name: 'rankings', schema: 'public' }] }));
    const turn = createTurnMemory(db, scope, 'en');
    const sql = 'SELECT count(*) FROM public.rankings';
    await assert.rejects(turn.inspect('news', true, { sql }), /Review/);
    assert.deepEqual(turn.singleTarget, { ...target, objectType: 'view' });
    assert.deepEqual(reads.at(-1)?.targets[0], { ...target, objectType: 'view' });
    const instruction = turn.instruction();
    assert.match(instruction, /team:rankings/);
    assert.match(instruction, /"usedKnowledgeRefs": \[\].*"knowledgeNotUsedReason"/);
    assert.doesNotMatch(instruction, /dory:\/\/knowledge|"sourceVersion":/);
    assert.doesNotMatch(turn.instruction(), /Only I see this/);
    await turn.inspect('news', true, { sql });
    assert.equal(lookup.mock.callCount(), 1);
    await turn.inspect('news', false, { table: 'missing' });
    assert.equal(turn.ambiguousTargets, true);
    assert.equal(turn.singleTarget, undefined);
});

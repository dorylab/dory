import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import type { PostgresDBClient } from '@dory/shared';
import { objectKey, objectKind, objectParents } from '@dory/shared/types/knowledge-object';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { Pool } from 'pg';

import { runPgliteMigrations } from '../../src/pglite/run-migrations';
import { PostgresKnowledgeRepository } from '../../src/postgres/impl/knowledge';
import { commitCandidateDocument } from '../../src/postgres/impl/knowledge/candidates';
import { connectionsAnonymousOwnershipMigration } from '../../src/postgres/impl/organization/anonymous-migrations/connections';
import { knowledgeMemories, knowledgeMemoryClaims, knowledgeMemoryVersions, knowledgeSources, queryAudit, queryRuns } from '../../src/postgres/schemas';

const personal = { organizationId: 'org', userId: 'author', connectionId: 'conn' };
const team = { ...personal, knowledgeModelId: 'kb' };
const create = { ...personal, expectedRevision: null, contentText: 'Shared fact\nPrivate fact', requestId: 'first', origin: 'manual' as const };
const publish = { ...create, ...team, personalRevision: 1, origin: 'publish' as const, contentText: 'Shared fact' };

async function fixture(t: TestContext) {
    const url = process.env.DORY_MEMORY_TEST_POSTGRES_URL;
    const migrationsFolder = new URL('../../src/' + (url ? 'postgres' : 'pglite') + '/migrations', import.meta.url).pathname;
    let db: PostgresDBClient;
    let migrate: () => Promise<void>;
    let exec: (statement: string) => Promise<unknown>;
    if (url) {
        // The supplied database is only used to provision a new, isolated database.
        const name = 'memory_' + randomUUID().replaceAll('-', '');
        const admin = new Pool({ connectionString: url });
        await admin.query('CREATE DATABASE ' + name);
        const target = new URL(url);
        target.pathname = '/' + name;
        const pool = new Pool({ connectionString: target.toString() });
        t.after(async () => {
            await pool.end();
            await admin.query('DROP DATABASE ' + name);
            await admin.end();
        });
        db = drizzlePg(pool);
        exec = statement => pool.query(statement);
        migrate = () => migratePg(db, { migrationsFolder });
    } else {
        const client = await PGlite.create();
        t.after(() => client.close());
        db = drizzle(client) as unknown as PostgresDBClient;
        exec = statement => client.exec(statement);
        migrate = () => runPgliteMigrations(db);
    }
    const repo = new PostgresKnowledgeRepository();
    await repo.init(db);
    async function migrateUntil(tableName: string) {
        const migrations = readMigrationFiles({ migrationsFolder });
        const index = migrations.findIndex(m => m.sql.some(s => s.includes('CREATE TABLE ' + tableName + ' ')));
        assert.ok(index > 0);
        const journal = process.env.DORY_MEMORY_TEST_POSTGRES_URL ? '__drizzle_migrations' : 'drizzle_migrations';
        await exec(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.${journal} (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)`);
        for (const m of migrations.slice(0, index)) {
            await exec(m.sql.join('\n'));
            await db.execute(sql`INSERT INTO drizzle.${sql.identifier(journal)}(hash,created_at) VALUES (${m.hash},${m.folderMillis})`);
        }
    }
    return { db, repo, memory: repo.memory, migrate, exec, migrateUntil };
}

const seed = `
    INSERT INTO "user" (id,name,email,email_verified) VALUES ('author','Author','test@example.test',true);
    INSERT INTO organizations (id,name,owner_user_id) VALUES ('org','Test','author');
    INSERT INTO connections (id,organization_id,name,type,engine,updated_at) VALUES
        ('conn','org','DB','sqlite','sqlite',now()), ('other','org','Other','sqlite','sqlite',now()), ('unbound','org','Unbound','sqlite','sqlite',now());
    INSERT INTO knowledge_models (id,organization_id,name) VALUES ('kb','org','Knowledge'),('second','org','Second');
    INSERT INTO knowledge_model_sources (knowledge_model_id,connection_id) VALUES ('kb','conn'),('kb','other'),('second','conn');
    INSERT INTO knowledge_sources (id,organization_id,knowledge_model_id,file_name,format,content_text,byte_size) VALUES
        ('ordinary','org','kb','MEMORY.md','markdown','Ordinary',8), ('rules','org','kb','RULES.md','markdown','Rules',5);
`;

test('a failed upgrade rolls back, retries in place and leaves existing Markdown independent of memory', async t => {
    const { db, memory, exec, migrateUntil, migrate } = await fixture(t);
    await migrateUntil('knowledge_memories');
    await exec(seed + 'CREATE TABLE knowledge_memory_versions (sentinel integer)');
    await assert.rejects(migrate(), /CREATE TABLE knowledge_memory_versions/);
    assert.equal((await db.execute(sql`SELECT to_regclass('knowledge_memories') AS name`)).rows[0]?.name, null);
    await exec('DROP TABLE knowledge_memory_versions');
    await migrate();
    assert.equal(await memory.read(personal), null);
    await assert.rejects(memory.save({ ...create, contentText: '  ' }), { code: 400 });
    assert.deepEqual(await db.select().from(knowledgeMemories), []);
    await memory.save(create);
    await memory.save(publish);
    await migrate();
    assert.equal((await memory.read(personal))?.contentText, create.contentText);
    assert.equal((await memory.read(team))?.contentText, publish.contentText);
    assert.deepEqual(await db.select({ text: knowledgeSources.contentText }).from(knowledgeSources).orderBy(knowledgeSources.id), [{ text: 'Ordinary' }, { text: 'Rules' }]);
});

test('private and published revisions are isolated, locked, replay-safe and bound to live data sources', async t => {
    const { db, memory, repo, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    await memory.save({ ...create, connectionId: 'unbound' });
    await assert.rejects(memory.save({ ...publish, connectionId: 'unbound' }), { code: 404 });
    const contenders = await Promise.allSettled([memory.save(create), memory.save({ ...create, requestId: 'race' })]);
    assert.equal(contenders.filter(r => r.status === 'fulfilled').length, 1);
    const first = contenders[0].status === 'fulfilled' ? create : { ...create, requestId: 'race' };
    assert.equal((await memory.save(first)).revision, 1);
    await assert.rejects(memory.save({ ...first, contentText: 'Changed' }), { code: 409 });
    for (const scope of [
        { ...personal, userId: 'other' },
        { ...personal, organizationId: 'other' },
        { ...personal, connectionId: 'other' },
    ]) {
        assert.equal(await memory.read({ ...scope, revision: 1 }), null);
        assert.deepEqual(await memory.versions(scope), []);
    }
    await assert.rejects(memory.save({ ...create, ...team }), { code: 403 });
    await assert.rejects(memory.save({ ...publish, userId: 'other' }), { code: 409 });
    assert.equal(await memory.read(team), null);
    const [one, two] = await Promise.all([memory.save(publish), memory.save(publish)]);
    assert.deepEqual(one, two);
    assert.equal((await memory.read({ ...team, userId: 'other' }))?.contentText, 'Shared fact');
    assert.equal(await memory.read({ ...team, knowledgeModelId: 'second' }), null);
    assert.equal(await memory.read({ ...team, connectionId: 'other' }), null);
    assert.equal((await memory.versions(team)).length, 1);
    const edit = { ...create, requestId: 'second', contentText: 'Changed', expectedRevision: 1 };
    await memory.save(edit);
    await assert.rejects(memory.save({ ...publish, requestId: 'stale', expectedRevision: 1 }), { code: 409 });
    await assert.rejects(memory.save({ ...edit, requestId: 'stale' }), { code: 409 });
    const restore = { ...edit, expectedRevision: 2, origin: 'restore' as const, requestId: 'restore', restoreRevision: 1, contentText: 'Ignored' };
    await assert.rejects(memory.save({ ...restore, restoreRevision: 99 }), { code: 409 });
    const restored = await memory.save(restore);
    assert.equal(restored.revision, 3);
    assert.equal(restored.contentText, create.contentText);
    assert.deepEqual(await memory.save(restore), restored);
    assert.equal((await memory.read({ ...personal, revision: 2 }))?.contentText, 'Changed');
    assert.deepEqual(
        (await memory.versions(personal)).map(x => x.revision),
        [3, 2, 1],
    );

    await exec("DELETE FROM knowledge_model_sources WHERE knowledge_model_id='kb' AND connection_id='conn'");
    assert.deepEqual(await memory.versions(team), []);
    assert.equal(await memory.read(team), null);
    await assert.rejects(memory.save(publish), { code: 404 });
    assert.deepEqual(await memory.read(personal), restored);
    await exec("UPDATE connections SET deleted_at=now() WHERE id='conn'");
    assert.equal(await memory.read(personal), null);
    await assert.rejects(memory.save(first), { code: 404 });

    const plugin = { ...create, connectionId: 'app_fixture' };
    await assert.rejects(memory.save(plugin), { code: 404 });
    await repo.registerSnapshotSource('org', { id: plugin.connectionId, name: 'Sample', driverId: 'snapshot' });
    await memory.save(plugin);
    await assert.rejects(memory.save({ ...plugin, organizationId: 'other' }), { code: 404 });
    assert.equal((await memory.read(plugin))?.revision, 1);
    await exec("DELETE FROM knowledge_app_sources WHERE id='app_fixture'; DELETE FROM connections WHERE id='conn'");
    assert.equal((await db.select().from(knowledgeMemoryVersions)).length, 1);
});

test('claim tokens and dismissals store only hashes, atomically suppress retries and expire per owner', async t => {
    const { db, memory, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    const claim = { ...personal, key: 'suggest:private-content', expiresAt: new Date(Date.now() + 60_000) };
    const attempts = await Promise.all([memory.claim(claim), memory.claim(claim), memory.claim(claim)]);
    assert.equal(attempts.filter(Boolean).length, 1);
    await memory.suppress({ ...claim, expiresAt: new Date(Date.now() + 120_000) });
    await memory.suppress(claim);
    const [row] = await db.select().from(knowledgeMemoryClaims);
    assert.ok(row.expiresAt > claim.expiresAt);
    assert.match(row.keyHash, /^[0-9a-f]{64}$/);
    assert.equal(await memory.claim(claim), false);
    assert.equal(await memory.claim({ ...claim, userId: 'other' }), true);
    assert.equal(await memory.claim({ ...claim, connectionId: 'other' }), true);
    await exec("UPDATE knowledge_memory_claims SET expires_at=now()-interval '1 second'");
    assert.equal(await memory.claim(claim), true);
    assert.equal((await db.select().from(knowledgeMemoryClaims)).length, 1);
    assert.equal(await memory.claim({ ...claim, key: 'learn:token', expiresAt: new Date(0) }), false);
    assert.deepEqual(await db.select().from(knowledgeMemories), []);
});

test('history uses a stable cursor and admits only own successful single SELECT executions from the console', async t => {
    const { db, memory, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    const extraJson = { actionId: 'query.execute', actorType: 'user', statementIndex: 0, sqlOp: 'SELECT', driverType: 'sqlite' };
    const row = {
        ...personal,
        createdAt: new Date('2020-01-01'),
        source: 'user_sql_console' as const,
        status: 'success' as const,
        sqlText: 'SELECT 1',
        databaseName: 'db',
        identityName: 'private',
        extraJson,
    };
    const rows: (typeof queryAudit.$inferInsert)[] = [
        { ...row, id: 'a', queryId: 'first', source: 'console' },
        { ...row, id: 'b', queryId: 'second', tabId: 'tab-2', extraJson: { ...extraJson, statementCount: 1 } },
        { ...row, id: 'c', queryId: 'third' },
        { ...row, queryId: 'duplicate' },
        { ...row, queryId: 'duplicate', status: 'error' },
        { ...row, queryId: 'partial', extraJson: { ...extraJson, statementCount: 2 } },
        { ...row, queryId: 'write', extraJson: { ...extraJson, sqlOp: 'INSERT' } },
        { ...row, queryId: 'unknown', extraJson: null },
        { ...row, queryId: 'agent', extraJson: { ...extraJson, actorType: 'agent' } },
        { ...row, queryId: 'failed', status: 'error' },
        { ...row, queryId: 'background', source: 'automation_sql' },
        { ...row, queryId: 'report' },
        { ...row, queryId: 'canceled' },
        { ...row, queryId: 'unverified' },
        { ...row, queryId: 'wrong-user', userId: 'other' },
        { ...row, queryId: 'wrong-connection', connectionId: 'other' },
        { ...row, queryId: 'wrong-org', organizationId: 'other' },
    ];
    await db.insert(queryAudit).values(rows);
    await db.insert(queryRuns).values(
        rows
            .filter(audit => audit.queryId !== 'unverified')
            .map(audit => ({
                organizationId: audit.organizationId,
                actorId: audit.userId,
                connectionId: audit.connectionId,
                sessionId: audit.queryId,
                setIndex: 0,
                actorType: 'user',
                sql: audit.sqlText,
                status: audit.queryId === 'canceled' ? 'canceled' : 'success',
                workId: audit.queryId === 'report' ? 'report' : null,
            })),
    );
    await exec("UPDATE query_audit SET created_at=created_at + interval '2 microseconds' WHERE id IN ('a','b')");
    const scope = { ...personal, limit: 1, to: new Date('2020-01-02') };
    const first = await memory.history(scope);
    assert.deepEqual(first.rows, [
        { auditId: 'b', sessionId: 'second', tabId: 'tab-2', setIndex: 0, sql: 'SELECT 1', database: 'db', dialect: 'sqlite', createdAt: row.createdAt },
    ]);
    assert.ok(first.nextCursor);
    const rest = await memory.history({ ...scope, cursor: first.nextCursor, limit: 50 });
    assert.deepEqual(
        rest.rows.map(r => r.sessionId),
        ['first', 'third'],
    );
    assert.equal(rest.nextCursor, null);
    assert.deepEqual((await memory.history({ ...scope, sessionId: 'partial' })).rows, []);
    assert.deepEqual((await memory.history({ ...scope, sessionId: 'second', setIndex: 1 })).rows, []);
    assert.deepEqual((await memory.history({ ...scope, from: new Date('2020-01-02') })).rows, []);
    await exec("UPDATE connections SET deleted_at=now() WHERE id='conn'");
    assert.deepEqual((await memory.history(scope)).rows, []);
});

test('linking a guest carries only their own active connection memory and never overwrites a destination', async t => {
    const { db, memory, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    await memory.save(create);
    await memory.save(publish);
    await memory.save({ ...create, userId: 'member', contentText: 'Another user' });
    await memory.save({ ...create, connectionId: 'other' });
    await memory.save({ ...create, connectionId: 'other', userId: 'linked', contentText: 'Existing' });
    await memory.save({ ...create, connectionId: 'unbound' });
    await exec("UPDATE connections SET deleted_at=now() WHERE id='unbound'");
    const migrated = await db.transaction(tx =>
        connectionsAnonymousOwnershipMigration.migrate(tx, {
            sourceOrganizationId: 'org',
            targetOrganizationId: 'org',
            anonymousUserId: 'author',
            newUserId: 'linked',
        }),
    );
    assert.equal(migrated.counts.personalMemoriesMoved, 1);
    assert.equal(await memory.read(personal), null);
    assert.equal((await memory.read({ ...personal, userId: 'linked' }))?.contentText, create.contentText);
    assert.equal((await memory.read({ ...personal, userId: 'member' }))?.contentText, 'Another user');
    assert.equal((await memory.read({ ...personal, userId: 'linked', connectionId: 'other' }))?.contentText, 'Existing');
    assert.equal((await memory.read(team))?.contentText, publish.contentText);
    assert.equal((await memory.versions({ ...personal, userId: 'linked' }))[0].createdBy, 'author');
});

const target = { connectionId: 'conn', database: 'warehouse', schema: 'sales', table: 'orders' };
const objectScope = { organizationId: 'org', userId: 'author', knowledgeModelId: 'kb', target };
const objectEdit = { ...objectScope, text: 'Exclude test orders', origin: 'sql' as const, expectedRevision: null, requestId: 'first' };
const emptyObject = { document: null, memories: [] };

test('object documents share source revisions but never enter the document tree, general retrieval or a namesake table', async t => {
    const { repo, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    const input = { ...objectScope, contentText: 'Quarterly settlement', expectedRevision: null };
    const first = await repo.objects.saveDocument(input);
    assert.equal(first.revision, 1);
    assert.deepEqual((await repo.objects.read({ ...objectScope, userId: 'member' })).document, first);
    const doc = await repo.objects.saveDocument({ ...input, expectedRevision: 1, contentText: 'Adjusted quarterly settlement' });
    assert.equal(doc.sourceId, first.sourceId);
    assert.equal(doc.revision, 2);
    assert.equal((await repo.writeback.getVersion({ ...objectScope, sourceId: doc.sourceId, revision: 1 })).contentText, input.contentText);
    await assert.rejects(repo.objects.saveDocument(input), { code: 409 });
    await assert.rejects(repo.objects.saveDocument({ ...input, expectedRevision: 1 }), { code: 409 });
    assert.deepEqual(await repo.objects.read({ ...objectScope, knowledgeModelId: 'second' }), emptyObject);
    assert.deepEqual(await repo.objects.read({ ...objectScope, knowledgeModelId: null }), emptyObject);
    for (const other of [{ schema: 'other' }, { database: 'other' }, { connectionId: 'other' }, { schema: null, table: null }]) {
        assert.deepEqual(await repo.objects.read({ ...objectScope, target: { ...target, ...other } }), emptyObject);
    }
    const second = await repo.objects.saveDocument({ ...input, knowledgeModelId: 'second', contentText: 'Count orders' });
    assert.notEqual(second.sourceId, doc.sourceId);
    const dbTarget = { ...target, schema: null, table: null };
    await repo.objects.saveDocument({ ...input, target: dbTarget, contentText: 'Daily data' });
    const index = await repo.objects.list(team);
    assert.deepEqual(
        index.map(row => row.target),
        [...objectParents(target), target],
    );
    assert.deepEqual(
        index.filter(row => row.hasDocument).map(row => row.target),
        [dbTarget, target],
    );
    assert.ok(index.every(row => row.shared && !row.personal && row.memoryCount === 0 && Boolean(row.updatedAt) === row.hasDocument));
    assert.equal(
        (await repo.listKnowledgeSources(team)).some(s => s.id === doc.sourceId),
        false,
    );
    assert.deepEqual(await repo.searchKnowledgeSources({ ...team, query: 'settlement' }), []);
    assert.equal((await repo.searchCatalog({ organizationId: 'org', query: 'settlement', connectionIds: ['conn'], documents: true, queries: false })).documents.length, 0);
    assert.equal((await repo.directory.search('org', { query: 'object-', offset: 0, limit: 100, includeRules: false, queryFolderName: 'queries', guideName: 'guide' })).total, 0);
    await assert.rejects(repo.getKnowledgeSource({ ...team, id: doc.sourceId }));
    await assert.rejects(repo.updateKnowledgeSource({ ...team, id: doc.sourceId, contentText: 'Wrong source', connectionId: 'other' }));
    await assert.rejects(repo.deleteKnowledgeSource({ ...team, id: doc.sourceId }));
    assert.deepEqual((await repo.objects.read(objectScope)).document, doc);
    await repo.removeDataSource(team);
    assert.deepEqual(await repo.objects.list(team), []);
    assert.deepEqual(await repo.objects.read(objectScope), emptyObject);
    await assert.rejects(repo.objects.saveDocument({ ...input, expectedRevision: 2 }), { code: 404 });
    await repo.addDataSource(team);
    assert.deepEqual((await repo.objects.read(objectScope)).document, doc);
    await repo.replaceDataSources({ ...team, connectionIds: ['other'] });
    assert.deepEqual(await repo.objects.read(objectScope), emptyObject);
});

test('object memory is private to its author and target; knowledge base restrictions never select team memory', async t => {
    const { repo, memory, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    await memory.save(create);
    await memory.save(publish);
    const store = repo.objects;
    const [first, replay] = await Promise.all([store.saveMemory(objectEdit), store.saveMemory(objectEdit)]);
    assert.deepEqual(first, replay);
    assert.deepEqual(await store.saveMemory({ ...objectEdit, requestId: 'chat', origin: 'chat' }), first);
    await assert.rejects(store.saveMemory({ ...objectEdit, text: 'different' }), { code: 409 });
    assert.deepEqual((await store.read(objectScope)).memories, [first]);
    const index = await store.list(team);
    assert.deepEqual(
        index.map(row => row.target),
        [...objectParents(target), target],
    );
    assert.ok(index.every(row => !row.hasDocument && row.personal && !row.shared));
    assert.deepEqual(
        index.map(row => row.memoryCount),
        [2, 0, 0, 1],
    );
    assert.deepEqual(await store.list({ ...team, userId: 'member' }), []);
    for (const other of [{ userId: 'member' }, { organizationId: 'other' }, { knowledgeModelId: 'second' }, { knowledgeModelId: null }, { target: { ...target, schema: null } }]) {
        assert.deepEqual(await store.read({ ...objectScope, ...other }), emptyObject);
        assert.equal(await store.deleteMemory({ ...objectScope, ...other, id: first.id, expectedRevision: 1 }), false);
    }
    const edit = { ...objectEdit, id: first.id, previousKnowledgeModelId: 'kb', knowledgeModelId: null, expectedRevision: 1, requestId: 'edit' };
    await assert.rejects(store.saveMemory({ ...edit, previousKnowledgeModelId: 'second' }), { code: 404 });
    await assert.rejects(store.saveMemory({ ...edit, previousKnowledgeModelId: null }), { code: 404 });
    await assert.rejects(store.saveMemory({ ...edit, userId: 'member' }), { code: 404 });
    await assert.rejects(store.saveMemory({ ...edit, target: { ...target, table: 'other' } }), { code: 404 });
    const duplicate = await store.saveMemory({ ...objectEdit, requestId: 'general', knowledgeModelId: null });
    await assert.rejects(store.saveMemory(edit), { code: 409 });
    assert.equal(await store.deleteMemory({ ...edit, id: duplicate.id }), true);
    const changed = await store.saveMemory(edit);
    assert.equal(changed.revision, 2);
    assert.deepEqual(await store.saveMemory(edit), changed);
    await assert.rejects(store.saveMemory(objectEdit), { code: 409 });
    assert.deepEqual((await store.read({ ...objectScope, knowledgeModelId: 'second' })).memories, [changed]);
    assert.deepEqual((await store.read({ ...objectScope, knowledgeModelId: null })).memories, [changed]);
    assert.deepEqual(await store.read({ ...objectScope, userId: 'member' }), emptyObject);
    assert.deepEqual(await store.read({ ...objectScope, knowledgeModelId: 'missing' }), emptyObject);
    assert.deepEqual(await store.read({ ...objectScope, target: { ...target, connectionId: 'other' } }), emptyObject);
    assert.equal((await memory.read(personal))?.contentText, create.contentText);
    assert.equal((await memory.read(team))?.contentText, publish.contentText);
    assert.equal(await store.deleteMemory({ ...edit, expectedRevision: 1 }), false);
    assert.equal(await store.deleteMemory({ ...edit, expectedRevision: 2 }), true);
    await assert.rejects(store.saveMemory(objectEdit), { code: 409 });
    assert.deepEqual(await store.read(objectScope), emptyObject);
});

test('context pairs targets with one live base and returns only general rules when selection is ambiguous', async t => {
    const { repo, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.objects;
    const other = { ...target, connectionId: 'other', table: 'refunds' };
    const doc = { ...objectScope, contentText: 'First', expectedRevision: null };
    const first = await store.saveDocument(doc);
    const second = await store.saveDocument({ ...doc, knowledgeModelId: 'second', contentText: 'Second' });
    const refund = await store.saveDocument({ ...doc, target: other, contentText: 'Refund' });
    await store.saveDocument({ ...doc, target: { ...target, table: other.table }, contentText: 'Wrong connection' });
    const general = await store.saveMemory({ ...objectEdit, knowledgeModelId: null, requestId: 'general' });
    const scoped = await store.saveMemory(objectEdit);
    await store.saveMemory({ ...objectEdit, target: { ...other, table: target.table }, requestId: 'wrong-table' });
    const input = { ...personal, targets: [target, other, target], knowledgeModelIds: ['kb', 'kb'], includePersonal: true };
    const batch = await store.readContext(input);
    assert.deepEqual(batch.documents, [refund, first]);
    assert.deepEqual(batch.memories, [scoped, general]);
    assert.deepEqual(await store.readContext({ ...input, includePersonal: false }), { ...batch, memories: [] });
    assert.deepEqual(await store.readContext({ ...input, userId: 'member' }), { ...batch, memories: [] });
    assert.deepEqual(await store.readContext({ ...input, knowledgeModelIds: [] }), { documents: [], memories: [general] });
    assert.deepEqual(await store.readContext({ ...input, knowledgeModelIds: ['kb', 'second'] }), { documents: [], memories: [general] });
    assert.deepEqual(await store.readContext({ ...input, knowledgeModelIds: ['second'] }), { documents: [second], memories: [general] });
    await repo.removeDataSource(team);
    assert.deepEqual(await store.readContext(input), { documents: [refund], memories: [] });
    assert.deepEqual(await store.readContext({ ...input, knowledgeModelIds: ['kb'] }), { documents: [refund], memories: [] });
    for (const change of [{ targets: [] }, { organizationId: 'other' }, { knowledgeModelIds: ['missing'] }]) {
        assert.deepEqual(await store.readContext({ ...input, ...change }), { documents: [], memories: [] });
    }
});

test('revocation, source deletion and plugin databases preserve object scope', async t => {
    const { repo, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.objects;
    const first = await store.saveMemory(objectEdit);
    await exec("DELETE FROM knowledge_model_sources WHERE knowledge_model_id='kb' AND connection_id='conn'");
    assert.deepEqual(await store.read(objectScope), emptyObject);
    await assert.rejects(store.saveMemory({ ...objectEdit, id: first.id, knowledgeModelId: null, previousKnowledgeModelId: 'kb', requestId: 'edit', expectedRevision: 1 }), {
        code: 404,
    });
    await exec("DELETE FROM knowledge_models WHERE id='kb'");
    assert.deepEqual(await store.read({ ...objectScope, knowledgeModelId: null }), emptyObject);
    const plugin = { ...objectEdit, knowledgeModelId: null, requestId: 'plugin', target: { connectionId: 'app_demo', database: '', schema: null, table: 'orders' } };
    await repo.registerSnapshotSource('org', { id: plugin.target.connectionId, name: 'Sample', driverId: 'snap' });
    const created = await store.saveMemory(plugin);
    assert.deepEqual((await store.read(plugin)).memories, [created]);
    await exec("DELETE FROM knowledge_app_sources WHERE id='app_demo'");
    await repo.registerSnapshotSource('org', { id: plugin.target.connectionId, name: 'Sample', driverId: 'snap' });
    assert.deepEqual(await store.read(plugin), emptyObject);
    const general = { ...objectEdit, knowledgeModelId: null, requestId: 'general' };
    await store.saveMemory(general);
    await exec("UPDATE connections SET deleted_at=now() WHERE id='conn'");
    assert.deepEqual(await store.read(general), emptyObject);
    await assert.rejects(store.saveMemory(general), { code: 404 });
});

test('guest object memories follow only permitted scope and preserve existing destination entries', async t => {
    const { repo, migrate, exec, db } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.objects;
    const general = { ...objectEdit, knowledgeModelId: null, requestId: 'general' };
    const destination = await store.saveMemory({ ...general, userId: 'linked' });
    await store.saveMemory(general);
    const old = await store.saveMemory(objectEdit);
    const move = (targetOrganizationId: string, newUserId: string) =>
        db.transaction(tx => connectionsAnonymousOwnershipMigration.migrate(tx, { sourceOrganizationId: 'org', targetOrganizationId, anonymousUserId: 'author', newUserId }));
    assert.equal((await move('org', 'linked')).counts.objectMemoriesMoved, 1);
    assert.deepEqual((await store.read({ ...general, userId: 'linked' })).memories, [destination]);
    assert.deepEqual((await store.read({ ...objectScope, userId: 'linked' })).memories, [old, destination]);
    assert.equal((await store.list({ ...team, userId: 'linked' })).length, 4);
    assert.deepEqual(await store.list(team), []);
    await store.saveMemory({ ...general, origin: 'manual', requestId: 'shared', visibility: 'team', allowTeamWrite: true });
    await exec("INSERT INTO organizations (id,name,owner_user_id) VALUES ('target','Target','author')");
    await store.saveMemory({ ...objectEdit, requestId: 'new-scope' });
    assert.equal((await move('target', 'upgraded')).counts.objectMemoriesMoved, 1);
    const next = { ...general, organizationId: 'target', userId: 'upgraded' };
    assert.equal((await store.read({ ...next, includeTeam: true })).memories.length, 1);
    assert.deepEqual(await store.list({ ...team, organizationId: 'target', userId: 'upgraded' }), []);
    assert.deepEqual(await store.read({ ...next, knowledgeModelId: 'kb' }), emptyObject);
});

test('an interrupted object upgrade rolls back and retries without changing connection memories or ordinary documents', async t => {
    const sqlFile = (provider: string) => readFile(new URL('../../src/' + provider + '/migrations/0095_knowledge_objects.sql', import.meta.url), 'utf8');
    assert.equal(await sqlFile('postgres'), await sqlFile('pglite'));
    const { db, memory, repo, exec, migrateUntil, migrate } = await fixture(t);
    await migrateUntil('knowledge_object_memories');
    await exec(seed);
    await memory.save(create);
    await memory.save(publish);
    await exec('CREATE TABLE knowledge_object_memory_requests (sentinel integer)');
    await assert.rejects(migrate(), /CREATE TABLE knowledge_object_memory_requests/);
    const rolledBack = await db.execute(sql`SELECT to_regclass('knowledge_object_memories') AS name,
        EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='knowledge_sources' AND column_name='object_target') AS has_column`);
    assert.deepEqual(rolledBack.rows[0], { name: null, has_column: false });
    await exec('DROP TABLE knowledge_object_memory_requests');
    await migrate();
    await migrate();
    assert.deepEqual(await repo.objects.read(objectScope), emptyObject);
    assert.equal((await memory.read(personal))?.contentText, create.contentText);
    assert.equal((await memory.read(team))?.contentText, publish.contentText);
    assert.equal((await repo.getKnowledgeSource({ ...team, id: 'ordinary' })).contentText, 'Ordinary');
});

test('enrollment stores exact paths, not placeholder files, inherited notes, or other users’ private activity', async t => {
    const { repo, migrate, exec, db } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.objects;
    const member = { ...team, userId: 'member' };
    const lookup = { ...member, knowledgeModelIds: ['kb', 'second'] };
    const view = { ...target, objectType: 'view' as const };
    const nested = { ...target, catalog: 'other', schema: 'other.schema', table: 'orders_%' };
    const [connection, database, schema] = objectParents(target);
    const general = await store.saveMemory({ ...objectEdit, knowledgeModelId: null, requestId: 'general' });
    assert.deepEqual(await store.list(team), []);
    assert.deepEqual(await store.list({ ...team, knowledgeModelId: 'second' }), []);
    const personalMemory = await store.saveMemory(objectEdit);
    assert.deepEqual(await store.findBindings({ ...lookup, target }), []);
    assert.deepEqual(await store.findBindings({ ...lookup, query: 'orders' }), []);
    assert.deepEqual(await store.findBindings({ ...lookup, userId: team.userId, target }), [{ knowledgeModelId: 'kb', target }]);
    assert.deepEqual(await store.list(member), []);
    await store.addObjects({ ...member, targets: [database] });
    assert.deepEqual(
        (await store.list(member)).map(row => row.target),
        [connection, database],
    );
    await assert.rejects(store.addObjects({ ...member, targets: [target, { ...view, connectionId: 'other' }] }), { code: 400 });
    assert.deepEqual(
        (await store.list(member)).map(row => row.target),
        [connection, database],
    );
    await Promise.all([store.addObjects({ ...member, targets: [target, target, view, nested] }), store.addObjects({ ...member, targets: [{ ...target, objectType: 'table' }] })]);
    assert.equal((await db.select().from(knowledgeSources)).length, 2);
    const mine = (await store.list(team)).filter(row => objectKey(row.target) === objectKey(target));
    assert.equal(mine.length, 1);
    assert.equal(mine[0].shared, true);
    assert.equal(mine[0].personal, true);
    assert.equal(mine[0].memoryCount, 2);
    const visible = await store.list(member);
    assert.equal(visible.length, 8);
    assert.ok(visible.every(row => row.shared && !row.personal && !row.hasDocument && !row.updatedAt && !row.memoryCount));
    assert.deepEqual(await store.findBindings({ ...lookup, target: view }), [{ knowledgeModelId: 'kb', target: view }]);
    assert.deepEqual(await store.findBindings({ ...lookup, query: '_%' }), [{ knowledgeModelId: 'kb', target: nested }]);
    assert.deepEqual(await store.findBindings({ ...lookup, query: 'Db.WAREHOUSE.SALES.orders', limit: 1 }).then(rows => rows.length), 1);
    assert.deepEqual(await store.findBindings({ ...lookup, knowledgeModelIds: ['second'], target }), []);
    await store.deleteMemory({ ...objectScope, id: personalMemory.id, expectedRevision: 1 });
    await store.deleteMemory({ ...objectScope, knowledgeModelId: null, id: general.id, expectedRevision: 1 });
    await store.removeObject({ ...member, target: schema });
    assert.deepEqual(
        (await store.list(member)).map(row => row.target).filter(t => !t.catalog),
        [connection, database],
    );
    assert.ok((await store.list(team)).some(row => objectKey(row.target) === objectKey(target) && row.personal && !row.shared && row.memoryCount === 0));
    await store.removeObject({ ...objectScope, personal: true });
    assert.deepEqual(await store.findBindings({ ...lookup, userId: team.userId, target }), []);
    await store.saveMemory({ ...objectEdit, requestId: 'another', text: 'Do not silently restore my removed node' });
    assert.deepEqual(await store.findBindings({ ...lookup, userId: team.userId, target }), []);
    assert.equal((await store.read(objectScope)).memories.length, 1);
    await exec("UPDATE connections SET deleted_at=now() WHERE id='conn'");
    assert.deepEqual(await store.findBindings({ ...lookup, query: 'orders' }), []);
});

test('a removed subtree preserves other bases, personal paths and source history; only the current detached version can be rebound', async t => {
    const { repo, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.objects;
    const input = { ...objectScope, contentText: 'Quarterly settlement', expectedRevision: null };
    const doc = await store.saveDocument(input);
    const second = await store.saveDocument({ ...input, knowledgeModelId: 'second', contentText: 'Other definition' });
    const note = await store.saveMemory(objectEdit);
    const writer = { ...objectScope, userId: 'admin', allowTeamWrite: true };
    const schema = objectParents(target).at(-1)!;
    const schemaDoc = await store.saveDocument({ ...input, target: schema, contentText: 'Sales schema' });
    const context = { ...personal, includePersonal: true, targets: [target, schema], knowledgeModelIds: ['kb'] };
    await store.removeObject({ ...writer, target: schema });
    await assert.rejects(store.saveDocument({ ...input, userId: 'admin', expectedRevision: doc.revision }), { code: 409 });
    await assert.rejects(store.saveDocument({ ...input, userId: 'admin', expectedRevision: null }), { code: 409 });
    assert.deepEqual(await store.readContext(context), { documents: [], memories: [note] });
    assert.deepEqual((await store.read({ ...writer, knowledgeModelId: 'second' })).document, second);
    assert.deepEqual(await store.read(writer), emptyObject);
    assert.equal((await repo.getKnowledgeSource({ ...team, id: doc.sourceId })).contentText, input.contentText);
    assert.equal((await repo.getKnowledgeSource({ ...team, id: schemaDoc.sourceId })).contentText, 'Sales schema');
    const request = { ...writer, sourceId: doc.sourceId, expectedRevision: doc.revision };
    await assert.rejects(store.relinkDocument(request), { code: 409 });
    await store.addObjects({ ...team, targets: [target] });
    assert.deepEqual(await store.read(objectScope), { document: null, memories: [note] });
    const previous = (await store.read(writer)).previousDocument!;
    assert.equal(previous.sourceId, doc.sourceId);
    assert.equal(previous.contentText, input.contentText);
    assert.equal((await store.read(writer)).document, null);
    assert.deepEqual(await store.readContext(context), { documents: [], memories: [note] });
    await repo.updateKnowledgeSource({ ...team, id: doc.sourceId, contentText: 'An edit while detached', expectedRevision: previous.revision });
    await assert.rejects(store.relinkDocument({ ...request, expectedRevision: previous.revision }), { code: 409 });
    const current = (await store.read(writer)).previousDocument!;
    assert.equal(current.contentText, 'An edit while detached');
    await assert.rejects(store.relinkDocument({ ...request, expectedRevision: current.revision, sourceId: 'ordinary' }), { code: 409 });
    const attempts = await Promise.allSettled([1, 2].map(() => store.relinkDocument({ ...request, expectedRevision: current.revision })));
    assert.equal(attempts.filter(v => v.status === 'fulfilled').length, 1);
    assert.ok(attempts.some(v => v.status === 'rejected' && v.reason.code === 409));
    const restored = (await store.read(writer)).document!;
    assert.equal(restored.sourceId, doc.sourceId);
    assert.equal(restored.contentText, current.contentText);
    assert.equal((await repo.writeback.getVersion({ ...objectScope, sourceId: doc.sourceId, revision: 1 })).contentText, input.contentText);
    await assert.rejects(repo.getKnowledgeSource({ ...team, id: doc.sourceId }));
    await assert.rejects(store.deleteDocument(request), { code: 409 });
    await store.deleteDocument({ ...request, expectedRevision: restored.revision });
    assert.deepEqual(await store.read(writer), emptyObject);
    assert.ok((await store.list(team)).some(row => objectKey(row.target) === objectKey(target) && !row.hasDocument && row.memoryCount === 1 && row.shared));
    assert.deepEqual((await store.read(objectScope)).memories, [note]);
    assert.deepEqual((await store.read({ ...writer, knowledgeModelId: 'second' })).document, second);
});

test('team object rules require explicit write access, are deduplicated across authors and never change personal visibility', async t => {
    const { repo, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.objects;
    const member = { ...objectScope, userId: 'member' };
    const publish = { ...objectEdit, visibility: 'team' as const, origin: 'manual' as const, requestId: 'team' };
    const authorized = { ...publish, allowTeamWrite: true };
    const privateNote = await store.saveMemory(objectEdit);
    await assert.rejects(store.saveMemory(publish), { code: 403 });
    const teamNote = await store.saveMemory(authorized);
    assert.notEqual(teamNote.id, privateNote.id);
    assert.equal(teamNote.canEdit, true);
    const duplicate = await store.saveMemory({ ...authorized, userId: 'editor' });
    assert.equal(duplicate.id, teamNote.id);
    const tableSummary = async (userId: string, includeTeam = true) =>
        (await store.list({ ...team, userId, includeTeam })).find(row => objectKey(row.target) === objectKey(target))!;
    assert.equal((await tableSummary('member')).memoryCount, 1);
    assert.equal((await tableSummary('member', false)).memoryCount, 0);
    assert.equal((await tableSummary('member', false)).updatedAt, null);
    assert.equal((await tableSummary('author')).memoryCount, 2);
    assert.equal((await tableSummary('author', false)).memoryCount, 1);
    assert.deepEqual((await store.read(member)).memories, [{ ...teamNote, canEdit: false }]);
    assert.deepEqual(await store.read({ ...member, includeTeam: false }), emptyObject);
    assert.deepEqual(await store.read({ ...member, knowledgeModelId: 'second' }), emptyObject);
    assert.deepEqual(await store.read({ ...member, knowledgeModelId: null }), emptyObject);
    const context = { ...member, targets: [target], knowledgeModelIds: ['kb'], includePersonal: false, includeTeam: true };
    assert.deepEqual((await store.readContext(context)).memories, [{ ...teamNote, canEdit: false }]);
    assert.deepEqual((await store.readContext({ ...context, includeTeam: false })).memories, []);
    const remove = { ...member, id: teamNote.id, expectedRevision: teamNote.revision, visibility: 'team' as const };
    await assert.rejects(store.deleteMemory(remove), { code: 403 });
    assert.equal(await store.deleteMemory({ ...remove, visibility: 'personal' }), false);
    const wide = await store.saveMemory({ ...authorized, knowledgeModelId: null, requestId: 'general' });
    assert.deepEqual((await store.readContext({ ...context, knowledgeModelIds: [] })).memories, [{ ...wide, canEdit: false }]);
    await store.removeObject(member);
    assert.deepEqual((await store.readContext(context)).memories, [{ ...wide, canEdit: false }]);
    assert.deepEqual(
        (await store.read(member)).memories.map(v => v.id),
        [wide.id, teamNote.id],
    );
    await store.addObjects({ ...team, targets: [target] });
    assert.equal(await store.deleteMemory({ ...remove, allowTeamWrite: true }), true);
    assert.deepEqual(
        (await store.read(objectScope)).memories.map(v => v.id),
        [wide.id, privateNote.id],
    );
    const edit = { ...authorized, userId: 'editor', id: wide.id, expectedRevision: wide.revision, previousKnowledgeModelId: null, requestId: 'restrict' };
    await assert.rejects(store.saveMemory({ ...edit, allowTeamWrite: false }), { code: 403 });
    await assert.rejects(store.saveMemory({ ...edit, visibility: 'personal' }), { code: 404 });
    const restricted = await store.saveMemory(edit);
    assert.equal(restricted.visibility, 'team');
    assert.deepEqual((await store.readContext({ ...context, knowledgeModelIds: [] })).memories, []);
    assert.deepEqual((await store.readContext(context)).memories, [{ ...restricted, canEdit: false }]);
    await assert.rejects(store.saveMemory({ ...edit, previousKnowledgeModelId: 'kb', requestId: 'stale' }), { code: 409 });
    const widened = await store.saveMemory({ ...edit, previousKnowledgeModelId: 'kb', knowledgeModelId: null, expectedRevision: restricted.revision, requestId: 'widen' });
    assert.deepEqual((await store.readContext({ ...context, knowledgeModelIds: [] })).memories, [{ ...widened, canEdit: false }]);
});

test('0096 backfills only unambiguous paths and preserves legacy connection and object records across retries', async t => {
    const sqlFile = (provider: string) => readFile(new URL('../../src/' + provider + '/migrations/0096_knowledge_dictionary.sql', import.meta.url), 'utf8');
    assert.equal(await sqlFile('postgres'), await sqlFile('pglite'));
    const { repo, memory, db, migrateUntil, migrate, exec } = await fixture(t);
    await migrateUntil('knowledge_object_bindings');
    await exec(seed);
    await memory.save(create);
    await memory.save(publish);
    await exec(`
        INSERT INTO knowledge_sources (id,organization_id,knowledge_model_id,connection_id,file_name,format,content_text,byte_size,object_target,current_revision)
        VALUES ('old','org','kb','conn','legacy.md','markdown','Old',3,'{"database":"warehouse","schema":"sales","table":"orders"}',1);
        INSERT INTO knowledge_object_memories(id,organization_id,user_id,knowledge_model_id,connection_id,object_target,content_text,rule_hash,origin,revision,updated_at)
        VALUES ('mine','org','author','kb','conn','{"database":"warehouse","schema":"sales","table":"drafts"}','Mine','d','chat',2,'2025-01-10T00:00:00Z'),
               ('unassigned','org','author',NULL,'conn','{"database":"warehouse","schema":null,"table":"other"}','General','g','manual',3,'2025-02-20T00:00:00Z');
        CREATE TABLE knowledge_object_bindings (sentinel integer)`);
    await assert.rejects(migrate(), /knowledge_object_bindings/);
    await exec('DROP TABLE knowledge_object_bindings');
    await migrate();
    await migrate();
    const index = await repo.objects.list(team);
    assert.equal(index.length, 5);
    assert.equal((await repo.objects.list({ ...team, userId: 'member' })).length, 4);
    assert.deepEqual(await repo.objects.list({ ...team, knowledgeModelId: 'second' }), []);
    assert.deepEqual(
        index.map(v => objectKind(v.target)),
        ['connection', 'database', 'schema', 'table', 'table'],
    );
    assert.equal(index[0].memoryCount, 2);
    assert.equal((await repo.objects.read(objectScope)).document?.sourceId, 'old');
    const mine = await repo.objects.read({ ...objectScope, target: { ...target, table: 'drafts' } });
    assert.deepEqual(
        mine.memories.map(v => [v.visibility, v.origin, v.updatedAt, v.revision]),
        [['personal', 'chat', '2025-01-10T00:00:00.000Z', 2]],
    );
    assert.equal((await repo.objects.read({ ...objectScope, target: { ...target, schema: null, table: 'other' }, knowledgeModelId: null })).memories[0].text, 'General');
    assert.equal((await memory.read(personal))?.contentText, create.contentText);
    assert.equal((await memory.read(team))?.contentText, publish.contentText);
    assert.equal((await db.execute(sql`SELECT COUNT(*)::int AS total FROM knowledge_object_bindings`)).rows[0]?.total, 8);
});

test('creating a knowledge base or attaching a source commits its first shared object and parents atomically', async t => {
    const { repo, db, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    const initialObject = { userId: personal.userId, target };
    const create = { organizationId: 'org', name: 'From table', connectionIds: ['conn'], initialObject };
    const attach = { ...team, connectionId: 'unbound', initialObject: { ...initialObject, target: { ...target, connectionId: 'unbound' } } };
    const counts = async () =>
        (
            await db.execute(sql`SELECT
        (SELECT count(*)::int FROM knowledge_models) AS models,
        (SELECT count(*)::int FROM knowledge_model_sources) AS links,
        (SELECT count(*)::int FROM knowledge_sources) AS docs,
        (SELECT count(*)::int FROM knowledge_object_bindings) AS bindings`)
        ).rows[0];
    const before = await counts();
    await assert.rejects(repo.createModel({ ...create, connectionIds: ['other'] }), { code: 404 });
    await assert.rejects(repo.addDataSource({ ...attach, initialObject }), { code: 400 });
    assert.deepEqual(await counts(), before);
    // Fail the final statement after model/source and RULES.md writes.
    await exec("ALTER TABLE knowledge_object_bindings ADD CONSTRAINT block_initial CHECK (object_target->>'table' IS NULL)");
    await assert.rejects(repo.createModel(create), /knowledge_object_bindings/);
    await assert.rejects(repo.addDataSource(attach), /knowledge_object_bindings/);
    assert.deepEqual(await counts(), before);
    await exec('ALTER TABLE knowledge_object_bindings DROP CONSTRAINT block_initial');
    const model = await repo.createModel(create);
    const linked = await repo.addDataSource(attach);
    assert.equal(linked.id, team.knowledgeModelId);
    assert.ok(linked.dataSources.some(s => s.connectionId === attach.connectionId));
    await repo.addDataSource(attach);
    const created = await repo.objects.list({ ...team, knowledgeModelId: model.id, userId: 'member' });
    const added = await repo.objects.list({ ...team, connectionId: attach.connectionId, userId: 'member' });
    assert.deepEqual(
        created.map(row => row.target),
        [...objectParents(target), target],
    );
    assert.deepEqual(
        added.map(row => row.target),
        [...objectParents(attach.initialObject.target), attach.initialObject.target],
    );
    assert.ok([...created, ...added].every(row => row.shared && !row.personal && !row.hasDocument && !row.memoryCount));
    assert.deepEqual(await counts(), { models: 3, links: 5, docs: 3, bindings: 8 });
});

const capture = {
    ...personal,
    sourceKey: 'work:first',
    origin: 'chat' as const,
    kind: 'business' as const,
    impact: 'result' as const,
    target: { connectionId: 'conn', database: 'main', schema: null, table: 'rankings' },
    knowledgeModelId: null,
    text: 'Count each story only once.',
};

test('private candidates migrate from 0096, replay safely, keep edits, enforce live sources and isolate organization and owner', async t => {
    const { repo, exec, migrateUntil, migrate } = await fixture(t);
    const sqlFile = (provider: string) => readFile(new URL('../../src/' + provider + '/migrations/0097_knowledge_candidates.sql', import.meta.url), 'utf8');
    assert.equal(await sqlFile('postgres'), await sqlFile('pglite'));
    await migrateUntil('knowledge_learning_candidates');
    await exec(seed + 'CREATE TABLE knowledge_candidate_sources (sentinel integer)');
    await repo.memory.save(create);
    await assert.rejects(migrate(), /CREATE TABLE knowledge_candidate_sources/);
    await exec('DROP TABLE knowledge_candidate_sources');
    await migrate();
    const store = repo.candidates;
    const [a, b] = await Promise.all([store.capture(capture), store.capture(capture)]);
    assert.equal(a.id, b.id);
    assert.equal(a.scope, 'unassigned');
    assert.equal((await store.list(personal)).length, 1);
    assert.equal(await store.get({ ...personal, userId: 'other', id: a.id }), null);
    assert.deepEqual(await store.list({ ...personal, organizationId: 'other', sourceKeys: a.sourceKeys }), []);
    await assert.rejects(store.update({ ...personal, userId: 'other', id: a.id, action: 'ignore', expectedRevision: 1 }), { code: 404 });
    const edited = await store.update({ ...personal, id: a.id, action: 'edit', text: 'Use story_id.', expectedRevision: 1 });
    const again = await store.capture({ ...capture, sourceKey: 'work:next' });
    assert.equal(again.text, edited.text);
    assert.deepEqual(again.sourceKeys, ['work:first', 'work:next']);
    const copy = await store.capture({ ...capture, text: edited.text, sourceKey: 'work:copy' });
    assert.equal(copy.id, edited.id);
    await assert.rejects(store.update({ ...personal, id: a.id, action: 'ignore', expectedRevision: 1 }), { code: 409 });
    assert.deepEqual(
        (await store.list({ ...personal, sourceKeys: ['work:next'] })).map(r => r.id),
        [a.id],
    );
    await migrate();
    assert.deepEqual(await repo.candidates.get({ ...personal, id: a.id }), copy);
    assert.equal((await repo.memory.read(personal))?.contentText, create.contentText);
    assert.deepEqual((await repo.objects.read({ ...team, target: capture.target })).memories, []);
    await exec("UPDATE connections SET deleted_at = now() WHERE id = 'conn'");
    assert.equal(await store.get({ ...personal, id: a.id }), null);
    assert.deepEqual(await store.list(personal), []);
});

test('one SQL handoff can correct the same metric on different objects and bases without conflating their candidates', async t => {
    const { repo, exec, migrate } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.candidates;
    const input = { ...capture, ...team, sourceKey: 'handoff:shared-response', origin: 'sql' as const, text: 'COUNT(DISTINCT user_id)' };
    const changes = [
        input,
        { ...input, target: { ...input.target, table: 'comments' } },
        { ...input, knowledgeModelId: 'second' },
        { ...input, connectionId: 'other', target: { ...input.target, connectionId: 'other' } },
    ];
    const rows = await Promise.all(changes.map(change => store.capture(change)));
    assert.equal(new Set(rows.map(row => row.id)).size, changes.length);
    for (const [index, change] of changes.entries()) {
        const replay = await store.capture(change);
        assert.equal(replay.id, rows[index].id);
        assert.equal(replay.target?.connectionId, change.connectionId);
        assert.equal(replay.target?.table, change.target.table);
        assert.equal(replay.knowledgeModelId, change.knowledgeModelId);
        assert.deepEqual(replay.sourceKeys, [input.sourceKey]);
    }
});

test('candidate association creates only a private path, keeps source keys and never widens scope on unlink or guest transfer', async t => {
    const { repo, db, exec, migrate } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.candidates;
    const input = { ...capture, origin: 'sql' as const, sourceKey: 'handoff:message' };
    const item = await store.capture(input);
    assert.equal((await store.capture(input)).id, item.id);
    const second = await store.capture({ ...input, text: 'Exclude jobs.' });
    assert.notEqual(second.id, item.id);
    assert.equal((await store.list({ ...personal, sourceKeys: [input.sourceKey] })).length, 2);
    assert.deepEqual(await repo.objects.list(team), []);
    const linked = await store.update({ ...team, id: item.id, expectedRevision: 1, action: 'associate' });
    assert.equal(linked.scope, 'model');
    assert.equal(linked.sourceModelId, null);
    const unselected = await store.capture({ ...capture, sourceKey: 'work:another-correction' });
    const merged = await store.update({ ...team, id: unselected.id, expectedRevision: 1, action: 'associate' });
    assert.equal(merged.id, item.id);
    assert.deepEqual(merged.sourceKeys, [input.sourceKey, 'work:another-correction']);
    assert.equal((await store.capture({ ...capture, sourceKey: 'work:another-correction' })).id, item.id);
    assert.ok((await repo.objects.list(team)).some(r => r.target.table === 'rankings' && r.personal && !r.shared));
    assert.deepEqual(await repo.objects.list({ ...team, userId: 'other' }), []);
    assert.deepEqual(
        (await store.list({ ...personal, target: capture.target, knowledgeModelId: 'second' })).map(r => r.id),
        [second.id],
    );
    const universal = await store.capture({ ...capture, sourceKey: 'sql:common', kind: 'object', impact: 'risk', text: 'Always filter by partition.' });
    const move = (targetOrganizationId: string, anonymousUserId: string, newUserId: string) =>
        db.transaction(tx => connectionsAnonymousOwnershipMigration.migrate(tx, { sourceOrganizationId: 'org', targetOrganizationId, anonymousUserId, newUserId }));
    assert.equal((await move('org', 'author', 'member')).counts.candidatesMoved, 3);
    const member = { ...personal, userId: 'member' };
    assert.equal(await store.get({ ...personal, id: item.id }), null);
    assert.equal((await store.get({ ...member, id: item.id }))?.scope, 'model');
    await exec("DELETE FROM knowledge_model_sources WHERE connection_id = 'conn' AND knowledge_model_id = 'kb'");
    assert.equal(await store.get({ ...member, id: item.id }), null);
    await exec("INSERT INTO organizations (id,name,owner_user_id) VALUES ('dest','Dest','author')");
    assert.equal((await move('dest', 'member', 'upgraded')).counts.candidatesMoved, 2);
    const upgraded = { organizationId: 'dest', userId: 'upgraded' };
    assert.equal(await store.get({ ...upgraded, id: item.id }), null);
    assert.equal((await store.get({ ...upgraded, id: universal.id }))?.scope, 'object');
    await store.update({ ...upgraded, id: second.id, expectedRevision: 1, action: 'ignore' });
    assert.deepEqual(
        (await store.list(upgraded)).map(r => r.id),
        [universal.id],
    );
});

test('candidate reminders are scoped to the full target and the analysis, with once-only choices, stale checks, skip cooldown and mute', async t => {
    const { repo, migrate, exec } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.candidates;
    const filter = { ...team, targets: [capture.target] };
    const scoped = await store.capture({ ...capture, ...team });
    const hint = await store.capture({ ...capture, ...team, kind: 'object', sourceKey: 'work:hint', impact: 'hint', text: 'Article links use story_id.' });
    const unassigned = await store.capture({ ...capture, sourceKey: 'work:unassigned' });
    assert.equal(hint.sourceModelId, team.knowledgeModelId);
    assert.equal(hint.knowledgeModelId, null);
    assert.deepEqual(
        (await store.match(filter)).map(r => r.id),
        [scoped.id, hint.id],
    );
    for (const knowledgeModelId of [null, 'second']) {
        assert.deepEqual(
            (await store.match({ ...filter, knowledgeModelId })).map(r => r.id),
            [hint.id],
        );
    }
    assert.deepEqual(await store.match({ ...filter, userId: 'other' }), []);
    for (const target of [
        { ...capture.target, connectionId: 'other' },
        { ...capture.target, schema: 'main' },
        { ...capture.target, table: 'Rankings' },
        { ...capture.target, database: 'other' },
    ]) {
        assert.deepEqual(await store.match({ ...filter, targets: [target] }), []);
    }
    const current = { ...team, workId: 'work', analysisId: 'one', id: scoped.id, expectedRevision: scoped.revision };
    assert.equal(await store.offer({ ...current, id: unassigned.id }), null);
    assert.equal((await store.offer(current))?.choice, 'pending');
    assert.equal(await store.offer({ ...current, id: hint.id }), null);
    assert.equal(await store.decision({ ...current, knowledgeModelId: 'second' }), null);
    assert.equal(await store.decision({ ...current, workId: 'different' }), null);
    assert.equal(await store.choose({ ...current, choice: 'use', userId: 'other' }), null);
    assert.equal(await store.choose({ ...current, choice: 'use', knowledgeModelId: null }), null);
    assert.equal(await store.choose({ ...current, choice: 'use', expectedRevision: 2 }), null);
    const races = await Promise.all([store.choose({ ...current, choice: 'use' }), store.choose({ ...current, choice: 'use' })]);
    assert.deepEqual(
        races.filter(Boolean).map(r => r?.choice),
        ['use'],
    );
    assert.equal((await store.decision(current))?.choice, 'use');
    assert.equal(await store.decision({ ...current, analysisId: 'next' }), null);
    for (const analysisId of ['two', 'three']) {
        assert.equal((await store.offer({ ...current, analysisId }))?.choice, 'pending');
        assert.equal((await store.choose({ ...current, analysisId, choice: 'skip' }))?.choice, 'skip');
    }
    assert.deepEqual(
        (await store.match(filter)).map(r => r.id),
        [hint.id],
    );
    await exec("UPDATE knowledge_learning_candidates SET remind_after=now()-interval '1 second'");
    assert.equal((await store.match(filter)).length, 2);
    const last = { ...current, analysisId: 'last' };
    await store.offer(last);
    assert.equal((await store.choose({ ...last, choice: 'mute' }))?.choice, 'mute');
    assert.deepEqual(
        (await store.match(filter)).map(r => r.id),
        [hint.id],
    );
    assert.ok((await store.list(team)).some(row => row.id === scoped.id && row.muted));
    const stale = { ...current, id: hint.id, analysisId: 'stale' };
    await store.offer(stale);
    await store.update({ ...stale, action: 'edit', text: 'A newer hint.' });
    assert.equal(await store.choose({ ...stale, choice: 'use' }), null);
    const expired = { ...stale, analysisId: 'expired', expectedRevision: 2 };
    await store.offer(expired);
    await exec("UPDATE knowledge_candidate_decisions SET created_at=now()-interval '2 days'");
    assert.equal(await store.choose({ ...expired, choice: 'use' }), null);
    const revoked = { ...expired, analysisId: 'revoked' };
    await store.offer(revoked);
    await exec("UPDATE connections SET deleted_at=now() WHERE id='conn'");
    assert.equal(await store.choose({ ...revoked, choice: 'use' }), null);
    assert.equal(await store.decision(revoked), null);
});

test('candidate document receipt commits atomically, rolls back on failure and can be replayed without invoking the writer', async t => {
    const { repo, migrate, exec, db } = await fixture(t);
    await migrate();
    await exec(seed);
    const store = repo.candidates;
    const candidate = await store.capture({ ...capture, ...team });
    const request = { ...personal, id: candidate.id, expectedRevision: candidate.revision, requestId: 'save', fingerprint: 'preview' };
    await assert.rejects(
        db.transaction(tx =>
            commitCandidateDocument(tx, request, async () => {
                await tx.execute(sql`UPDATE knowledge_sources SET content_text='bad' WHERE id='ordinary'`);
                throw new Error('Draft stale');
            }),
        ),
        /Draft stale/,
    );
    assert.equal((await db.execute(sql`SELECT content_text FROM knowledge_sources WHERE id='ordinary'`)).rows[0].content_text, 'Ordinary');
    assert.equal((await store.get(request))?.status, 'pending');
    const receipt = { knowledgeModelId: 'second', sourceId: 'doc', revision: 3 };
    let writes = 0;
    const confirm = (fingerprint: string) =>
        db.transaction(tx =>
            commitCandidateDocument(tx, { ...request, fingerprint }, async item => {
                assert.equal(item.id, candidate.id);
                writes++;
                return receipt;
            }),
        );
    assert.deepEqual(await Promise.all([confirm('preview'), confirm('preview')]), [receipt, receipt]);
    assert.equal(writes, 1);
    await assert.rejects(confirm('changed'), { code: 409 });
    assert.equal((await store.get(request))?.status, 'documented');
    assert.deepEqual(await store.list(personal), []);
    assert.deepEqual(await store.match({ ...team, targets: [capture.target] }), []);
});

test('candidate preferences need confirmation, replace a setting per user and can be proposed again after deletion', async t => {
    const { repo, migrate } = await fixture(t);
    await migrate();
    const store = repo.candidates;
    const owner = { organizationId: 'org', userId: 'author' };
    const query = { ...owner, preferences: true };
    const input = { ...capture, kind: 'preference' as const, origin: 'chat' as const, connectionId: null, target: null, preferenceKey: 'timeRange', text: '7 days' };
    const first = await store.capture(input);
    assert.deepEqual(await store.appliedPreferences(owner), []);
    assert.deepEqual(await store.list(query), [first]);
    assert.deepEqual(await store.list({ ...query, userId: 'other' }), []);
    assert.deepEqual(await store.list(owner), []);
    assert.deepEqual(await store.list({ ...owner, sourceKeys: [input.sourceKey] }), [first]);
    await assert.rejects(store.update({ ...owner, id: first.id, expectedRevision: 1, action: 'associate', knowledgeModelId: 'arbitrary' }), { code: 400 });
    const applied = await store.update({ ...owner, id: first.id, expectedRevision: 1, action: 'apply' });
    assert.equal(applied.status, 'applied');
    assert.deepEqual(await store.appliedPreferences(owner), [{ key: 'timeRange', text: '7 days' }]);
    assert.deepEqual(await store.appliedPreferences({ ...owner, userId: 'other' }), []);
    const edit = await store.update({ ...owner, id: first.id, expectedRevision: 2, action: 'edit', text: '14 days' });
    assert.equal(edit.status, 'applied');
    assert.deepEqual(await store.appliedPreferences(owner), [{ key: 'timeRange', text: '14 days' }]);
    const next = await store.capture({ ...input, sourceKey: 'work:second', text: '30 days' });
    assert.deepEqual(
        (await store.list(query)).filter(r => r.status === 'applied').map(r => r.text),
        ['14 days'],
    );
    const replacement = await store.update({ ...owner, id: next.id, expectedRevision: 1, action: 'apply' });
    assert.deepEqual(await store.list(query), [replacement]);
    assert.deepEqual(await store.appliedPreferences(owner), [{ key: 'timeRange', text: '30 days' }]);
    await store.update({ ...owner, id: next.id, expectedRevision: 2, action: 'remove' });
    assert.deepEqual(await store.list(query), []);
    assert.deepEqual(await store.appliedPreferences(owner), []);
    assert.equal((await store.get({ ...owner, id: next.id }))?.text, '');
    assert.equal((await store.capture({ ...input, sourceKey: 'work:second', text: '30 days' })).status, 'ignored');
    assert.equal((await store.capture({ ...input, sourceKey: 'work:third', text: '30 days' })).status, 'pending');
});

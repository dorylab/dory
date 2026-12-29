import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import type { PostgresDBClient } from '@dory/shared';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { Pool } from 'pg';

import { runPgliteMigrations } from '../../src/pglite/run-migrations';
import { PostgresKnowledgeRepository } from '../../src/postgres/impl/knowledge';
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
    return { db, repo, memory: repo.memory, migrate, exec, migrationsFolder };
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
    const { db, memory, exec, migrationsFolder, migrate } = await fixture(t);
    const migrations = readMigrationFiles({ migrationsFolder });
    const index = migrations.findIndex(m => m.sql.some(s => s.includes('CREATE TABLE knowledge_memories')));
    assert.ok(index > 0);
    const journal = process.env.DORY_MEMORY_TEST_POSTGRES_URL ? '__drizzle_migrations' : 'drizzle_migrations';
    await exec(`CREATE SCHEMA drizzle; CREATE TABLE drizzle.${journal} (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)`);
    for (const m of migrations.slice(0, index)) {
        await exec(m.sql.join('\n'));
        await db.execute(sql`INSERT INTO drizzle.${sql.identifier(journal)}(hash,created_at) VALUES (${m.hash},${m.folderMillis})`);
    }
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
        { ...row, id: 'b', queryId: 'second', extraJson: { ...extraJson, statementCount: 1 } },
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
    assert.deepEqual(first.rows, [{ sessionId: 'second', setIndex: 0, sql: 'SELECT 1', database: 'db', dialect: 'sqlite', createdAt: row.createdAt }]);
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

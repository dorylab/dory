import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PostgresDBClient } from '@dory/shared';
import { PGlite } from '@electric-sql/pglite';
import { sql } from 'drizzle-orm';
import { PGlite as Pg17 } from 'pglite-pg17';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/pglite';

import { migratePgliteDB } from '../../src/pglite/migrate-pglite';
import migrations from '../../src/pglite/migrations.json';
import { runPgliteMigrations } from '../../src/pglite/run-migrations';
import { getPgliteClient, resetPgliteClient } from '../../src/postgres/client/pglite';
import { PostgresArtifactsRepository } from '../../src/postgres/impl/artifacts';
import { PostgresUserExtensionsRepository, USER_EXTENSION_LIMIT } from '../../src/postgres/impl/user-extensions';
import { artifacts, connections, reportWorkingDrafts, savedQueries, user, workDocuments } from '../../src/postgres/schemas';

const migrationsFolder = new URL('../../src/pglite/migrations', import.meta.url).pathname;

test('the startup migration bundle includes every journaled SQL migration', () => {
    assert.deepEqual(migrations, readMigrationFiles({ migrationsFolder }), 'Run yarn workspace web pglite:migrate:bundle after changing migrations.');
});

test('personal extensions use the same migration on both DBs and isolate owners, kinds and concurrent quotas', async () => {
    const pg = new URL('../../src/postgres/migrations/0081_user_extensions.sql', import.meta.url);
    const lite = new URL('../../src/pglite/migrations/0081_user_extensions.sql', import.meta.url);
    assert.equal(await readFile(pg, 'utf8'), await readFile(lite, 'utf8'));

    const client = await PGlite.create();
    try {
        const db = drizzle({ client });
        await runPgliteMigrations(db);
        const repo = new PostgresUserExtensionsRepository(db as unknown as PostgresDBClient);
        const draft = { name: 'Review', description: '', value: '# Review\n' };
        const skill = await repo.create('owner', 'skill', draft);
        assert.ok(skill);
        assert.deepEqual(skill, { ...draft, id: skill.id, enabled: false });
        assert.deepEqual(await repo.list('different-owner', 'skill'), []);
        assert.equal(await repo.get('owner', 'mcp', skill.id), null);
        assert.equal(await repo.get('different-owner', 'skill', skill.id), null);
        assert.equal(await repo.setEnabled('different-owner', 'skill', skill.id, true), null);
        assert.equal(await repo.remove('different-owner', 'skill', skill.id), false);
        const { value, ...summary } = skill;
        assert.deepEqual(await repo.setEnabled('owner', 'skill', skill.id, true), { ...summary, enabled: true });
        assert.equal((await repo.get('owner', 'skill', skill.id))?.value, value);

        const mcp = await repo.create('owner', 'mcp', { ...draft, value: 'https://example.com/mcp' });
        assert.equal(mcp?.enabled, false);
        for (const value of ['https://user:pass@example.com/mcp', 'https://example.com/mcp?secret=test', 'https://example.com/mcp#secret', 'http://example.com/mcp']) {
            await assert.rejects(repo.create('owner', 'mcp', { ...draft, value }));
        }
        const attempts = await Promise.all(Array.from({ length: USER_EXTENSION_LIMIT + 4 }, () => repo.create('owner', 'skill', draft)));
        assert.equal(attempts.filter(Boolean).length, USER_EXTENSION_LIMIT - 1);
        assert.equal((await repo.list('owner', 'skill')).length, USER_EXTENSION_LIMIT);
        assert.deepEqual(await repo.list('owner', 'mcp'), [mcp]);
        assert.ok(await repo.create('different-owner', 'skill', draft));
        assert.equal(await repo.remove('owner', 'skill', skill.id), true);
        assert.equal(await repo.remove('owner', 'skill', skill.id), false);
        assert.ok(await repo.create('owner', 'skill', draft));
    } finally {
        await client.close();
    }
});

test('the real PGlite startup upgrades an existing workspace without losing reports, drafts or artifacts', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-bundle-upgrade-'));
    const previousPath = process.env.PGLITE_DB_PATH;
    const dataDir = path.join(directory, 'database');
    process.env.PGLITE_DB_PATH = dataDir;
    const legacy = new Pg17(dataDir);
    let legacyClosed = false;
    try {
        const upgradeIndex = migrations.findIndex(migration => migration.sql.some(statement => statement.includes('ADD COLUMN "visibility"')));
        assert.ok(upgradeIndex > 0);
        await legacy.exec('CREATE SCHEMA drizzle; CREATE TABLE drizzle.drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);');
        for (const migration of migrations.slice(0, upgradeIndex)) {
            await legacy.exec(migration.sql.join('\n'));
            await legacy.query('INSERT INTO drizzle.drizzle_migrations (hash, created_at) VALUES ($1, $2)', [migration.hash, migration.folderMillis]);
        }
        await legacy.exec(`
            INSERT INTO "user" (id, name, email, email_verified) VALUES ('owner', 'Owner', 'owner@example.test', true);
            INSERT INTO organizations (id, name, owner_user_id) VALUES ('org', 'Legacy workspace', 'owner');
            INSERT INTO members (id, organization_id, user_id, role) VALUES ('org-owner', 'org', 'owner', 'owner');
            INSERT INTO connections (id, organization_id, engine, type, name, path, updated_at)
            VALUES ('conn', 'org', 'sqlite', 'sqlite', 'Local', '/fixture/demo.sqlite', now());
            INSERT INTO saved_queries (id, organization_id, user_id, connection_id, title, sql_text)
            VALUES ('query', 'org', 'owner', 'conn', 'Saved SQL', 'select 42');
            INSERT INTO work_documents (id, organization_id, user_id, creation_key, title, scope, content)
            VALUES ('report', 'org', 'owner', 'legacy', 'Original report', '{}', '{"markdown":"Original content","visuals":[],"evidence":[]}');
            INSERT INTO report_working_drafts (document_id, organization_id, user_id, base_revision, expected_report_revision, state)
            VALUES ('report', 'org', 'owner', 1, 1, '{"tabs":[{"sql":"select 42"}]}');
            INSERT INTO artifacts (id, organization_id, type, title, resource_id, created_by_actor_type)
            VALUES ('artifact', 'org', 'result_set', 'Original result', 'result', 'user');
        `);
        await legacy.close();
        legacyClosed = true;

        await migratePgliteDB();
        const db = await getPgliteClient();
        assert.equal((await readFile(path.join(dataDir, 'PG_VERSION'), 'utf8')).trim(), '19');
        const archived = (await readdir(directory)).find(name => name.startsWith('database.pg17-backup-'));
        assert.ok(archived);
        assert.equal((await readFile(path.join(directory, archived, 'PG_VERSION'), 'utf8')).trim(), '17');
        assert.equal((await db.select().from(user))[0]?.email, 'owner@example.test');
        assert.equal((await db.select().from(connections))[0]?.path, '/fixture/demo.sqlite');
        assert.equal((await db.select().from(savedQueries))[0]?.sqlText, 'select 42');
        const catalog = new PostgresArtifactsRepository();
        await catalog.init(db);
        assert.equal((await catalog.get({ organizationId: 'org', userId: 'owner', artifactId: 'artifact' })).title, 'Original result');
        const [before] = await db.select().from(reportWorkingDrafts).limit(1);
        assert.ok(before?.id.startsWith('draft_'));
        assert.deepEqual(before.state, { tabs: [{ sql: 'select 42' }] });
        assert.equal((await db.select().from(workDocuments).limit(1))[0]?.title, 'Original report');
        assert.equal((await db.select().from(artifacts).limit(1))[0]?.visibility, 'catalog');
        await migratePgliteDB();
        assert.equal((await db.select().from(reportWorkingDrafts).limit(1))[0]?.id, before.id, 'restarting does not recreate the draft');
    } finally {
        if (!legacyClosed) await legacy.close();
        await resetPgliteClient();
        if (previousPath === undefined) delete process.env.PGLITE_DB_PATH;
        else process.env.PGLITE_DB_PATH = previousPath;
        await rm(directory, { recursive: true, force: true });
    }
});

test('a failed writeback upgrade keeps the original workspace and retries a single baseline in place', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-writeback-upgrade-'));
    const previousPath = process.env.PGLITE_DB_PATH;
    const dataDir = path.join(directory, 'database');
    process.env.PGLITE_DB_PATH = dataDir;
    try {
        const upgradeIndex = migrations.findIndex(migration => migration.sql.some(statement => statement.includes('CREATE TABLE knowledge_source_versions')));
        assert.ok(upgradeIndex > 0);
        const legacy = await PGlite.create(dataDir);
        try {
            await legacy.exec('CREATE SCHEMA drizzle; CREATE TABLE drizzle.drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);');
            for (const migration of migrations.slice(0, upgradeIndex)) {
                await legacy.exec(migration.sql.join('\n'));
                await legacy.query('INSERT INTO drizzle.drizzle_migrations (hash, created_at) VALUES ($1, $2)', [migration.hash, migration.folderMillis]);
            }
            await legacy.exec(`
                INSERT INTO knowledge_models(id,organization_id,name) VALUES ('kb','org','Original');
                INSERT INTO knowledge_sources(id,organization_id,knowledge_model_id,file_name,format,content_text,byte_size)
                    VALUES ('doc','org','kb','Test.md','markdown','original',8);
                CREATE TABLE knowledge_source_versions (sentinel integer);
            `);
        } finally {
            await legacy.close();
        }

        await assert.rejects(migratePgliteDB(), /CREATE TABLE knowledge_source_versions/);
        assert.equal(
            (await readdir(directory)).some(name => name.includes('.broken-')),
            false,
        );
        const db = await getPgliteClient();
        assert.equal((await db.execute(sql`SELECT content_text FROM knowledge_sources WHERE id='doc'`)).rows[0]?.content_text, 'original');
        await db.execute(sql`DROP TABLE knowledge_source_versions`);
        await db.execute(sql`CREATE TABLE knowledge_memory_versions (sentinel integer)`);
        await assert.rejects(migratePgliteDB(), /CREATE TABLE knowledge_memory_versions/);
        assert.equal(
            (await readdir(directory)).some(name => name.includes('.broken-')),
            false,
        );
        assert.equal((await db.execute(sql`SELECT to_regclass('knowledge_memories') AS name`)).rows[0]?.name, null);
        await db.execute(sql`DROP TABLE knowledge_memory_versions`);
        await db.execute(sql`CREATE TABLE knowledge_candidate_sources (sentinel integer)`);
        await assert.rejects(migratePgliteDB(), /CREATE TABLE knowledge_candidate_sources/);
        assert.equal(
            (await readdir(directory)).some(name => name.includes('.broken-')),
            false,
        );
        assert.equal((await db.execute(sql`SELECT to_regclass('knowledge_learning_candidates') AS name`)).rows[0]?.name, null);
        await db.execute(sql`DROP TABLE knowledge_candidate_sources`);
        await migratePgliteDB();
        await migratePgliteDB();
        assert.deepEqual((await db.execute(sql`SELECT content_text,revision FROM knowledge_source_versions WHERE source_id='doc'`)).rows, [
            { content_text: 'original', revision: 1 },
        ]);
    } finally {
        await resetPgliteClient();
        if (previousPath === undefined) delete process.env.PGLITE_DB_PATH;
        else process.env.PGLITE_DB_PATH = previousPath;
        await rm(directory, { recursive: true, force: true });
    }
});

test('a failed privacy upgrade leaves the workspace intact and retries the purge on restart', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-privacy-upgrade-'));
    const previousPath = process.env.PGLITE_DB_PATH;
    const dataDir = path.join(directory, 'database');
    process.env.PGLITE_DB_PATH = dataDir;
    try {
        const upgrade = migrations.findIndex(m => m.sql.some(statement => statement.includes('CREATE FUNCTION dory_ai_trace_privacy')));
        assert.ok(upgrade > 0);
        const legacy = await PGlite.create(dataDir);
        try {
            await legacy.exec('CREATE SCHEMA drizzle; CREATE TABLE drizzle.drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);');
            for (const migration of migrations.slice(0, upgrade)) {
                await legacy.exec(migration.sql.join('\n'));
                await legacy.query('INSERT INTO drizzle.drizzle_migrations (hash, created_at) VALUES ($1, $2)', [migration.hash, migration.folderMillis]);
            }
            await legacy.exec(`
                INSERT INTO ai_usage_traces(id,request_id,input_text) VALUES ('trace','request','private');
                INSERT INTO ai_usage_events(id,request_id,total_tokens,error_message) VALUES ('event','request',42,'private');
                CREATE FUNCTION fail_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'interrupt'; END; $$;
                CREATE TRIGGER fail_cleanup BEFORE UPDATE ON ai_usage_events FOR EACH ROW EXECUTE FUNCTION fail_cleanup();
            `);
        } finally {
            await legacy.close();
        }
        await assert.rejects(migratePgliteDB(), /UPDATE ai_usage_events/);
        assert.equal(
            (await readdir(directory)).some(name => name.includes('.broken-')),
            false,
        );
        const db = await getPgliteClient();
        assert.equal((await db.execute(sql`SELECT input_text FROM ai_usage_traces`)).rows[0]?.input_text, 'private');
        await db.execute(sql`DROP TRIGGER fail_cleanup ON ai_usage_events`);
        await resetPgliteClient();
        await migratePgliteDB();
        await migratePgliteDB();
        const upgraded = await getPgliteClient();
        assert.deepEqual((await upgraded.execute(sql`SELECT total_tokens, error_message, input_text FROM ai_usage_events JOIN ai_usage_traces USING (request_id)`)).rows, [
            { total_tokens: 42, error_message: null, input_text: null },
        ]);
    } finally {
        await resetPgliteClient();
        if (previousPath === undefined) delete process.env.PGLITE_DB_PATH;
        else process.env.PGLITE_DB_PATH = previousPath;
        await rm(directory, { recursive: true, force: true });
    }
});

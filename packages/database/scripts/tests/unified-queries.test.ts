import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import type { PostgresDBClient } from '@dory/shared';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { drizzle as pglite } from 'drizzle-orm/pglite';
import { Pool } from 'pg';
import { savedQueries } from '../../src/postgres/schemas';
import { savedQueriesAnonymousOwnershipMigration } from '../../src/postgres/impl/organization/anonymous-migrations/saved-queries';
import { PostgresKnowledgeRepository } from '../../src/postgres/impl/knowledge';
import { PostgresSavedQueriesRepository } from '../../src/postgres/impl/sql-console/save-queries';

async function fixture() {
    const url = process.env.DORY_GENERATION_TEST_POSTGRES_URL;
    if (!url) {
        const client = new PGlite();
        return { provider: 'pglite', db: pglite(client) as unknown as PostgresDBClient, exec: (sql: string) => client.exec(sql), close: () => client.close() };
    }
    const name = 'unified_' + randomUUID().replaceAll('-', '');
    const admin = new Pool({ connectionString: url });
    await admin.query('CREATE DATABASE ' + name);
    const target = new URL(url);
    target.pathname = '/' + name;
    const pool = new Pool({ connectionString: target.href });
    return {
        provider: 'postgres',
        db: postgres(pool),
        exec: (sql: string) => pool.query(sql),
        close: async () => {
            await pool.end();
            await admin.query('DROP DATABASE ' + name);
            await admin.end();
        },
    };
}

test('0051 preserves legacy IDs and private folders, then saves, shares, edits and unlinks a single SQL asset', async () => {
    const f = await fixture();
    try {
        const migrations = readMigrationFiles({ migrationsFolder: new URL('../../src/' + f.provider + '/migrations', import.meta.url).pathname });
        const index = migrations.findIndex(m => m.sql.some(s => s.includes('CREATE TABLE saved_query_collections')));
        assert.ok(index > 0);
        for (const m of migrations.slice(0, index)) await f.exec(m.sql.join('\n'));
        await f.exec(`
            INSERT INTO connections(id,organization_id,name,type,engine,updated_at) VALUES ('conn','org','test','sqlite','sqlite',now());
            INSERT INTO knowledge_models(id,organization_id,name) VALUES('kb','org','Original');
            INSERT INTO knowledge_model_sources(knowledge_model_id,connection_id) VALUES('kb','conn');
            INSERT INTO saved_queries(id,organization_id,user_id,title,sql_text,connection_id,position,folder_id,context,tags)
                VALUES('private','org','alice','Example','SELECT 42','conn',700,'folder','{"schema":"orders"}','{tag}');
            INSERT INTO knowledge_verified_queries(id,knowledge_model_id,source_connection_id,title,question,sql,source_type,source_id)
                VALUES('kvq_explicit','kb','conn','Example','百度净利润','SELECT 42','saved_query','private'),
                ('kvq_copy','kb','conn','Example','B?','SELECT 42','workspace',NULL);
            INSERT INTO knowledge_sources(id,organization_id,knowledge_model_id,file_name,format,content_text,byte_size)
                VALUES('doc','org','kb','notes.md','markdown',repeat('x', 1000) || '调整后净利润',1018);
            INSERT INTO knowledge_query_sources(knowledge_source_id,query_id,relation_type) VALUES('doc','kvq_explicit','provided');
        `);
        await f.exec('BEGIN;\n' + migrations[index]!.sql.join('\n') + '\nCOMMIT;');
        for (const m of migrations.slice(index + 1)) await f.exec(m.sql.join('\n'));
        const kb = new PostgresKnowledgeRepository();
        await kb.init(f.db);
        const saved = new PostgresSavedQueriesRepository();
        await saved.init(f.db);
        const scope = { organizationId: 'org', knowledgeModelId: 'kb' };
        const alice = { organizationId: 'org', connectionId: 'conn', userId: 'alice' };
        const bob = { ...alice, userId: 'bob' };
        const question = '百度 2023 财年的净利润是多少？';
        assert.deepEqual(
            (await kb.listVerifiedQueries({ ...scope, query: question })).map(row => row.id),
            ['kvq_explicit'],
        );
        const matches = await kb.searchKnowledgeSources({ ...scope, query: question });
        assert.equal(matches[0]?.id, 'doc');
        assert.match(matches[0]!.excerpt, /调整后净利润/);
        const old = await saved.getById({ ...alice, id: 'private' });
        assert.equal(old?.folderId, 'folder');
        assert.equal(old?.position, 700);
        assert.deepEqual(old?.context, { schema: 'orders' });
        assert.deepEqual(old?.tags, ['tag']);
        assert.equal((await kb.getVerifiedQuery({ ...scope, id: 'kvq_explicit' })).savedQueryId, 'private');
        assert.equal((await kb.getVerifiedQuery({ ...scope, id: 'kvq_copy' })).savedQueryId, 'kvq_copy');
        assert.equal((await kb.listQuerySources({ ...scope, queryId: 'kvq_explicit' }))[0]?.sourceId, 'doc');
        assert.equal(await saved.getById({ ...bob, id: 'private' }), null);
        const input = {
            organizationId: 'org',
            userId: 'alice',
            sourceConnectionId: 'conn',
            newModelName: 'New base',
            description: 'Returns a constant for testing.',
            sql: 'SELECT 1',
            title: 'New query',
            collect: true,
            requestId: randomUUID(),
        };
        const failed = { ...input, knowledgeSourceIds: ['unknown'] };
        const before = await kb.listModels(alice);
        await assert.rejects(kb.saveQuery(failed), /unavailable/);
        assert.equal((await kb.listModels(alice)).length, before.length);
        assert.equal((await saved.list(alice)).length, 1);
        const [first, retry] = await Promise.all([kb.saveQuery(input), kb.saveQuery(input)]);
        assert.equal(first.id, retry.id);
        assert.equal(first.description, input.description);
        assert.equal((await kb.saveQuery(input)).id, first.id);
        assert.equal((await saved.list(alice)).length, 2);
        assert.equal((await kb.listConnectionQueries(alice)).filter(q => q.id === first.id).length, 1);
        const stale = {
            organizationId: 'org',
            sourceConnectionId: 'conn',
            userId: 'alice',
            existingQueryId: first.id,
            newModelName: 'Rejected',
            edit: { revision: first.revision + 1, title: 'Updated title', sqlText: 'SELECT 10', description: 'Updated description' },
            requestId: randomUUID(),
        };
        await assert.rejects(kb.saveQuery(stale), /Reload/);
        assert.equal(
            (await kb.listModels(alice)).some(model => model.name === 'Rejected'),
            false,
        );
        assert.equal((await saved.getById({ ...alice, id: first.id }))?.sqlText, 'SELECT 1');
        const second = await kb.saveQuery({
            ...scope,
            userId: 'alice',
            sourceConnectionId: 'conn',
            existingQueryId: first.id,
            question: 'Local meaning',
            knowledgeSourceIds: ['doc'],
        });
        assert.equal(second.savedQueryId, first.id);
        await kb.replaceQuerySources({ ...scope, queryId: second.id, sourceIds: ['doc'] });
        assert.deepEqual(await kb.listQuerySources({ ...scope, knowledgeModelId: first.knowledgeModelId, queryId: first.id }), []);
        await assert.rejects(saved.update({ ...alice, id: first.id, patch: { sqlText: 'SELECT 9' } }), /access/);
        await saved.update({ ...alice, id: first.id, allowSharedEdit: true, patch: { sqlText: 'SELECT 2', revision: first.revision } });
        await assert.rejects(kb.updateVerifiedQuery({ ...scope, id: second.id, question: '?', sql: 'SELECT 3', title: 'stale', revision: first.revision }), /Reload/);
        assert.equal((await kb.getVerifiedQuery({ ...scope, id: second.id })).sql, 'SELECT 2');
        const options = await kb.listQueryMembershipOptions({ ...alice, id: first.id });
        assert.equal(options.collected, true);
        assert.deepEqual(new Set(options.models.filter(model => model.included).map(model => model.id)), new Set(['kb', first.knowledgeModelId]));
        const managing = {
            ...alice,
            id: first.id,
            title: first.title,
            sqlText: 'SELECT 2',
            description: first.description,
            addModelIds: [],
            removeModelIds: ['kb'],
            revision: first.revision,
        };
        await assert.rejects(kb.editSavedQuery(managing), /Reload/);
        assert.equal((await kb.listQuerySources({ ...scope, queryId: second.id })).length, 1);
        const updated = await kb.editSavedQuery({ ...managing, revision: first.revision + 1 });
        assert.deepEqual(await kb.listQuerySources({ ...scope, queryId: second.id }), []);
        assert.equal((await kb.getVerifiedQuery({ organizationId: 'org', knowledgeModelId: first.knowledgeModelId, id: first.id })).sql, 'SELECT 2');
        assert.equal((await saved.getById({ ...alice, id: first.id }))?.sqlText, 'SELECT 2');
        await saved.collectShared({ ...bob, id: first.id });
        await saved.collectShared({ ...bob, id: first.id });
        assert.equal((await saved.list(bob)).length, 1);
        await saved.delete({ ...bob, id: first.id });
        await saved.delete({ ...alice, id: first.id });
        assert.equal((await kb.getVerifiedQuery({ ...scope, knowledgeModelId: first.knowledgeModelId, id: first.id })).sql, 'SELECT 2');
        await kb.editSavedQuery({ ...managing, ...bob, revision: updated.revision, removeModelIds: [first.knowledgeModelId] });
        assert.equal((await saved.getById({ ...bob, id: first.id }))?.sqlText, 'SELECT 2');
        assert.equal((await kb.listVerifiedQueries({ ...scope, knowledgeModelId: first.knowledgeModelId })).length, 0);
        await saved.delete({ ...bob, id: first.id });
        await kb.deleteModel({ ...scope, knowledgeModelId: first.knowledgeModelId });
        assert.equal((await f.db.select().from(savedQueries)).length, 2);
        const secret = await saved.create({ ...alice, title: 'Private', sqlText: 'SELECT 99' });
        assert.ok(!(await kb.queryOptions(bob)).some(q => q.id === secret.id));
        await assert.rejects(kb.saveQuery({ ...scope, userId: 'bob', sourceConnectionId: 'conn', existingQueryId: secret.id, question: '?' }), /unavailable/);
        await assert.rejects(kb.listQueryMembershipOptions({ ...bob, id: secret.id }), /unavailable/);
        await assert.rejects(kb.editSavedQuery({ ...managing, ...bob, id: secret.id, revision: secret.revision, addModelIds: ['kb'], removeModelIds: [] }), /unavailable/);
        await f.db.transaction(tx =>
            savedQueriesAnonymousOwnershipMigration.migrate(tx, {
                sourceOrganizationId: 'org',
                targetOrganizationId: 'target',
                anonymousUserId: 'alice',
                newUserId: 'linked',
            }),
        );
        const destination = { organizationId: 'target', userId: 'linked', connectionId: 'conn' };
        const linked = await saved.list(destination);
        assert.ok(linked.some(row => row.id === secret.id));
        const copy = linked.find(row => row.title === 'Example');
        assert.ok(copy && copy.id !== 'private');
        assert.equal(copy.folderId, 'folder');
        assert.equal((await kb.getVerifiedQuery({ ...scope, id: 'kvq_explicit' })).savedQueryId, 'private');
        assert.equal((await saved.list(alice)).length, 0);
        const referenceBase = await kb.createModel({ organizationId: 'org', name: 'Reference', connectionIds: ['conn'] });
        const multi = {
            ...alice,
            sourceConnectionId: 'conn',
            title: 'Saved to two bases',
            sql: 'SELECT 7',
            knowledgeModelIds: ['kb', referenceBase.id],
            collect: true,
            requestId: randomUUID(),
        };
        await assert.rejects(kb.saveQuery({ ...multi, knowledgeModelIds: ['kb', 'missing'] }), /not found/);
        assert.equal((await saved.list(alice)).length, 0);
        const created = await kb.saveQuery(multi);
        const repeated = await kb.saveQuery({ ...multi, knowledgeModelIds: [...multi.knowledgeModelIds].reverse() });
        assert.equal(repeated.savedQueryId, created.savedQueryId);
        for (const knowledgeModelId of multi.knowledgeModelIds) {
            const membership = await kb.getVerifiedQuery({ organizationId: 'org', knowledgeModelId, id: created.id });
            assert.equal(membership.savedQueryId, created.savedQueryId);
        }
        assert.equal((await saved.list(alice)).length, 1);
    } finally {
        await f.close();
    }
});

test('Desktop startup upgrades a local workspace and reopens the same query after restarting PGlite', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const { migratePgliteDB } = await import('../../src/pglite/migrate-pglite');
    const { getPgliteClient, resetPgliteClient } = await import('../../src/postgres/client/pglite');
    const directory = await mkdtemp(join(tmpdir(), 'dory-unified-restart-'));
    const previous = process.env.PGLITE_DB_PATH;
    process.env.PGLITE_DB_PATH = join(directory, 'workspace');
    try {
        const legacy = new PGlite(process.env.PGLITE_DB_PATH);
        try {
            const migrations = readMigrationFiles({ migrationsFolder: new URL('../../src/pglite/migrations', import.meta.url).pathname });
            const end = migrations.findIndex(m => m.sql.some(s => s.includes('CREATE TABLE saved_query_collections')));
            assert.ok(end > 0);
            await legacy.exec('CREATE SCHEMA drizzle; CREATE TABLE drizzle.drizzle_migrations(id serial PRIMARY KEY,hash text NOT NULL,created_at bigint);');
            for (const migration of migrations.slice(0, end)) {
                await legacy.exec(migration.sql.join('\n'));
                await legacy.query('INSERT INTO drizzle.drizzle_migrations(hash,created_at) VALUES($1,$2)', [migration.hash, migration.folderMillis]);
            }
            await legacy.exec(`INSERT INTO connections(id,organization_id,name,type,engine,updated_at) VALUES ('conn','org','test','sqlite','sqlite',now());
                INSERT INTO knowledge_models(id,organization_id,name) VALUES('kb','org','Local');
                INSERT INTO knowledge_verified_queries(id,knowledge_model_id,source_connection_id,title,question,sql) VALUES('kvq_old','kb','conn','Local SQL','Count?','SELECT 72');`);
        } finally {
            await legacy.close();
        }
        for (let boot = 0; boot < 2; boot++) {
            await migratePgliteDB();
            const repo = new PostgresKnowledgeRepository();
            await repo.init((await getPgliteClient()) as unknown as PostgresDBClient);
            assert.equal((await repo.getVerifiedQuery({ organizationId: 'org', knowledgeModelId: 'kb', id: 'kvq_old' })).sql, 'SELECT 72');
            await resetPgliteClient();
        }
    } finally {
        await resetPgliteClient();
        if (previous === undefined) delete process.env.PGLITE_DB_PATH;
        else process.env.PGLITE_DB_PATH = previous;
        await rm(directory, { recursive: true, force: true });
    }
});

test('installed app queries share only their version pins and never create executable connections', async () => {
    const f = await fixture();
    try {
        for (const m of readMigrationFiles({ migrationsFolder: new URL('../../src/' + f.provider + '/migrations', import.meta.url).pathname })) await f.exec(m.sql.join('\n'));
        await f.exec(`
            INSERT INTO "user"(id,name,email,email_verified) VALUES('alice','Alice','alice@example.com',true);
            INSERT INTO organizations(id,name,owner_user_id) VALUES('org','Team','alice'), ('other','Outside','alice');
        `);
        const kb = new PostgresKnowledgeRepository();
        await kb.init(f.db);
        const saved = new PostgresSavedQueriesRepository();
        await saved.init(f.db);
        const source = { id: 'app_' + randomUUID(), name: 'LanceDB', driverId: 'lancedb' };
        const alice = { userId: 'alice', organizationId: 'org', connectionId: source.id };
        const bob = { ...alice, userId: 'bob' };
        const context = {
            snapshotSources: [
                { table: 'images', version: 1 },
                { table: 'categories', version: 2 },
            ],
        };
        const query = { ...alice, title: 'Pinned SQL', sqlText: 'SELECT count(*) FROM images' };
        await assert.rejects(saved.create(query), /snapshot/);
        await assert.rejects(saved.create({ ...query, context: { snapshotSources: [{ table: 'images', version: 0 }] } }), /snapshot/);
        const own = await saved.create({ ...query, context: { ...context, private: 'hidden' } });
        assert.equal((await saved.create({ ...query, context, id: own.id })).id, own.id);
        await assert.rejects(saved.create({ ...query, id: own.id, context: { snapshotSources: [{ table: 'images', version: 2 }] } }), /already in use/);
        assert.equal(await saved.getById({ ...bob, id: own.id }), null);
        const share = { userId: 'alice', organizationId: 'org', sourceConnectionId: source.id, newModelName: 'Analytics', existingQueryId: own.id };
        await assert.rejects(kb.saveQuery(share), /unavailable/);
        await kb.registerSnapshotSource('org', source);
        await assert.rejects(kb.registerSnapshotSource('other', source), /unavailable/);
        const result = await kb.saveQuery(share);
        assert.deepEqual(result.context, context);
        assert.deepEqual((await kb.listConnectionQueries(bob))[0]?.context, context);
        assert.deepEqual((await kb.listModels(bob))[0]?.dataSources, [{ connectionId: source.id, name: source.name, type: 'lancedb', engine: 'lancedb' }]);
        assert.deepEqual(await kb.listConnectionQueries({ ...bob, organizationId: 'other' }), []);
        await saved.collectShared({ ...bob, id: own.id });
        assert.deepEqual((await saved.getById({ ...bob, id: own.id }))?.context, context);
        const next = { snapshotSources: [{ table: 'images', version: 4 }] };
        await assert.rejects(saved.update({ ...bob, id: own.id, patch: { context: next } }), /Knowledge write access/);
        await saved.update({ ...alice, id: own.id, patch: { context: next }, allowSharedEdit: true });
        await saved.update({ ...bob, id: own.id, patch: { tags: ['keep'] } });
        await saved.delete({ ...alice, id: own.id });
        assert.deepEqual((await saved.getById({ ...bob, id: own.id }))?.context, next);
        assert.deepEqual((await kb.listVerifiedQueries({ organizationId: 'org', knowledgeModelId: result.knowledgeModelId }))[0]?.context, next);
        const sharedOnly = await kb.saveQuery({ ...share, existingQueryId: undefined, title: 'Team', sql: query.sqlText, newModelName: 'Shared only', context });
        assert.deepEqual(sharedOnly.context, context);
        assert.equal(await saved.getById({ ...alice, id: sharedOnly.savedQueryId }), null);
        const published = await kb.saveQuery({ ...share, existingQueryId: undefined, title: 'Also mine', sql: query.sqlText, newModelName: 'Both', context, collect: true });
        assert.deepEqual((await saved.getById({ ...alice, id: published.savedQueryId }))?.context, context);
        await kb.editSavedQuery({
            ...alice,
            id: published.savedQueryId,
            revision: published.revision,
            title: 'Renamed',
            sqlText: query.sqlText,
            description: null,
            addModelIds: [],
            removeModelIds: [],
            newModelName: 'Edited',
        });
        assert.deepEqual((await saved.getById({ ...alice, id: published.savedQueryId }))?.context, context);
        await f.exec("DO $$ BEGIN IF EXISTS (SELECT FROM connections) THEN RAISE EXCEPTION 'unexpected executable connection'; END IF; END $$;");
    } finally {
        await f.close();
    }
});

test('Agent catalog scopes candidates before searching documents and shared SQL and preserves citation revisions', async () => {
    const f = await fixture();
    try {
        for (const migration of readMigrationFiles({ migrationsFolder: new URL('../../src/' + f.provider + '/migrations', import.meta.url).pathname })) {
            await f.exec(migration.sql.join('\n'));
        }
        await f.exec(`
            INSERT INTO connections(id, organization_id, name, type, engine, updated_at) VALUES
                ('public','org','Public','sqlite','sqlite',now()),('restricted','org','Restricted','sqlite','sqlite',now()),('foreign','other','Foreign','sqlite','sqlite',now());
            INSERT INTO knowledge_models(id,organization_id,name) VALUES ('base','org','Finance'), ('outside','other','Finance');
            INSERT INTO knowledge_model_sources(knowledge_model_id,connection_id) VALUES ('base','public'),('base','restricted'),('outside','foreign');
            INSERT INTO knowledge_sources(id,organization_id,knowledge_model_id,connection_id,file_name,format,content_text,byte_size)
                VALUES ('doc','org','base',NULL,'policy.md','markdown',repeat('x',1200) || E'退款\\n"revenue"💸',1300),
                    ('hidden','org','base','restricted','hidden.md','markdown','revenue',7),
                    ('foreign-doc','other','outside',NULL,'other.md','markdown','revenue',7);
            INSERT INTO saved_queries(id,organization_id,connection_id,title,sql_text) VALUES
                ('team','org','public','Totals','select net_revenue from ledger'), ('personal','org','public','Personal','select net_revenue'),
                ('hidden-query','org','restricted','Restricted','select net_revenue');
            INSERT INTO knowledge_query_memberships(id,saved_query_id,knowledge_model_id,source_connection_id,question)
                VALUES ('team-ref','team','base','public',''),('private-ref','hidden-query','base','restricted','');
        `);
        const kb = new PostgresKnowledgeRepository();
        await kb.init(f.db);
        const input = { organizationId: 'org', query: 'net_revenue', connectionIds: ['public'], documents: true, queries: true };
        const hits = await kb.searchCatalog(input);
        assert.deepEqual(
            hits.verified.map(row => row.id),
            ['team-ref'],
        );
        assert.ok(!('sql' in hits.verified[0]!));
        const read = await kb.getKnowledgeSource({ organizationId: 'org', knowledgeModelId: 'base', id: 'doc' });
        const documents = (await kb.searchCatalog({ ...input, query: 'revenue' })).documents;
        assert.deepEqual(
            documents.map(row => row.id),
            ['doc'],
        );
        assert.ok(documents[0]!.excerpt.includes('退款') && documents[0]!.excerpt.length <= 800);
        assert.ok(!('contentText' in documents[0]!));
        assert.equal(
            documents[0]!.revision,
            createHash('sha256')
                .update(JSON.stringify({ id: read.id, contentText: read.contentText }))
                .digest('hex'),
        );
        await kb.updateKnowledgeSource({ organizationId: 'org', knowledgeModelId: 'base', id: 'doc', contentText: 'Updated revenue policy' });
        assert.notEqual((await kb.searchCatalog({ ...input, query: 'revenue' })).documents[0]!.revision, documents[0]!.revision);
        assert.equal((await kb.searchCatalog({ ...input, knowledgeModelId: 'outside' })).bases.length, 0);
        assert.equal((await kb.searchCatalog({ ...input, connectionIds: [] })).bases.length, 0);
    } finally {
        await f.close();
    }
});

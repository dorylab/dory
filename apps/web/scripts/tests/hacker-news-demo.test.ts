import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { DuckDBInstance } from '@duckdb/node-api';
import { installDemoDataset, organizationsMissingDemo } from '@dory/database/postgres/impl/demo';
import { PostgresKnowledgeRepository } from '@dory/database/postgres/impl/knowledge';
import { connections, knowledgeModels, organizations, savedQueries, user } from '@dory/database/postgres/schemas';
import type { PostgresDBClient } from '@dory/shared';
import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { Pool } from 'pg';

import { buildStoredConnectionConfig } from '@/lib/connection/config';
import { DEMO_SQLITE_CONNECTION_PATH } from '@/lib/demo/connection-path';
import { resolveStoredSqlitePath } from '@/lib/demo/paths';
import { hackerNewsDemo } from '@/lib/demo/hacker-news';

test('bundled Hacker News connection is read-only and matches the documented dataset and verified queries', async () => {
    const config = buildStoredConnectionConfig(
        {
            id: 'demo',
            type: 'duckdb',
            engine: 'duckdb',
            path: hackerNewsDemo.path,
            options: { instanceOptions: { access_mode: 'READ_WRITE' } },
        },
        { id: 'default', username: 'duckdb' },
    );
    assert.deepEqual(config.options?.instanceOptions, { access_mode: 'READ_ONLY' });
    const instance = await DuckDBInstance.create(config.path!, { access_mode: 'READ_ONLY' });
    const client = await instance.connect();
    try {
        const counts = await client.runAndReadAll(`SELECT COUNT(*) AS rankings, COUNT(DISTINCT snapshot_at) AS snapshots,
            COUNT(DISTINCT item_id) AS ranked_ids, (SELECT COUNT(*) FROM hacker_news.items) AS details,
            (SELECT COUNT(*) FROM hacker_news.top WHERE id IS NULL) AS missing FROM hacker_news.top_rankings`);
        assert.deepEqual(counts.getRows()[0].map(Number), [360000, 720, 7665, 7664, 34]);
        const [latest, exposure, domains] = await Promise.all(hackerNewsDemo.queries.map(async q => (await client.runAndReadAll(q.sql)).getRowObjectsJson()));
        assert.deepEqual(
            latest.map(row => row.rank),
            [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        );
        assert.equal(Number(latest[0].item_id), 48993816);
        assert.equal(Number(exposure[0].item_id), 48675179);
        assert.equal(Number(exposure[0].top_ten_snapshots), 27);
        assert.equal(domains[0].domain, 'github.com');
        assert.equal(Number(domains[0].distinct_posts), 110);
        await assert.rejects(client.run('CREATE TABLE demo_write_probe (n INTEGER)'), /read.only/i);
    } finally {
        client.closeSync();
        instance.closeSync();
    }
});

test('organization demo installs atomically, survives name collisions and preserves existing queries and edits', async () => {
    const adminUrl = process.env.DORY_TEST_POSTGRES_URL;
    const name = 'dory_hn_' + randomUUID().replaceAll('-', '');
    const admin = adminUrl ? new Pool({ connectionString: adminUrl }) : null;
    await admin?.query(`CREATE DATABASE "${name}"`);
    const pg = adminUrl ? new Pool({ connectionString: new URL('/' + name, adminUrl).href }) : null;
    const local = pg ? null : new PGlite();
    try {
        const provider = pg ? drizzlePg(pg) : drizzle(local!);
        if (pg) await migratePg(drizzlePg(pg), { migrationsFolder: '../../packages/database/src/postgres/migrations' });
        else await migrate(drizzle(local!), { migrationsFolder: '../../packages/database/src/pglite/migrations' });
        const db = provider as unknown as PostgresDBClient;
        const owner = 'owner';
        const org = 'existing-org';
        await db.insert(user).values({ id: owner, name: 'Owner', email: 'owner@example.test', emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
        await db.insert(organizations).values({ id: org, name: 'Existing', ownerUserId: owner });
        await db.insert(connections).values([
            { id: 'legacy', organizationId: org, type: 'sqlite', engine: 'sqlite', name: 'Demo Database', path: DEMO_SQLITE_CONNECTION_PATH },
            { id: 'custom', organizationId: org, type: 'sqlite', engine: 'sqlite', name: hackerNewsDemo.name, path: '/custom.sqlite' },
        ]);
        await db.insert(savedQueries).values({ id: 'saved', organizationId: org, connectionId: 'legacy', title: 'Users', sqlText: 'SELECT COUNT(*) FROM users' });
        await db.insert(knowledgeModels).values({ id: 'custom-kb', organizationId: org, name: hackerNewsDemo.knowledgeName });
        assert.deepEqual(await organizationsMissingDemo(db, hackerNewsDemo.version), [{ id: org, ownerUserId: owner }]);
        const broken = { ...hackerNewsDemo, queries: [...hackerNewsDemo.queries, { ...hackerNewsDemo.queries[0], documents: ['missing.md'] }] };
        await assert.rejects(installDemoDataset(db, org, owner, broken), /missing.md/);
        assert.equal((await db.select().from(connections)).length, 2);
        const install = () => installDemoDataset(db, org, owner, hackerNewsDemo);
        assert.deepEqual((await Promise.all([install(), install()])).sort(), ['created', 'exists']);
        assert.deepEqual(await organizationsMissingDemo(db, hackerNewsDemo.version), []);
        const dataset = (await db.select().from(connections).where(eq(connections.path, hackerNewsDemo.path)))[0];
        assert.equal(dataset.name, hackerNewsDemo.name + ' (2)');
        const repo = new PostgresKnowledgeRepository();
        await repo.init(db);
        const [model] = await repo.listModels({ organizationId: org, connectionId: dataset.id });
        assert.equal(model.name, hackerNewsDemo.knowledgeName + ' (2)');
        const scope = { organizationId: org, knowledgeModelId: model.id };
        assert.equal((await repo.getAnalysisRules(org, model.id))?.contentText, hackerNewsDemo.analysisRules);
        const found = await repo.searchCatalog({ ...scope, connectionIds: [dataset.id], query: 'top-ten appearances', documents: true, queries: true });
        assert.ok(found.documents.some(doc => doc.fileName === 'Ranking metrics and top-ten appearances.md'));
        assert.ok(found.verified.some(q => q.title === 'Posts with the most top-ten appearances'));
        const queries = await repo.listVerifiedQueries({ ...scope, connectionId: dataset.id });
        assert.equal(queries.length, 3);
        for (const q of queries) {
            assert.equal(q.sourceConnectionId, dataset.id);
            assert.equal((await repo.listQuerySources({ ...scope, queryId: q.id })).length, 2);
        }
        const document = found.documents.find(doc => doc.fileName === 'Ranking metrics and top-ten appearances.md')!;
        await repo.updateKnowledgeSource({ ...scope, id: document.id, contentText: '用户修订' });
        assert.equal(await install(), 'exists');
        assert.equal((await repo.getKnowledgeSource({ ...scope, id: document.id })).contentText, '用户修订');
        const [saved] = await db.select().from(savedQueries).where(eq(savedQueries.id, 'saved'));
        assert.equal(saved.connectionId, 'legacy');
        const [legacy] = await db.select().from(connections).where(eq(connections.id, saved.connectionId));
        assert.equal(legacy.path, DEMO_SQLITE_CONNECTION_PATH);
        const sqlite = new DatabaseSync(resolveStoredSqlitePath(legacy.path)!, { readOnly: true });
        try {
            assert.ok(Number(Object.values(sqlite.prepare(saved.sqlText).get()!)[0]) > 0);
        } finally {
            sqlite.close();
        }
        // A desktop snapshot may refer to a cloud organization with no local auth records.
        assert.equal(await installDemoDataset(db, 'desktop-org', 'desktop-user', hackerNewsDemo), 'created');
        assert.equal((await db.select().from(connections).where(eq(connections.organizationId, 'desktop-org'))).length, 1);
    } finally {
        await local?.close();
        await pg?.end();
        await admin?.query(`DROP DATABASE "${name}"`);
        await admin?.end();
    }
});

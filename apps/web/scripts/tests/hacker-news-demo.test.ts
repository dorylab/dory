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
        const [latest, exposure, domains, samples] = await Promise.all(hackerNewsDemo.queries.slice(0, 4).map(async q => (await client.runAndReadAll(q.sql)).getRowObjectsJson()));
        assert.deepEqual(
            latest.map(row => row.rank),
            [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
        );
        assert.equal(Number(latest[0].item_id), 48993816);
        assert.equal(Number(exposure[0].item_id), 48675179);
        assert.equal(Number(exposure[0].top_ten_snapshots), 27);
        assert.equal(domains[0].domain, 'github.com');
        assert.equal(Number(domains[0].distinct_posts), 110);
        assert.equal(samples.length, 12);
        const query = hackerNewsDemo.queries.find(q => q.title === 'Explore VARIANT data')!;
        const variants = (
            await client.runAndReadAll(`SELECT id, name, typeof(value), variant_typeof(value) FROM (
${query.sql.slice(0, -1)}
) ORDER BY id`)
        ).getRowsJson();
        assert.equal(variants.length, 12);
        assert.ok(variants.every(row => row[2] === 'VARIANT'));
        assert.deepEqual(
            variants.slice(2, 8).map(row => row[3]),
            ['ARRAY(3)', 'ARRAY(32)', 'BLOB', 'BLOB', 'BLOB', 'VARCHAR'],
        );
        for (const [index, row] of samples.entries()) {
            const meta = JSON.parse(String(row.metadata));
            assert.equal(meta.id, index + 1);
            assert.equal((row.embedding as number[]).length, 32);
            assert.match(meta.title, /^[A-Za-z ]+$/);
            assert.ok(String(row.notes).startsWith('# ' + meta.title + '\n'));
            assert.match(String(row.notes), /Base frequency/);
            assert.doesNotMatch(String(row.notes) + String(row.metadata), /\p{Script=Han}/u);
        }
        const signatures = await client.runAndReadAll(`SELECT COUNT(*) FROM main.multimodal_samples
            WHERE starts_with(hex(photo), '89504E470D0A1A0A') AND starts_with(hex(tone), '52494646')
            AND starts_with(hex(clip), '1A45DFA3') AND starts_with(hex(payload), '00FF5C') AND octet_length(payload)=13`);
        assert.equal(Number(signatures.getRows()[0][0]), 12);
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
        assert.equal(queries.length, 5);
        for (const q of queries) {
            assert.equal(q.sourceConnectionId, dataset.id);
            assert.equal((await repo.listQuerySources({ ...scope, queryId: q.id })).length, q.title.startsWith('Explore ') ? 1 : 2);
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
        // Simulate a workspace installed before the multimodal examples were added.
        const v1 = { ...hackerNewsDemo, version: 1 };
        const existingOrg = 'upgrade-org';
        await installDemoDataset(db, existingOrg, owner, v1);
        const [original] = await db.select().from(connections).where(eq(connections.organizationId, existingOrg));
        const [kb] = await repo.listModels({ organizationId: existingOrg, connectionId: original.id });
        const upgradeScope = { organizationId: existingOrg, knowledgeModelId: kb.id, connectionId: original.id };
        const originals = await repo.listVerifiedQueries(upgradeScope);
        assert.equal(originals.length, 3);
        const custom = await repo.createKnowledgeSource({ ...upgradeScope, fileName: 'Multimodal samples.md', contentText: 'My own notes' });
        await db.update(connections).set({ name: 'Renamed' }).where(eq(connections.id, original.id));
        const upgrade = () => installDemoDataset(db, existingOrg, owner, hackerNewsDemo);
        assert.deepEqual((await Promise.all([upgrade(), upgrade()])).sort(), ['created', 'exists']);
        const upgraded = await db.select().from(connections).where(eq(connections.organizationId, existingOrg));
        assert.deepEqual(
            upgraded.map(c => [c.id, c.name]),
            [[original.id, 'Renamed']],
        );
        assert.equal((await repo.getKnowledgeSource({ ...upgradeScope, id: custom.id })).contentText, 'My own notes');
        const all = await repo.listVerifiedQueries(upgradeScope);
        assert.equal(all.length, 5);
        assert.ok(originals.every(q => all.some(item => item.id === q.id && item.sql === q.sql)));
        const example = all.find(q => q.title === 'Explore multimodal data')!;
        assert.match(example.sql, /main.multimodal_samples/);
        assert.equal((await repo.listQuerySources({ ...upgradeScope, queryId: example.id })).length, 1);

        const v2Org = 'multimodal-org';
        await installDemoDataset(db, v2Org, owner, { ...hackerNewsDemo, version: 2 });
        const [v2Connection] = await db.select().from(connections).where(eq(connections.organizationId, v2Org));
        const [v2Model] = await repo.listModels({ organizationId: v2Org, connectionId: v2Connection.id });
        const v2Scope = { organizationId: v2Org, knowledgeModelId: v2Model.id, connectionId: v2Connection.id };
        const before = await repo.listVerifiedQueries(v2Scope);
        assert.equal(before.length, 4);
        assert.equal(await installDemoDataset(db, v2Org, owner, hackerNewsDemo), 'created');
        const added = (await repo.listVerifiedQueries(v2Scope)).filter(query => !before.some(previous => previous.id === query.id));
        assert.deepEqual(
            added.map(query => query.title),
            ['Explore VARIANT data'],
        );
        assert.equal((await repo.listQuerySources({ ...v2Scope, queryId: added[0].id })).length, 1);

        await installDemoDataset(db, 'deleted-org', owner, v1);
        await db.update(connections).set({ deletedAt: new Date() }).where(eq(connections.organizationId, 'deleted-org'));
        assert.equal(await installDemoDataset(db, 'deleted-org', owner, hackerNewsDemo), 'skipped');
        assert.equal(await installDemoDataset(db, 'deleted-org', owner, hackerNewsDemo), 'exists');
        assert.equal((await db.select().from(connections).where(eq(connections.organizationId, 'deleted-org'))).length, 1);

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

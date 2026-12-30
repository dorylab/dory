import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as pglite } from 'drizzle-orm/pglite';
import { migrate as migrateLite } from 'drizzle-orm/pglite/migrator';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { migrate as migratePostgres } from 'drizzle-orm/node-postgres/migrator';
import { sql } from 'drizzle-orm';
import { Pool } from 'pg';
import type { PostgresDBClient } from '@dory/shared';
import * as schema from '../../src/postgres/schemas';
import { PostgresResultSetsRepository } from '../../src/postgres/impl/result-sets';
import { PostgresArtifactsRepository } from '../../src/postgres/impl/artifacts';
import { reportRetentionFixture } from './report-retention-fixture';

const owner = { organizationId: 'org', userId: 'alice' };
const connectionId = 'app_unregistered';

async function verify(db: PostgresDBClient) {
    const f = await reportRetentionFixture();
    try {
        const results = new PostgresResultSetsRepository(f.store);
        const catalog = new PostgresArtifactsRepository();
        await results.init(db);
        await catalog.init(db);
        await db.insert(schema.user).values({ id: owner.userId, name: 'Alice', email: 'alice@example.test', isAnonymous: false });
        await db.insert(schema.organizations).values({ id: owner.organizationId, name: 'Test', ownerUserId: owner.userId });
        await db.insert(schema.organizationMembers).values({ ...owner, role: 'member', status: 'active' });
        await db
            .insert(schema.appConnections)
            .values({
                id: connectionId,
                organizationId: 'org',
                appId: 'test.orders',
                appName: 'Orders',
                driverId: 'orders',
                name: 'Sample',
                remote: { kind: 'fields' },
                remoteSecret: 'unused',
                grantId: 'test',
                configVersion: 1,
            });
        await db.insert(schema.sourceAccessTags).values({ id: 'orders-tag', name: 'Test', organizationId: 'org' });
        await db
            .insert(schema.roleSourcePolicies)
            .values({
                organizationId: 'org',
                role: 'member',
                policy: { mode: 'rules', rules: [{ level: 'read', tagIds: ['orders-tag'], connectionIds: [connectionId], environments: [] }] },
            });
        const visible = async () => (await db.execute<{ ok: boolean }>(sql`select dory_history_visible('org','alice',ARRAY[${connectionId}::text]) as ok`)).rows[0].ok;
        assert.equal(await visible(), false);
        await db.insert(schema.appSourceTagAssignments).values({ connectionId, tagId: 'orders-tag' });
        assert.equal(await visible(), true);
        await db.insert(schema.works).values({ ...owner, workId: 'work', connectionId });
        const source = { appId: 'test.orders', driverId: 'orders', method: 'monthly', scope: 'complete' as const, replayable: true };
        const rows = [
            { id: '9223372036854775808', amount: 123.25, precise: '71300208883888.12345678', missing: null, active: true, extra: { items: [1, 'x'] }, mixed: '013' },
            { id: '0002', amount: 5, precise: '7.10', missing: null, active: false, extra: null, mixed: 1 },
        ];
        const input = {
            ...owner,
            connectionId,
            workId: 'work',
            sessionId: 'session',
            title: 'Orders',
            source,
            rows,
            columns: [
                { name: 'id', type: 'BIGINT' },
                { name: 'amount', type: 'DOUBLE' },
                { name: 'precise', type: 'DECIMAL' },
                { name: 'missing', type: 'TEXT' },
                { name: 'active', type: 'BOOLEAN' },
                { name: 'extra', type: 'JSON' },
                { name: 'mixed', type: 'JSON' },
            ],
            encryptedReplay: 'private-ciphertext',
        };
        const saved = await results.persistPluginResult(input);
        assert.equal(saved.queryRunId, null);
        assert.equal(saved.dataAvailability, 'full');
        const artifactId = 'artifact_' + saved.resultSetId;
        const artifact = await catalog.get({ ...owner, artifactId });
        assert.equal(artifact.resultSet?.sql, null);
        assert.deepEqual(artifact.resultSet?.pluginSource, source);
        assert(!JSON.stringify(artifact).includes(input.encryptedReplay));
        const ref = { ...owner, resultSetId: saved.resultSetId };
        const read = await results.readRows(ref);
        assert.deepEqual(read.rows, rows);
        assert.equal(read.limited, false);
        assert.equal((await results.pluginReplay(ref))?.encrypted, input.encryptedReplay);
        assert.equal(await results.pluginReplay({ ...ref, userId: 'bob' }), null);
        const partial = await results.persistPluginResult({ ...input, source: { ...source, scope: 'partial', replayable: false } });
        assert.equal((await results.readRows({ ...owner, resultSetId: partial.resultSetId })).limited, true);
        assert.equal(await results.pluginReplay({ ...owner, resultSetId: partial.resultSetId }), null);
        await assert.rejects(results.readChart({ ...owner, resultSetId: partial.resultSetId, xKey: 'id', yKey: 'amount', chartType: 'pie' }), /complete/);
        await db.delete(schema.appSourceTagAssignments);
        assert.equal(await visible(), false);
        await assert.rejects(results.readRows(ref), /not found/i);
        await assert.rejects(catalog.get({ ...owner, artifactId }));
        assert.equal(await results.getQuerySession({ ...owner, sessionId: input.sessionId }), null);
        await results.deleteResultSet(ref);
        await assert.rejects(results.pluginReplay(ref));
    } finally {
        await f.close();
    }
}

// Simulate upgrading a workspace with a retained SQL result. Only operate on
// private test databases, never the app's configured DATABASE_URL.
for (const engine of ['pglite', 'postgres'] as const) {
    const url = process.env.DORY_TEST_PLUGIN_POSTGRES_ADMIN_URL;
    test(engine + ' upgrades existing results, enforces plugin tag grants and persists non-SQL snapshots', { skip: engine === 'postgres' && !url }, async t => {
        const dir = await mkdtemp(join(tmpdir(), 'plugin-upgrade-'));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const current = new URL('../../src/' + engine + '/migrations', import.meta.url).pathname;
        const journal = JSON.parse(await readFile(join(current, 'meta', '_journal.json'), 'utf8'));
        journal.entries = journal.entries.filter((e: { idx: number }) => e.idx <= 81);
        await mkdir(join(dir, 'meta'));
        await writeFile(join(dir, 'meta', '_journal.json'), JSON.stringify(journal));
        await Promise.all(journal.entries.map(({ tag }: { tag: string }) => copyFile(join(current, tag + '.sql'), join(dir, tag + '.sql'))));
        const run = async (db: PostgresDBClient, migrate: (folder: string) => Promise<void>) => {
            await migrate(dir);
            await db.execute(
                sql`INSERT INTO result_sets (id,organization_id,source_type,kind,status,artifact_ref_json,created_by_actor_type,sql) VALUES ('legacy','org','query-run','sql-result-set','success','{}','user','SELECT 1')`,
            );
            await migrate(current);
            const [legacy] = await db.select().from(schema.resultSets);
            assert.equal(legacy.sql, 'SELECT 1');
            assert.equal(legacy.pluginSource, null);
            await verify(db);
        };
        if (engine === 'pglite') {
            const client = new PGlite();
            t.after(() => client.close());
            const db = pglite(client);
            return run(db as unknown as PostgresDBClient, migrationsFolder => migrateLite(db, { migrationsFolder }));
        }
        const admin = new Pool({ connectionString: url });
        const name = 'dory_test_' + randomUUID().replaceAll('-', '');
        const target = new URL(url!);
        target.pathname = '/' + name;
        const pool = new Pool({ connectionString: target.toString() });
        try {
            await admin.query('CREATE DATABASE ' + name);
            try {
                const db = postgres(pool);
                await run(db as unknown as PostgresDBClient, migrationsFolder => migratePostgres(db, { migrationsFolder }));
            } finally {
                await pool.end();
                await admin.query('DROP DATABASE ' + name);
            }
        } finally {
            await admin.end();
        }
    });
}

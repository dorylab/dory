import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const directory = await mkdtemp(join(tmpdir(), 'dory-report-refresh-'));
process.env.DB_TYPE = 'pglite';
process.env.PGLITE_DB_PATH = join(directory, 'db');
process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = join(directory, 'artifacts');

const { getClient } = await import('@dory/database/postgres/client');
const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
const { getDBService } = await import('@dory/database');
const schema = await import('@dory/database/postgres/schemas');
const { destroyDriverPool } = await import('@dory/drivers/core');
const { ensureConnectionPoolForUser } = await import('@/lib/connection/utils');
const { saveWorkDraft } = await import('@/lib/server/work-documents');
const { resolveOrganizationAccess } = await import('@/lib/server/authz');
const { executeSqlActionStream } = await import('@/lib/actions/server/domains/query/execute-operation');
const { validateRefreshQuery, refreshReport, reportRefreshAction } = await import('@/lib/actions/server/domains/report/refresh');

test('refresh rejects writes, calls, locking reads, unsafe function calls and client SQL', async () => {
    await validateRefreshQuery('WITH orders AS (SELECT 1 AS amount) SELECT sum(amount) FROM orders;');
    for (const sql of [
        'delete from t',
        'select 1; select 2',
        'with removed as (delete from t returning id) select id from removed',
        'select 1 into t',
        'select * from t for update',
        "select nextval('seq')",
        "select read_csv('file')",
        'select * from dangerous()',
    ])
        await assert.rejects(validateRefreshQuery(sql), /read-only SELECT/);
    assert.equal(reportRefreshAction.inputSchema.safeParse({ documentId: 'd', revision: 1, requestId: randomUUID(), sql: 'SELECT 1' }).success, false);
});

test('manual refresh revalidates permissions and commits a complete batch once, preserving previous snapshots', async () => {
    const path = join(directory, 'orders.sqlite');
    const data = new DatabaseSync(path);
    let poolId: string | undefined;
    try {
        const database = await getClient();
        await migrate(database as unknown as PgliteDatabase, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
        const db = await getDBService();
        const owner = { organizationId: 'reports-org', userId: 'reports-user' };
        await database.insert(schema.user).values({ id: owner.userId, name: 'Owner', email: 'refresh@example.test' });
        await database.insert(schema.organizations).values({ id: owner.organizationId, name: 'Reports', ownerUserId: owner.userId });
        await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
        const connectionId = 'orders';
        await database.insert(schema.connections).values({ id: connectionId, organizationId: owner.organizationId, type: 'sqlite', engine: 'sqlite', name: 'Orders', path });
        data.exec('CREATE TABLE orders (amount INTEGER); INSERT INTO orders VALUES (12); CREATE TABLE monthly (total INTEGER); INSERT INTO monthly VALUES (10);');
        const { entry } = await ensureConnectionPoolForUser(owner.userId, owner.organizationId, connectionId);
        poolId = entry.config.id;
        const access = (await resolveOrganizationAccess(owner.organizationId, owner.userId))!;
        const ctx: Parameters<typeof refreshReport>[0] = {
            ...owner,
            access,
            actor: { type: 'user', id: owner.userId, scopes: ['query:read', 'write'] },
            services: { db },
            runtime: 'web',
        };
        const ids: string[] = [];
        for (const sql of ['SELECT SUM(amount) AS revenue FROM orders', 'SELECT * FROM monthly']) {
            const result = await executeSqlActionStream(
                ctx,
                { sql, connectionId, database: 'main', limit: null, sessionId: randomUUID(), source: 'report-workspace' },
                { onEvent: () => undefined },
            );
            assert.equal(result.queryResultSets[0].status, 'success');
            ids.push('artifact_' + result.queryResultSets[0].resultSetId);
        }
        const scope = { connectionIds: [connectionId] };
        const doc = await db.workDocuments.create({
            ...owner,
            chatId: null,
            creationKey: 'refresh',
            scope,
            title: 'Revenue',
            content: { markdown: '', visuals: [], knowledge: [], evidence: [] },
        });
        const target = { ...owner, documentId: doc.id };
        const saved = await saveWorkDraft(db, {
            ...target,
            expectedRevision: doc.revision,
            scope,
            source: 'user',
            draft: {
                title: doc.title,
                format: 'restricted-mdx',
                markdown: 'Revenue',
                body: '[Original](dory://evidence/' + ids[0] + ')\n\n<Metric source="total" />\n\n<DataTable source="detail" />\n\n<DataTable source="monthly" />',
                status: 'ready',
                visuals: [
                    { id: 'total', type: 'metric', evidenceId: ids[0], title: 'Revenue', metric: { column: 'revenue', rowIndex: 0 } },
                    { id: 'detail', type: 'table', evidenceId: ids[0], title: 'Details' },
                    { id: 'monthly', type: 'table', evidenceId: ids[1], title: 'Monthly' },
                ],
            },
        });
        const input = { documentId: doc.id, revision: saved.revision, requestId: randomUUID() };
        await assert.rejects(refreshReport({ ...ctx, actor: { ...ctx.actor, type: 'agent' } }, input), /denied/);
        await assert.rejects(
            refreshReport({ ...ctx, access: { ...access, permissions: { ...access.permissions, sql: { ...access.permissions.sql, read: false } } } }, input),
            /denied/,
        );
        await assert.rejects(refreshReport({ ...ctx, actor: { ...ctx.actor, metadata: { allowedConnectionIds: [] } } }, input), /unavailable/);
        data.exec('INSERT INTO orders VALUES (23); ALTER TABLE monthly ADD COLUMN changed INTEGER;');
        await assert.rejects(refreshReport(ctx, input), /fields changed/);
        assert.deepEqual((await db.workDocuments.get(target)).content, saved.content);
        data.exec('ALTER TABLE monthly DROP COLUMN changed; INSERT INTO monthly VALUES (25);');
        const receipt = await refreshReport(ctx, input);
        assert.equal(receipt.revision, saved.revision + 1);
        const current = await db.workDocuments.get(target);
        const [total, detail, monthly] = current.content.visuals;
        assert.equal(total.evidenceId, detail.evidenceId);
        assert.notEqual(total.evidenceId, ids[0]);
        assert.equal(Number(current.content.evidence.find(e => e.artifactId === total.evidenceId)?.rows[0].revenue), 35);
        assert.equal(current.content.evidence.find(e => e.artifactId === monthly.evidenceId)?.rows.length, 2);
        assert.equal(Number(current.content.evidence.find(e => e.artifactId === ids[0])?.rows[0].revenue), 12);
        assert.deepEqual((await db.workDocuments.getVersion({ ...target, revision: saved.revision })).content, saved.content);
        assert.deepEqual(await refreshReport(ctx, input), receipt);
        await assert.rejects(refreshReport(ctx, { ...input, requestId: randomUUID() }), /latest saved/);
        const desktop = await refreshReport({ ...ctx, runtime: 'desktop' }, { ...input, revision: receipt.revision, requestId: randomUUID() });
        assert.equal(desktop.revision, receipt.revision + 1);
    } finally {
        if (poolId) await destroyDriverPool(poolId);
        data.close();
        await resetPgliteClient();
        await rm(directory, { recursive: true, force: true });
    }
});

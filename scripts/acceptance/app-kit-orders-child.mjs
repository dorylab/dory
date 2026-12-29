// Forked by the temporary Main above with the same IPC contract as the standalone server.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile, writeFile } from 'node:fs/promises';
import { and, eq } from 'drizzle-orm';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

const [base, boot] = process.argv.slice(2);
assert.ok(boot === 'seed' || boot === 'restart');
const persisted = join(base, 'knowledge-test.json');
const owner = { organizationId: 'org', userId: 'user' };
const connectionId = 'app_orders';
const contentText = '# Revenue\n\nOnly valid orders count.';
async function stage(stage) {
    const ready = once(process, 'message', { signal: AbortSignal.timeout(5000) });
    process.send({ type: 'orders:test-stage', stage });
    assert.deepEqual((await ready)[0], { type: 'orders:ready', stage });
}
const require = createRequire(import.meta.url);
const id = require.resolve('server-only');
require.cache[id] = { id, filename: id, loaded: true, exports: {} };
Object.assign(process.env, {
    DB_TYPE: 'pglite',
    PGLITE_DB_PATH: join(base, 'db'),
    DORY_DESKTOP_USER_DATA_PATH: base,
    DORY_ARTIFACTS_FILESYSTEM_DIR: join(base, 'artifacts'),
    DORY_LOCAL_FILES_STORAGE_DIR: join(base, 'files'),
});
const { getClient } = await import('@dory/database/postgres/client');
const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
const schema = await import('@dory/database/postgres/schemas');
const database = await getClient();
try {
    await migrate(drizzle(database.$client), { migrationsFolder: '../../packages/database/src/pglite/migrations' });
    const db = await (await import('@dory/database')).getDBService();
    const { runPluginRead } = await import('../../apps/web/lib/server/plugin-results.ts');
    const { resolveBackgroundAccess } = await import('../../apps/web/lib/server/authz/background.ts');
    const { writeDesktopAuthSnapshot } = await import('../../apps/web/lib/auth/desktop-auth-snapshot.ts');
    function signIn(userId, activeOrganizationId) {
        assert.ok(
            writeDesktopAuthSnapshot({
                sessionBinding: 'temporary-session',
                user: { id: userId, name: 'User', email: null, emailVerified: false, image: null, isAnonymous: true },
                activeOrganizationId,
                organization: { id: activeOrganizationId, name: 'Test', slug: 'test' },
            }),
        );
    }
    const checks = db.knowledge.schemaChecks;
    if (boot === 'seed') {
        signIn(owner.userId, owner.organizationId);
        await database.insert(schema.user).values({ id: 'user', name: 'User', email: 'user@example.test', isAnonymous: true });
        await database.insert(schema.organizations).values({ id: 'org', name: 'Test', ownerUserId: 'user' });
        await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
        const access = await resolveBackgroundAccess(db, 'org', 'user');
        assert.ok(access);
        const requestId = randomUUID();
        const chatId = randomUUID();
        const analysisScope = { connectionIds: [connectionId], connectionMode: 'manual' };
        await db.chat.createGlobalSession({ ...owner, id: chatId, metadata: { analysisScope } });
        const { workId } = await db.works.startChatTurn({ ...owner, requestId, externalSessionId: 'chat:' + chatId, metadata: { source: 'internal_chat', chatId, analysisScope } });
        const after = [];
        const ctx = {
            ...owner,
            access,
            actor: { type: 'user', id: owner.userId, scopes: ['read', 'write'] },
            services: { db, defer: task => after.push(task) },
            runtime: 'desktop',
            locale: 'en',
            requestId,
        };
        const read = async (method, fields) => {
            const input = { workId, connectionId, operation: 'read', method, args: JSON.stringify({ table: 'orders', ...fields }) };
            const { output } = await runPluginRead(ctx, input, [connectionId]);
            assert.equal(output.limited, false);
            const full = await db.resultSets.readRows({ ...owner, resultSetId: output.resultSetId, limit: 200 });
            assert.equal(full.rows.length, output.rowCount);
            assert.equal(output.pluginSource.scope, 'complete');
            return { output, rows: full.rows };
        };
        const { rows } = await read('monthly', { status: 'valid' });
        assert.equal(rows.length, 12);
        assert.equal(
            rows.reduce((sum, row) => sum + row.amount, 0),
            144000,
        );
        const stores = await read('stores', { month: '2025-01' });
        assert.equal(stores.output.previewTruncated, true);
        assert.equal(stores.output.rows.length, 50);
        assert.equal(new Set(stores.rows.map(row => row.store)).size, 120);
        assert.equal(
            stores.rows.reduce((sum, row) => sum + row.amount, 0),
            12000,
        );
        console.log('Electron Work IPC and PGlite read-back passed', stores.output.pluginSource.driverId);
        for (const task of after.splice(0)) await task();
        const { executeAction } = await import('../../apps/web/lib/actions/server/execute.ts');
        const { data: model } = await executeAction(ctx, 'knowledge.create', { name: 'Orders', connectionIds: [connectionId] });
        const scope = { ...owner, knowledgeModelId: model.id, connectionId };
        for (const task of after.splice(0)) await task();
        const baseline = await checks.read(scope);
        assert.equal(baseline.schemaFailure, null);
        assert.equal(baseline.schemaInspection.current[0].database, '');
        assert.equal(baseline.schemaInspection.current[0].name, 'orders');
        const { schema: fields } = baseline.schemaInspection.current[0];
        assert.equal(fields.coverage, 'complete');
        assert.equal(fields.origin, 'declared');
        assert.ok(fields.columns.some(field => field.name === 'amount'));
        const doc = await db.knowledge.createKnowledgeSource({ ...scope, fileName: 'Revenue.md', contentText, createdBy: owner.userId });
        await executeAction(ctx, 'knowledge.scheduleSchema', { knowledgeModelId: model.id, connectionId, daily: true });
        // Age the fixture's deadline to model several missed days while the app was closed.
        const links = schema.knowledgeModelSources;
        await database
            .update(links)
            .set({ schemaNextCheckAt: new Date(Date.now() - 3 * 86_400_000) })
            .where(and(eq(links.knowledgeModelId, model.id), eq(links.connectionId, connectionId)));
        assert.equal((await checks.due()).length, 1);
        await writeFile(persisted, JSON.stringify({ knowledgeModelId: model.id, sourceId: doc.id, checkedAt: baseline.schemaCheckedAt, processId: process.pid }));
    } else {
        const { knowledgeModelId, sourceId, checkedAt, processId } = JSON.parse(await readFile(persisted, 'utf8'));
        assert.notEqual(process.pid, processId);
        const scope = { ...owner, connectionId, knowledgeModelId };
        const { runKnowledgeChecks } = await import('../../apps/web/lib/server/knowledge-schema-checks.ts');
        const { openKnowledgeCatalog } = await import('../../apps/web/lib/server/knowledge-metadata.ts');
        const { startKnowledgeConnectorWorker, stopKnowledgeConnectorWorker } = await import('../../apps/web/lib/server/knowledge-connector-worker.ts');
        assert.equal((await checks.due()).length, 1);
        const baseline = await checks.read(scope);
        assert.equal(baseline.schemaCheckedAt.toISOString(), checkedAt);
        // Start with the saved Desktop session. Only the real maintenance worker initiates this read.
        startKnowledgeConnectorWorker();
        try {
            const deadline = Date.now() + 60000;
            for (;;) {
                const row = await checks.read(scope);
                if (!row.schemaLeaseToken && row.schemaCheckedAt > baseline.schemaCheckedAt) {
                    assert.equal(row.schemaFailure, null);
                    assert.ok(row.schemaNextCheckAt > new Date());
                    assert.deepEqual(row.schemaInspection.current, baseline.schemaInspection.current);
                    break;
                }
                assert.ok(Date.now() < deadline, 'desktop catch-up timed out');
                await delay(100);
            }
            await runKnowledgeChecks(db);
            assert.deepEqual(await checks.due(), []);
        } finally {
            stopKnowledgeConnectorWorker();
        }
        await stage('switched');
        for (const [user, org] of [
            ['other', 'org'],
            ['user', 'other-org'],
        ]) {
            signIn(user, org);
            await checks.configure(scope, owner.userId);
            await runKnowledgeChecks(db);
            const row = await checks.read(scope);
            assert.equal(row.schemaFailure, 'unavailable');
            assert.deepEqual(row.schemaInspection, baseline.schemaInspection);
        }
        signIn(owner.userId, owner.organizationId);
        await stage('revoked');
        await checks.configure(scope, owner.userId);
        await runKnowledgeChecks(db);
        const failed = await checks.read(scope);
        assert.equal(failed.schemaFailure, 'unavailable');
        assert.deepEqual(failed.schemaInspection, baseline.schemaInspection);
        await assert.rejects(openKnowledgeCatalog(db, scope, { write: true }), error => error.code === 403);
        const doc = await db.knowledge.getKnowledgeSource({ ...scope, id: sourceId });
        assert.equal(doc.contentText, contentText);
        assert.equal(doc.currentRevision, 1);
    }
} finally {
    await resetPgliteClient();
}

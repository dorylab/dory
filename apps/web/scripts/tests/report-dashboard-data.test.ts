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
const directory = await mkdtemp(join(tmpdir(), 'dory-report-explore-'));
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
const { listReportEditReviews, decideReportEdit } = await import('@/lib/server/report-edit-review');
const { layoutExport } = await import('@/lib/work-documents/report-layout');
const { reportEmbeds } = await import('@/lib/work-documents/report-core');
const { marginPreset } = await import('@/lib/work-documents/report-simulation');
const { resolveOrganizationAccess } = await import('@/lib/server/authz');
const { executeSqlActionStream } = await import('@/lib/actions/server/domains/query/execute-operation');
const { exploreReport, parameterizedReportQuery, reportExploreAction, supportsDashboardQuery } = await import('@/lib/actions/server/domains/report/explore');
for (const dialect of ['duckdb', 'postgres', 'clickhouse'] as const) {
    const port = dialect === 'duckdb' ? undefined : Number(process.env[dialect === 'postgres' ? 'DORY_TEST_PG_PORT' : 'DORY_TEST_CLICKHOUSE_PORT']);
    test('dashboard bindings stream exact result rows from ' + dialect, { skip: dialect !== 'duckdb' && !port }, async () => {
        const { getDriver } = await import('@dory/drivers/core');
        const { buildStoredConnectionConfig } = await import('@dory/drivers/config');
        const { registerDatabaseDrivers } = await import('@dory/drivers/database/register');
        const { recordBatchToSerializableRows } = await import('@dory/data-plane');
        registerDatabaseDrivers();
        const Driver = await getDriver(dialect);
        assert.ok(Driver);
        const username = dialect === 'postgres' ? 'postgres' : 'default';
        const config = buildStoredConnectionConfig(
            { id: 'dashboard-' + dialect, type: dialect, host: '127.0.0.1', port, database: username, path: join(directory, 'read.duckdb'), options: { createIfMissing: true } },
            { id: 'local', username, password: process.env.DORY_TEST_READER_PASSWORD ?? '' },
        );
        const driver = new Driver(config);
        try {
            await driver.init();
            const source = {
                sql: "SELECT '杭州' AS city, '2026-01-10' AS booked UNION ALL SELECT '苏州', '2026-01-01' UNION ALL SELECT '杭州', '2026-01-01'",
                columns: ['city', 'booked'],
                connectionId: 'test',
                connectionName: null,
                artifactId: 'a',
                runId: null,
                title: 'Sales',
                rows: [],
                rowCount: 0,
                truncated: false,
                capturedAt: 'now',
            };
            const query = parameterizedReportQuery(dialect, source, [
                { column: 'city', values: ['杭州', "H' OR 1=1 --"] },
                { column: 'booked', values: [], from: '2026-01-02', through: '2026-01-10' },
            ]);
            const stream = await driver.readQuery({ ...query, context: { statementTimeoutMs: 20_000, queryId: randomUUID() } }, { batchRows: 1000, batchBytes: 1_048_576 });
            try {
                const rows: Record<string, unknown>[] = [];
                for await (const batch of stream.batches()) rows.push(...recordBatchToSerializableRows(batch));
                assert.deepEqual(
                    rows.map(row => ({ ...row })),
                    [{ city: '杭州', booked: '2026-01-10' }],
                );
            } finally {
                await stream.close();
            }
        } finally {
            await driver.close();
        }
    });
}
test('bound dashboard queries accept only exact retained fields and bind values by dialect', () => {
    const source = {
        sql: 'SELECT city FROM sales',
        columns: ['city'],
        connectionId: 'test',
        connectionName: null,
        artifactId: 'a',
        runId: null,
        title: 'Sales',
        rows: [],
        rowCount: 0,
        truncated: false,
        capturedAt: 'now',
    };
    assert.equal(supportsDashboardQuery('mongo-plugin'), false);
    assert.equal(supportsDashboardQuery('web-data'), false);
    const hostile = "H' OR 1=1 --";
    for (const [driver, param] of [
        ['postgres', '$1'],
        ['duckdb', '?'],
        ['sqlite', '?'],
        ['clickhouse', '{p1:String}'],
    ] as const) {
        const query = parameterizedReportQuery(driver, source, [{ column: 'city', values: [hostile] }]);
        assert.ok(query.sql.includes(param));
        assert.ok(!query.sql.includes(hostile));
        assert.deepEqual(query.params, driver === 'clickhouse' ? { p1: hostile } : [hostile]);
    }
    assert.throws(() => parameterizedReportQuery('sqlite', source, [{ column: 'absent', values: ['x'] }]));
    assert.throws(() => parameterizedReportQuery('sqlite', { ...source, sql: 'SELECT 1;SELECT 2' }, []));
    assert.equal(
        reportExploreAction.inputSchema.safeParse({
            documentId: 'd',
            revision: 1,
            artifactId: 'a',
            snapshotId: 's',
            componentId: 'x',
            mode: 'requery',
            filters: [],
            sql: 'select 1',
        }).success,
        false,
    );
});
test('an authorized retained result can be explored past the preview; live queries are explicit, cancellable and ephemeral', async () => {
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
        data.exec(
            'CREATE TABLE orders (amount INTEGER); WITH RECURSIVE c(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM c WHERE x<1201) INSERT INTO orders SELECT x FROM c; CREATE TABLE monthly (total INTEGER); INSERT INTO monthly VALUES (10);',
        );
        const { entry } = await ensureConnectionPoolForUser(owner.userId, owner.organizationId, connectionId);
        poolId = entry.config.id;
        const access = (await resolveOrganizationAccess(owner.organizationId, owner.userId))!;
        const ctx: Parameters<typeof exploreReport>[0] = {
            ...owner,
            access,
            actor: { type: 'user', id: owner.userId, scopes: ['query:read', 'write'] },
            services: { db },
            runtime: 'web',
        };
        const ids: string[] = [];
        for (const sql of ['SELECT amount FROM orders']) {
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
                status: 'ready',
                format: 'restricted-mdx',
                markdown: 'Sales',
                layouts: {
                    version: 1,
                    defaultLayout: 'dashboard',
                    dashboardFilters: [{ id: 'amount_filter', kind: 'category', column: 'amount', label: 'Amount' }],
                    dashboard: [{ id: 'v_0_orders' }],
                },
                body: '<DataTable source="orders" />',
                visuals: [{ id: 'orders', type: 'table', title: 'Orders', evidenceId: ids[0], allowSubset: true }],
            },
        });
        const source = saved.content.evidence[0];
        assert.ok(source.rows.length < 1201);
        const input = {
            documentId: doc.id,
            revision: saved.revision,
            componentId: 'orders',
            artifactId: source.artifactId,
            snapshotId: source.snapshotId!,
            mode: 'retained' as const,
            filters: [{ column: 'amount', values: ['1201'] }],
        };
        process.env.DORY_WORK_REPORT_DISABLED_STAGES = 'P3';
        try {
            await assert.rejects(exploreReport(ctx, input), /P3/);
            await assert.rejects(exploreReport({ ...ctx, runtime: 'desktop' }, { ...input, mode: 'requery' }), /P3/);
        } finally {
            delete process.env.DORY_WORK_REPORT_DISABLED_STAGES;
        }
        const all = await exploreReport(ctx, { ...input, filters: [] });
        assert.equal(all.rows.length, 1201);
        assert.equal((await exploreReport(ctx, input)).rows.length, 1);
        data.exec('INSERT INTO orders VALUES(1201);');
        const live = { ...input, placementId: 'v_0_orders', mode: 'requery' as const };
        await assert.rejects(exploreReport(ctx, { ...live, placementId: 'v_0_other' }), /denied/);
        await assert.rejects(exploreReport(ctx, { ...live, filters: [{ column: 'amount', values: [], from: '2026-07-01' }] }), /denied/);
        assert.equal((await exploreReport(ctx, live)).rows.length, 2);
        assert.equal((await exploreReport({ ...ctx, runtime: 'desktop' }, input)).rows.length, 1);
        assert.equal((await exploreReport(ctx, { ...live, filters: [{ column: 'amount', values: ["1' OR 1=1 --"] }] })).rows.length, 0);
        await assert.rejects(exploreReport(ctx, { ...live, filters: [] }), /filter/);
        await assert.rejects(exploreReport({ ...ctx, signal: AbortSignal.abort() }, live));
        await assert.rejects(exploreReport({ ...ctx, actor: { ...ctx.actor, metadata: { allowedConnectionIds: [] } } }, input), /denied/);
        await assert.rejects(
            exploreReport({ ...ctx, access: { ...access, permissions: { ...access.permissions, sql: { ...access.permissions.sql, read: false } } } }, live),
            /denied/,
        );
        await assert.rejects(exploreReport(ctx, { ...input, snapshotId: 'missing' }));
        await assert.rejects(exploreReport(ctx, { ...input, componentId: 'another' }));
        await assert.rejects(
            exploreReport({ ...ctx, access: { ...access, permissions: { ...access.permissions, data: { ...access.permissions.data, read: false } } } }, input),
            /denied/,
        );
        data.exec('WITH RECURSIVE c(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM c WHERE x < 25001) INSERT INTO orders SELECT 1201 FROM c;');
        await assert.rejects(exploreReport(ctx, live), /25,000 rows|incomplete/);
        const formula = marginPreset('amount', 'amount');
        formula.outputs = [formula.outputs[0]];
        const turn = { ...target, requestId: 'add-slider' };
        await db.workDocuments.stageAgent({
            ...turn,
            expectedRevision: saved.revision,
            title: saved.title,
            status: 'ready',
            scope,
            content: { ...saved.content, visuals: saved.content.visuals.map(visual => ({ ...visual, simulation: formula })) },
        });
        const staged = await db.workDocuments.finishAgent(turn);
        assert.ok('pendingReview' in staged);
        const {
            edits: [review],
        } = await listReportEditReviews(db, access, doc.id, turn.requestId);
        assert.ok(!('unavailable' in review));
        assert.ok(review.reasons.includes('fields'));
        assert.equal(review.before.visuals[0].simulation, undefined);
        assert.deepEqual(review.after.visuals[0].simulation, formula);
        assert.equal((await db.workDocuments.get(target)).content.visuals[0].simulation, undefined);
        assert.equal((await db.workDocuments.get(target)).revision, saved.revision);
        const approval = { action: 'approve', token: review.token, requestId: turn.requestId };
        const approved = await decideReportEdit(db, access, doc.id, approval);
        assert.deepEqual((await db.workDocuments.get(target)).content.visuals[0].simulation, formula);
        assert.deepEqual(await decideReportEdit(db, access, doc.id, approval), approved);
        await assert.rejects(exploreReport(ctx, live), /latest report/);
        const existing = await db.workDocuments.get(target);
        const detached = await saveWorkDraft(db, {
            ...target,
            scope,
            source: 'user',
            expectedRevision: existing.revision,
            draft: {
                title: doc.title,
                status: 'ready',
                format: 'restricted-mdx',
                markdown: 'Summary',
                body: 'Summary',
                visuals: existing.content.visuals,
                layouts: { version: 1, defaultLayout: 'dashboard', dashboard: [{ id: 'v_0_orders' }] },
            },
        });
        assert.equal(detached.content.evidence.length, 1);
        assert.equal(detached.content.visuals[0].simulation?.outputs[0].formula, formula.outputs[0].formula);
        const reopened = await db.workDocuments.getVersion({ ...target, revision: detached.revision });
        const view = {
            ...reopened,
            archivedAt: reopened.archivedAt?.toISOString() ?? null,
            createdAt: reopened.createdAt.toISOString(),
            updatedAt: reopened.updatedAt.toISOString(),
        };
        assert.equal(layoutExport(view, 'document').content.evidence.length, 0);
        assert.equal(layoutExport(view, 'dashboard').content.evidence.length, 1);
        assert.equal((await exploreReport(ctx, { ...input, filters: [], revision: detached.revision })).rows.length, 1201);
        await assert.rejects(exploreReport(ctx, { ...live, revision: detached.revision }), /denied/);

        const linked = await saveWorkDraft(db, {
            ...target,
            scope,
            source: 'user',
            expectedRevision: detached.revision,
            draft: {
                title: doc.title,
                status: 'ready',
                format: 'restricted-mdx',
                markdown: 'Orders',
                body: '<DataTable source="orders" />\n\n<Metric source="summary" />',
                visuals: [
                    ...detached.content.visuals,
                    { id: 'summary', type: 'metric', title: 'Summary', metric: { column: 'amount', rowIndex: 0 }, evidenceId: source.artifactId, allowSubset: true },
                ],
                layouts: {
                    version: 1,
                    defaultLayout: 'dashboard',
                    dashboardPages: [
                        { id: 'totals', label: 'Totals' },
                        { id: 'rows', label: 'Rows' },
                        { id: 'private', label: 'Private', hidden: true },
                    ],
                    dashboardFilters: [{ id: 'filter', label: 'Order size', column: 'order_size', kind: 'category', pageId: 'totals', allowed: ['1'] }],
                    dashboard: [
                        {
                            id: 'v_0_summary',
                            pageId: 'totals',
                            binding: { sourceVisualId: 'orders', metric: { mode: 'sum', numerator: 'amount' }, filters: [{ filterId: 'filter', column: 'amount' }] },
                        },
                        { id: 'v_0_orders', pageId: 'rows' },
                    ],
                },
            },
        });
        const mapped = {
            ...live,
            revision: linked.revision,
            snapshotId: linked.content.evidence[0].snapshotId!,
            placementId: 'v_0_summary',
            filters: [{ column: 'amount', values: ['1'] }],
        };
        assert.equal((await exploreReport(ctx, mapped)).rows.length, 1);
        await assert.rejects(exploreReport(ctx, { ...mapped, filters: [{ column: 'amount', values: ['2'] }] }), /denied/);
        await assert.rejects(exploreReport(ctx, { ...mapped, placementId: 'v_0_orders' }), /denied/);

        // Same SQL and artifact, different semantics. Confirm a percentage correction only once.
        const kpi = await executeSqlActionStream(
            ctx,
            {
                sql: 'SELECT 461860.4 AS total_gross_profit, 65.63 AS gross_margin_pct',
                connectionId,
                database: 'main',
                limit: null,
                sessionId: randomUUID(),
                source: 'report-workspace',
            },
            { onEvent: () => undefined },
        );
        const measureId = 'artifact_' + kpi.queryResultSets[0].resultSetId;
        const blank = await db.workDocuments.create({
            ...owner,
            chatId: null,
            scope,
            creationKey: 'margin',
            title: 'Margin',
            content: { markdown: '', visuals: [], evidence: [], knowledge: [] },
        });
        const marginTarget = { ...owner, documentId: blank.id };
        const original = await saveWorkDraft(db, {
            ...marginTarget,
            expectedRevision: blank.revision,
            scope,
            source: 'user',
            draft: {
                title: 'Margin',
                status: 'ready',
                format: 'restricted-mdx',
                markdown: 'Margin',
                body: '<Metric source="margin" />',
                visuals: [
                    {
                        id: 'margin',
                        title: 'Margin',
                        type: 'metric',
                        evidenceId: measureId,
                        metric: { column: 'total_gross_profit', rowIndex: 0, format: 'percent', precision: 2, percentScale: 'whole' },
                    },
                ],
            },
        });
        const visuals = original.content.visuals.map(item => ({ ...item, metric: { ...item.metric!, column: 'gross_margin_pct' } }));
        const propose = async (requestId: string) => {
            const edit = { ...marginTarget, requestId };
            await db.workDocuments.stageAgent({
                ...edit,
                scope,
                title: original.title,
                status: 'ready',
                expectedRevision: original.revision,
                content: { ...original.content, visuals, embeds: reportEmbeds(visuals, original.content.evidence) },
            });
            const pending = await db.workDocuments.finishAgent({ ...edit, targetVisualId: 'margin' });
            assert.ok('pendingReview' in pending);
            const {
                edits: [proposal],
            } = await listReportEditReviews(db, access, blank.id, requestId);
            assert.ok(!('unavailable' in proposal));
            assert.ok(proposal.reasons.includes('fields'));
            assert.equal(proposal.before.visuals[0].values[0].display, '461,860.40%');
            assert.equal(proposal.after.visuals[0].values[0].display, '65.63%');
            assert.deepEqual(
                proposal.after.visuals[0].placements.map(item => item.layout),
                ['document', 'dashboard', 'slides'],
            );
            assert.equal((await db.workDocuments.get(marginTarget)).content.visuals[0].metric?.column, 'total_gross_profit');
            return { token: proposal.token, requestId };
        };
        await decideReportEdit(db, access, blank.id, { action: 'discard', ...(await propose('reject')) });
        assert.equal((await db.workDocuments.get(marginTarget)).revision, original.revision);
        const approvalRequest = { action: 'approve', ...(await propose('confirm')) };
        const corrected = await decideReportEdit(db, access, blank.id, approvalRequest);
        assert.equal(corrected.revision, original.revision + 1);
        assert.deepEqual(await decideReportEdit(db, access, blank.id, approvalRequest), corrected);
        assert.equal((await db.workDocuments.get(marginTarget)).content.visuals[0].metric?.column, 'gross_margin_pct');
    } finally {
        if (poolId) await destroyDriverPool(poolId);
        data.close();
        await resetPgliteClient();
        await rm(directory, { recursive: true, force: true });
    }
});

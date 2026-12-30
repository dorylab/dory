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

process.env.DORY_REPORT_PUBLIC_URL = 'https://reports.example.test';
process.env.DS_SECRET_KEY = Buffer.alloc(32, 5).toString('base64');
const { getClient } = await import('@dory/database/postgres/client');
const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
const { getDBService } = await import('@dory/database');
const schema = await import('@dory/database/postgres/schemas');
const { destroyDriverPool } = await import('@dory/drivers/core');
const { ensureConnectionPoolForUser } = await import('@/lib/connection/utils');
const { saveWorkDraft } = await import('@/lib/server/work-documents');
const { resolveOrganizationAccess } = await import('@/lib/server/authz');
const { executeSqlActionStream } = await import('@/lib/actions/server/domains/query/execute-operation');
import type { refreshReport } from '@/lib/actions/server/domains/report/refresh';

import { eq } from 'drizzle-orm';
import type { DeliveryPlan } from '@dory/shared/types/report-automation';
import { reportSlot } from '@dory/shared/utils/report-cadence';
const { executeClaim } = await import('@/lib/server/report-automation/worker');
const { generatePreview, renderFiles } = await import('@/lib/server/report-automation/delivery');
const { webhook, receipt, channelBody, resolveTarget } = await import('@/lib/server/report-automation/transport');
const { scheduleCommand, schedules } = await import('@/lib/server/report-automation/manage');
const { publishReport } = await import('@/lib/server/report-shares');
const { publishableItems } = await import('@/lib/work-documents/report-publication');
const cadence = { frequency: 'daily' as const, hour: 9, minute: 0, weekday: 1, zone: 'UTC' };
test('report jobs on real SQLite and application persistence', async t => {
    const path = join(directory, 'orders.sqlite');
    const data = new DatabaseSync(path);
    let poolId: string | undefined;
    try {
        const database = await getClient();
        await migrate(database as unknown as PgliteDatabase, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
        const db = await getDBService();
        const owner = { organizationId: 'reports-org', userId: 'reports-user' };
        await database.insert(schema.user).values({ id: owner.userId, name: 'Owner', email: 'refresh@example.test' });
        await database.insert(schema.user).values({ id: 'admin', name: 'Admin', email: 'admin@example.test' });
        await database.insert(schema.organizations).values({ id: owner.organizationId, name: 'Reports', ownerUserId: 'admin' });
        await database.insert(schema.organizationMembers).values({ ...owner, role: 'admin', status: 'active' });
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
        await t.test('snapshot charts aggregate only the batch values without creating a result artifact', async () => {
            const chart = await db.resultSets.readSnapshotChart(
                { xKey: 'city', yKey: 'sum:revenue', chartType: 'bar' },
                [{ name: 'city' }, { name: 'revenue', logicalType: 'number' }],
                [
                    { city: '杭州', revenue: 25 },
                    { city: '杭州', revenue: 10 },
                ],
            );
            assert.equal(chart.data.length, 1);
            assert.equal(chart.data[0].xLabel, '杭州');
            assert.ok(Object.values(chart.data[0]).some(value => Number(value) === 35));
        });
        const viewer = { ...owner, admin: true };
        const signal = AbortSignal.timeout(90000);
        const repo = db.reportAutomation;
        const revision = saved.revision;
        const source = { documentId: doc.id, revision };
        const form = {
            ...source,
            name: 'Orders',
            cadence,
            bindings: [{ connectionId, identityId: '' }],
            channel: 'inbox',
            formats: ['link'],
            template: '',
            target: '',
            groupApproved: false,
        };
        const run = async (id: string) => {
            const job = await repo.get({ ...viewer, id });
            await repo.change({ ...viewer, id, action: 'run', expected: job.updatedAt });
            const claims = await Promise.all([repo.claim(), repo.claim()]);
            assert.equal(claims.filter(Boolean).length, 1);
            const claim = claims.find(c => !!c);
            assert.ok(claim && claim.job.id === id);
            return claim;
        };
        const command = (data: Record<string, unknown>) => scheduleCommand(db, viewer, data, signal);
        await t.test('manual batches are atomic, repeat safely, and preserve saved revisions', async () => {
            const command = { ...source, action: 'snapshot', bindings: form.bindings, requestId: randomUUID(), previousId: null };
            await assert.rejects(scheduleCommand(db, viewer, { ...command, bindings: [] }, signal));
            await assert.rejects(scheduleCommand(db, viewer, { ...command, sql: 'SELECT 1' }, signal));
            await assert.rejects(scheduleCommand(db, { ...viewer, userId: 'admin' }, command, signal));
            await assert.rejects(scheduleCommand(db, viewer, { ...source, action: 'latest' }, signal));
            const first = await scheduleCommand(db, viewer, command, signal);
            assert.ok('content' in first && first.content);
            assert.deepEqual(await scheduleCommand(db, viewer, command, signal), first);
            assert.deepEqual(await scheduleCommand(db, viewer, { ...source, action: 'latest' }, signal), first);
            const view = await schedules(db, viewer, source);
            assert.equal(view.latest?.id, 'manual:' + command.requestId);
            assert.deepEqual(Object.keys((await repo.latestBatchInfo({ ...target, revision }))!).sort(), ['capturedAt', 'id']);
            await assert.rejects(scheduleCommand(db, viewer, { ...command, requestId: randomUUID() }, signal));
            await assert.rejects(repo.saveManualBatch({ ...target, revision, requestId: randomUUID(), content: first.content, previousId: null }));
            assert.equal((await repo.latestBatch({ ...target, revision }))?.id, view.latest?.id);
            assert.equal((await db.workDocuments.get(target)).revision, revision);
        });
        await t.test('bind exact identities only, limit service account grants to admins', async () => {
            assert.deepEqual((await schedules(db, viewer, source)).sources[0]?.identities[0]?.id, '');
            await assert.rejects(command({ ...form, action: 'create', bindings: [{ connectionId, identityId: 'missing' }] }));
            await assert.rejects(scheduleCommand(db, { ...viewer, admin: false }, { ...form, action: 'authorize' }, signal));
            await command({ ...form, action: 'authorize' });
            await command({ ...form, action: 'create' });
        });
        const personal = (await repo.list(viewer))[0];
        const service = (await repo.accounts(owner.organizationId))[0];
        await t.test('P3 blocks refresh writes and refresh claims without advancing due times or losing saved batches', async () => {
            const due = new Date(+personal.nextAt + 1000);
            const before = await repo.latestBatchInfo({ ...target, revision });
            process.env.DORY_WORK_REPORT_DISABLED_STAGES = 'P3';
            try {
                assert.equal(await repo.hasDue(due, 'delivery'), false);
                assert.equal(await repo.hasDue(due, 'refresh'), true);
                assert.equal(await repo.claim(due, 'delivery'), null);
                await assert.rejects(command({ ...form, action: 'create' }), /P3/);
                await assert.rejects(command({ ...source, action: 'snapshot', bindings: form.bindings, requestId: randomUUID(), previousId: before?.id }), /P3/);
                await assert.rejects(command({ action: 'run', id: personal.id, expected: personal.updatedAt.toISOString() }), /P3/);
                assert.ok('content' in (await command({ ...source, action: 'latest' })));
                assert.equal(+(await repo.get({ ...viewer, id: personal.id })).nextAt, +personal.nextAt);
            } finally {
                delete process.env.DORY_WORK_REPORT_DISABLED_STAGES;
            }
        });
        await t.test('missed occurrences coalesce, a dead worker is fenced and a delivered occurrence cannot repeat', async () => {
            const due = new Date(+personal.nextAt + 3 * 86400000 + 1000);
            const one = await repo.claim(due);
            assert.ok(one);
            assert.equal(+one.run.scheduledAt, +due - 1000);
            assert.equal(await repo.claim(due), null);
            const recovered = await repo.claim(new Date(+due + 91000));
            assert.ok(recovered);
            assert.equal(recovered.run.id, one.run.id);
            assert.equal(await repo.pulse(one, new Date(+due + 91100)), false);
            await repo.finish(recovered, { state: 'skipped' }, new Date(+due + 92000));
            assert.equal(await repo.claim(new Date(+due + 93000)), null);
        });
        await t.test('refresh swaps all results together without touching the pinned revision and prose', async () => {
            data.exec('INSERT INTO orders VALUES (23)');
            await executeClaim(db, await run(personal.id));
            const job = await repo.get({ ...viewer, id: personal.id });
            assert.equal(job.reason, null);
            assert.ok(job.lastSuccess);
            const batch = await repo.latestBatch({ ...target, revision });
            assert.ok(batch);
            assert.equal(Number(batch.content.evidence.find(e => e.artifactId === batch.content.visuals[0].evidenceId)?.rows[0].revenue), 35);
            assert.equal(batch.content.markdown, saved.content.markdown);
            assert.deepEqual((await db.workDocuments.get(target)).content, saved.content);
        });
        const items = publishableItems(saved.content, 'document');
        assert.ok(items[0]);
        const publication = { days: 1, layout: 'document', title: 'Revenue', locale: 'en', revision, itemIds: [items[0].placement.id], actions: ['subscribe', 'download'] };
        const { share } = await publishReport(db, access, doc.id, { ...publication, kind: 'organization', follow: true });
        const sub = { ...form, revision: undefined, bindings: [], shareId: share.id, formats: ['link', 'metrics'] };
        await t.test('desktop delivery checks the background identity even when the publisher is a workspace member', async () => {
            const originalProfile = process.env.DORY_STORAGE_PROFILE;
            const originalPath = process.env.DORY_DESKTOP_USER_DATA_PATH;
            process.env.DORY_STORAGE_PROFILE = 'desktop';
            process.env.DORY_DESKTOP_USER_DATA_PATH = directory;
            try {
                const preview = () => command({ ...sub, action: 'preview' });
                await assert.rejects(preview, /Shared content unavailable/);
                await database.update(schema.user).set({ isAnonymous: true }).where(eq(schema.user.id, owner.userId));
                const result = await preview();
                assert.ok('preview' in result && result.preview?.text.includes('35'));
            } finally {
                if (originalProfile === undefined) delete process.env.DORY_STORAGE_PROFILE;
                else process.env.DORY_STORAGE_PROFILE = originalProfile;
                if (originalPath === undefined) delete process.env.DORY_DESKTOP_USER_DATA_PATH;
                else process.env.DORY_DESKTOP_USER_DATA_PATH = originalPath;
                await database.update(schema.user).set({ isAnonymous: false }).where(eq(schema.user.id, owner.userId));
            }
        });
        await t.test('follow subscriptions wait for a successful batch, isolate recipients and stop on revoke', async () => {
            const p = await command({ ...sub, action: 'preview' });
            assert.ok('preview' in p && p.preview?.text.includes('35'));
            await command({ ...sub, action: 'create' });
            const job = (await repo.list(viewer)).find(j => j.plan.kind === 'delivery')!;
            assert.ok(job);
            assert.equal((await repo.list({ ...viewer, admin: false, userId: 'other' })).length, 0);
            const fresh = await run(personal.id);
            await repo.change({ ...viewer, id: job.id, action: 'run', expected: job.updatedAt });
            assert.equal(await repo.claim(), null, 'a second replica must wait for the refresh lease');
            await executeClaim(db, fresh);
            process.env.DORY_WORK_REPORT_DISABLED_STAGES = 'P4';
            try {
                await assert.rejects(command({ ...sub, action: 'preview' }), /P4/);
                await assert.rejects(command({ ...sub, action: 'create' }), /P4/);
                await assert.rejects(publishReport(db, access, doc.id, { ...publication, kind: 'organization' }), /P4/);
                assert.equal(await repo.hasDue(new Date(), 'delivery'), true);
                assert.equal(await repo.claim(new Date(), 'refresh'), null);
                const { processSchedules } = await import('@/lib/server/report-automation/worker');
                await processSchedules(db);
                assert.equal(await repo.hasDue(new Date(), 'delivery'), true);
            } finally {
                delete process.env.DORY_WORK_REPORT_DISABLED_STAGES;
            }
            const next = await repo.claim();
            assert.ok(next && next.job.id === job.id);
            await executeClaim(db, next);
            const [first] = (await repo.list(viewer)).find(j => j.id === job.id)!.runs;
            assert.equal(first.state, 'accepted');
            assert.equal(first.readAt, null);
            const inbox = async () => (await schedules(db, viewer)).jobs.find(j => j.id === job.id)!;
            const listed = await inbox();
            assert.ok(first.finishedAt);
            assert.equal(listed.runs[0].finishedAt, first.finishedAt.toISOString());
            assert.equal(listed.runs[0].readAt, null);
            const read = { action: 'read', id: job.id, expected: listed.updatedAt, runId: first.id };
            const otherAdmin = { ...viewer, userId: 'admin' };
            assert.ok(!(await schedules(db, otherAdmin)).jobs.some(j => j.id === job.id));
            await assert.rejects(scheduleCommand(db, otherAdmin, read, signal));
            assert.equal((await inbox()).runs[0].readAt, null);
            const opened = await command(read);
            assert.ok('preview' in opened && opened.preview?.text.includes('35'));
            await executeClaim(db, await run(job.id));
            const attempts = (await repo.list(viewer)).find(j => j.id === job.id)!.runs;
            assert.equal(attempts[0].state, 'skipped');
            assert.ok(attempts[1].readAt);
            await executeClaim(db, await run(personal.id));
            await executeClaim(db, await run(job.id));
            const more = await inbox();
            const accepted = more.runs.filter(r => r.state === 'accepted');
            assert.equal(accepted.length, 2);
            assert.equal(accepted[0].readAt, null);
            assert.deepEqual(await command({ ...read, expected: more.updatedAt }), opened);
            assert.deepEqual(
                (await inbox()).runs.filter(r => r.state === 'accepted').map(r => !!r.readAt),
                [false, true],
            );
            const pending = await run(job.id);
            await db.reportShares.revoke({ ...target, shareId: share.id });
            await executeClaim(db, pending);
            assert.equal((await repo.get({ ...viewer, id: job.id })).reason, 'access');
            await assert.rejects(command(read));
            assert.equal(
                (await schedules(db, viewer)).jobs.find(j => j.id === job.id)?.runs.some(r => r.state === 'accepted'),
                false,
            );
        });
        await t.test('a lost channel receipt pauses before any retry, sealed endpoints stay server-side', async () => {
            const external = await publishReport(db, access, doc.id, { ...publication, kind: 'link' });
            const grant = await db.reportShares.findGrant({ ...owner, shareId: external.share.id });
            assert.ok(grant);
            const plan: DeliveryPlan = {
                kind: 'delivery',
                channel: 'webhook',
                shareId: grant.id,
                revision,
                grantRevision: grant.grantRevision,
                groupApproved: true,
                follow: false,
                template: '',
                sealedUrl: 'do-not-expose',
                formats: ['link', 'metrics'],
            };
            const job = await repo.create({ ...target, plan, cadence, name: 'External' });
            const prepared = await run(job.id);
            let attempts = 0;
            await executeClaim(db, prepared, async packet => {
                assert.match(packet.preview.text, /12/);
                assert.doesNotMatch(packet.preview.text, /35\.00|SELECT |orders\.sqlite/);
                return async () => {
                    attempts++;
                    throw new Error('lost receipt');
                };
            });
            assert.equal(attempts, 1);
            const after = await repo.get({ ...viewer, id: job.id });
            assert.equal(after.reason, 'unknown');
            assert.equal(after.state, 'paused');
            assert.equal(JSON.stringify(await schedules(db, viewer)).includes('do-not-expose'), false);
            await assert.rejects(repo.change({ ...viewer, id: job.id, action: 'resume', expected: after.updatedAt }), /previous delivery/);
            await repo.acknowledge({ ...viewer, id: job.id, runId: prepared.run.id, read: false });
            await repo.change({ ...viewer, id: job.id, action: 'resume', expected: after.updatedAt });
            const interrupted = await run(job.id);
            await repo.markSending(interrupted);
            await repo.claim(new Date(Date.now() + 93000));
            assert.equal((await repo.get({ ...viewer, id: job.id })).reason, 'unknown');
            await assert.rejects(repo.finish(interrupted, { state: 'accepted' }));
            const withSummary = await generatePreview(db, target, { ...plan, formats: ['link', 'summary'] }, undefined, signal, async () => {
                throw new Error('offline');
            });
            assert.equal(withSummary.warning, 'summary');
            assert.doesNotMatch(withSummary.text, /offline/);
            const linkOnly = await generatePreview(db, target, { ...plan, formats: ['link'] }, undefined, signal, async () => {
                attempts++;
                return 'bad';
            });
            assert.equal(attempts, 1);
            assert.equal(linkOnly.files.length, 0);
        });
        await t.test('failed dependency preserves previous batch, removed personal access pauses while org grant continues', async () => {
            const old = await repo.latestBatch({ ...target, revision });
            assert.ok(old);
            data.exec('ALTER TABLE monthly ADD COLUMN changed INTEGER;INSERT INTO orders VALUES(5)');
            await executeClaim(db, await run(personal.id));
            const failed = await repo.get({ ...viewer, id: personal.id });
            assert.equal(failed.state, 'paused');
            assert.equal((await repo.latestBatch({ ...target, revision }))?.id, old.id);
            data.exec('ALTER TABLE monthly DROP COLUMN changed');
            await repo.change({ ...viewer, id: personal.id, expected: failed.updatedAt, action: 'resume' });
            await command({ ...form, action: 'create', serviceId: service.id });
            await command({ ...form, name: 'Replacement grant', action: 'authorize' });
            const replacement = (await repo.accounts(owner.organizationId)).find(account => account.id !== service.id);
            assert.ok(replacement);
            const org = (await repo.list(viewer)).find(j => j.serviceId === service.id)!;
            assert.ok(org);
            const mine = await run(personal.id);
            await database.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, owner.userId));
            await executeClaim(db, mine);
            assert.equal((await repo.get({ ...viewer, id: personal.id })).state, 'paused');
            await executeClaim(db, await run(org.id));
            const refreshed = await repo.get({ ...viewer, id: org.id });
            assert.equal(refreshed.reason, null);
            assert.ok(refreshed.lastSuccess);
            const batch = await repo.latestBatch({ ...target, revision });
            assert.ok(batch && batch.id !== old.id);
            const pending = await run(org.id);
            await repo.disableAccount({ ...viewer, id: service.id });
            assert.equal(await repo.pulse(pending), false);
            const successor = { ...viewer, userId: 'admin' };
            const stopped = await repo.get({ ...successor, id: org.id });
            assert.equal(stopped.state, 'paused');
            assert.equal((await repo.latestBatch({ ...target, revision }))?.id, batch.id);
            const rotate = { ...form, id: org.id, action: 'rebind', expected: stopped.updatedAt.toISOString(), serviceId: replacement.id, bindings: [] };
            await assert.rejects(scheduleCommand(db, { ...successor, admin: false }, rotate, signal));
            await assert.rejects(scheduleCommand(db, successor, { ...rotate, serviceId: service.id }, signal));
            await scheduleCommand(db, successor, rotate, signal);
            const rebound = await repo.get({ ...successor, id: org.id });
            assert.equal(rebound.state, 'paused');
            assert.equal(rebound.serviceId, replacement.id);
            assert.equal(rebound.changedBy, successor.userId);
            await assert.rejects(repo.finish(pending, { state: 'accepted', content: batch.content, revision }));
            await scheduleCommand(db, successor, { id: org.id, action: 'resume', expected: rebound.updatedAt.toISOString() }, signal);
            await executeClaim(db, await run(org.id));
            const updated = await repo.get({ ...successor, id: org.id });
            assert.ok(updated.lastSuccess);
            assert.notEqual((await repo.latestBatch({ ...target, revision }))?.id, batch.id);
        });
    } finally {
        if (poolId) await destroyDriverPool(poolId);
        data.close();
        await resetPgliteClient();
        await rm(directory, { recursive: true, force: true });
    }
});

test('calendar schedules skip missing hours and collapse repeated local hours', () => {
    const ny = { ...cadence, zone: 'America/New_York', hour: 2, minute: 30 };
    assert.equal(reportSlot(ny, new Date('2026-03-08T05:00Z'), 'next').toISOString(), '2026-03-09T06:30:00.000Z');
    assert.equal(reportSlot({ ...ny, hour: 1 }, new Date('2026-11-01T06:10Z'), 'next').toISOString(), '2026-11-02T06:30:00.000Z');
    assert.equal(reportSlot({ ...ny, hour: 1 }, new Date('2026-11-01T06:10Z'), 'latest').toISOString(), '2026-11-01T05:30:00.000Z');
    assert.equal(reportSlot({ ...cadence, frequency: 'weekly', zone: 'Asia/Kathmandu' }, new Date('2026-11-01T22:00Z'), 'next').toISOString(), '2026-11-02T03:15:00.000Z');
});
test('text channels enforce HTTPS destinations and parse their own acknowledgements', async () => {
    for (const url of ['http://localhost/foo', 'https://127.0.0.1', 'https://intranet', 'https://user:pass@reports.example.test/']) assert.throws(() => webhook('webhook', url));
    assert.throws(() => webhook('slack', 'https://hooks.slack.com.invalid/services/example'));
    const url = webhook('webhook', 'https://metrics.example.test/notify');
    for (const address of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.0.1', '239.0.0.1']) {
        await assert.rejects(resolveTarget(url, async () => [{ address, family: 4 }]));
    }
    const preview = { text: 'Revenue 35', path: '/report-share/test', files: [] };
    for (const channel of ['webhook', 'slack', 'feishu', 'dingtalk', 'wecom'] as const) {
        const body = channelBody(channel, preview, 'one', 4);
        assert.ok(JSON.stringify(body).includes(preview.text));
        assert.equal(receipt(channel, 429, 'rate limit'), 'failed');
        assert.equal(receipt(channel, 504, ''), 'unknown');
        assert.equal(receipt(channel, 200, channel === 'slack' ? 'ok' : channel === 'feishu' ? '{"code":0}' : '{"errcode":0}'), 'accepted');
        if (!['webhook', 'slack'].includes(channel)) assert.equal(receipt(channel, 200, '{"errcode":400,"code":400}'), 'failed');
    }
});
test('headless rendering produces actual PNG and PDF without page scripts', async () => {
    const files = await renderFiles('<html><body><figure>杭州 · 704,075.40</figure></body></html>', ['image', 'pdf']);
    assert.deepEqual(
        files.map(f => Buffer.from(f.base64, 'base64').subarray(0, 4).toString('hex')),
        ['89504e47', '25504446'],
    );
});

test('group cards carry only approved text and the share URL', () => {
    const preview = { text: 'Revenue\n35\nhttps://example.test/r', path: '/r', files: [] };
    for (const channel of ['feishu', 'wecom'] as const) {
        const body = channelBody(channel, preview, 'test', 1, undefined, true);
        assert.match(JSON.stringify(body), /https:\/\/example.test\/r/);
        assert.match(JSON.stringify(body), /35/);
    }
});

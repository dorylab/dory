import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { eq } from 'drizzle-orm';
import { generateKeyPair, exportSPKI, SignJWT } from 'jose';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { editableReport, reportEmbeds } from '@/lib/work-documents/report-core';
import { marginPreset } from '@/lib/work-documents/report-simulation';
import { projectPublication, publishableItems, renderReportPublication } from '@/lib/work-documents/report-publication';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

function fixture() {
    const content: WorkDocumentContent = {
        markdown: 'Private notes\n\n![Sales](dory://visual/sales)\n\n![Cost](dory://visual/cost)\n\n![Rows](dory://visual/table)\n\n![Trend](dory://visual/trend)',
        visuals: [
            { type: 'metric', id: 'sales', evidenceId: 'secret-query', title: 'Sales', metric: { column: 'amount', rowIndex: 0 } },
            { type: 'metric', id: 'cost', evidenceId: 'secret-query', title: 'Hidden cost', metric: { column: 'cost', rowIndex: 0 } },
            { type: 'table', id: 'table', evidenceId: 'secret-query', title: 'Rows' },
            { type: 'chart', id: 'trend', evidenceId: 'secret-query', title: 'Trend', chart: { type: 'bar', xKey: 'city', yKey: 'amount' } },
        ],
        evidence: [
            {
                artifactId: 'secret-query',
                title: 'Secret data',
                sql: 'SELECT * FROM secret_orders',
                runId: 'private-run',
                capturedAt: new Date().toISOString(),
                connectionId: 'private-source',
                connectionName: 'Internal warehouse',
                columns: ['amount', 'city', 'cost', 'email'],
                rowCount: 1,
                truncated: false,
                rows: [{ amount: 704075.4, city: 'Hangzhou<script>bad()</script>', cost: 461860, email: 'secret@example.test' }],
            },
        ],
        knowledge: [{ ref: 'private-ref', title: 'Private definitions', revision: '1', content: 'Private glossary' }],
        layouts: {
            version: 1,
            defaultLayout: 'dashboard',
            dashboard: [
                { id: 'v_0_cost', hidden: true },
                { id: 'v_0_sales', span: 2 },
            ],
        },
    };
    return editableReport(content);
}

const options = { layout: 'dashboard' as const, locale: 'en' as const, version: 1, title: 'Shared overview', itemIds: ['v_0_sales'] };
function cityFixture() {
    const content = fixture();
    content.evidence[0].columns.push('orders');
    content.evidence[0].rows = [
        { city: 'Hangzhou', amount: 704075.4, cost: 242201.94, orders: 18646, email: 'secret@example.test' },
        { city: 'Shanghai', amount: 300000, cost: 130000, orders: 9200, email: 'secret@example.test' },
        { city: 'Excluded', amount: 900000, cost: 10000, orders: 321, email: 'secret@example.test' },
    ];
    content.evidence[0].rowCount = 3;
    content.visuals[0].simulation = marginPreset('amount', 'cost');
    content.visuals[1].title = 'Costs';
    content.layouts = {
        version: 1,
        defaultLayout: 'dashboard',
        dashboard: [
            { id: 'v_0_sales', span: 2, binding: { metric: { mode: 'sum', numerator: 'amount' } } },
            { id: 'v_0_cost', span: 2, binding: { metric: { mode: 'sum', numerator: 'cost' } } },
            { id: 'v_0_trend', pageId: 'chart' },
        ],
        dashboardPages: [
            { id: 'overview', label: 'Overview' },
            { id: 'chart', label: 'Chart' },
            { id: 'hidden', label: 'private-marker', hidden: true },
        ],
    };
    content.embeds = reportEmbeds(content.visuals, content.evidence);
    return content;
}

const cities = { column: 'city', values: ['Hangzhou', 'Shanghai'] };
const cityOptions = { ...options, itemIds: ['v_0_sales', 'v_0_cost', 'v_0_trend'], scope: cities, allowFilter: true, simulationId: 'v_0_sales' };
test('reader projections separate pages, assumptions, aggregate permissions and hidden inputs', () => {
    const content = cityFixture();
    const view = projectPublication(content, { ...cityOptions, selection: { narrow: 'Hangzhou', values: [5] } });
    assert.deepEqual(view.controls.choices, cities.values);
    assert.match(view.html, /739,279\.17/);
    assert.match(view.html, /name="page" value="2"/);
    assert.doesNotMatch(view.html, /Shanghai/);
    assert.doesNotMatch(JSON.stringify(view), /Excluded|900,000|secret|private-marker|formula|sum\(\[|artifactId/);
    assert.throws(() => projectPublication(content, { ...cityOptions, selection: { narrow: 'Excluded' } }));
    assert.throws(() => projectPublication(content, { ...cityOptions, selection: { values: [51] } }));
    assert.throws(() => projectPublication(content, { ...cityOptions, selection: { values: [2.5] } }));
    assert.throws(() => projectPublication(content, { ...cityOptions, selection: { values: [1, 2] } }));
    const pages = content.layouts!.dashboardPages!;
    pages[1].hidden = true;
    assert.throws(() => projectPublication(content, cityOptions));
    const target = content.visuals[0];
    target.title = 'Margin';
    target.metric = { column: 'amount', rowIndex: 0, format: 'percent', precision: 2 };
    content.embeds = reportEmbeds(content.visuals, content.evidence);
    content.layouts!.dashboard![0].binding = { metric: { mode: 'margin', numerator: 'amount', denominator: 'cost' } };
    const restricted = { ...options, scope: { column: 'city', values: ['Hangzhou'] } };
    const marginOnly = projectPublication(content, restricted);
    assert.match(marginOnly.html, /65\.60%/);
    assert.doesNotMatch(JSON.stringify(marginOnly), /704,?075|242,?201|formula|amount|cost|city|secret|Hangzhou|Shanghai|private-marker|simulation/i);
    assert.throws(() => projectPublication(content, { ...restricted, simulationId: 'v_0_sales' }), /Missing approval/);
    assert.throws(() => projectPublication(content, { ...restricted, selection: { values: [5] } }));
    target.title = 'Orders';
    target.metric = { column: 'orders', rowIndex: 0 };
    content.embeds = reportEmbeds(content.visuals, content.evidence);
    content.layouts!.dashboard![0].binding = { metric: { mode: 'sum', numerator: 'orders' } };
    const approved = { ...restricted, allowFilter: true };
    assert.match(projectPublication(content, approved).html, /18,646/);
    assert.match(projectPublication(content, { ...approved, selection: {} }).html, /18,646/);
    assert.throws(() => projectPublication(content, { ...approved, selection: { narrow: 'Shanghai' } }));
});

const privateText = /Private|private-|secret|Hidden cost|461,?860|Internal warehouse|SELECT|dory:\/\/|<script|<table|artifactId|snapshotId|evidenceId/i;
test('a unified presentation respects the same visible pages and grants as the reader', () => {
    const content = cityFixture();
    content.layouts = { ...content.layouts!, defaultLayout: 'dashboard', unified: true };
    content.layouts.dashboard![0].columns = 7;
    content.layouts.dashboard![1].columns = 5;
    const view = projectPublication(content, { ...cityOptions, layout: 'slides' });
    assert.match(view.html, /class="ratio-3-2"/);
    assert.match(view.html, /class="columns-7"/);
    assert.match(view.html, /class="columns-5"/);
    content.layouts.dashboardPages![1].hidden = true;
    for (const layout of ['dashboard', 'document', 'slides'] as const) {
        assert.throws(() => projectPublication(content, { ...cityOptions, layout }), /Invalid publication selection/);
        assert.deepEqual(
            publishableItems(content, layout).map(item => item.visual.id),
            ['sales', 'cost'],
        );
    }
});

test('publication includes only opted-in display values from the selected layout, even with hostile labels', () => {
    const content = fixture();
    assert.deepEqual(
        publishableItems(content, 'dashboard').map(item => item.visual.id),
        ['sales', 'trend'],
    );
    for (const itemIds of [[], ['v_0_cost'], ['v_0_table'], ['v_0_sales', 'v_0_sales'], ['v_0_sales', 'unknown']])
        assert.throws(() => renderReportPublication(content, { ...options, itemIds }), /Invalid publication/);
    const metric = renderReportPublication(content, options);
    assert.match(metric, /704,075\.4/);
    assert.doesNotMatch(metric, /Trend|Hangzhou/);
    assert.doesNotMatch(metric, privateText);
    const chart = renderReportPublication(content, { ...options, itemIds: ['v_0_trend'], title: '</title><script>bad()</script>' });
    assert.match(chart, /Hangzhou&lt;script&gt;/);
    assert.doesNotMatch(chart, privateText);
    content.evidence[0].rows[0].city = { email: 'secret@example.test' };
    assert.throws(() => renderReportPublication(content, { ...options, itemIds: ['v_0_trend'] }), /Invalid publication/);
});

test('PGlite enforces individual grants, publisher access, fixed versions, origin restrictions, expiry and revocation', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'dory-publication-'));
    process.env.DB_TYPE = 'pglite';
    process.env.PGLITE_DB_PATH = join(directory, 'db');
    process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = join(directory, 'artifacts');
    const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
    t.after(async () => {
        await resetPgliteClient();
        await rm(directory, { recursive: true, force: true });
    });
    const { getClient } = await import('@dory/database/postgres/client');
    const { getDBService } = await import('@dory/database');
    const schema = await import('@dory/database/postgres/schemas');
    const { publishReport, readReportShare } = await import('@/lib/server/report-shares');
    const database = await getClient();
    await migrate(database as unknown as PgliteDatabase, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    const db = await getDBService();
    const owner = { userId: 'alice', organizationId: 'org' };
    await database.insert(schema.user).values(['alice', 'bob', 'eve', 'admin', 'analyst', 'editor'].map(id => ({ id, name: id, email: id + '@example.test' })));
    await database.insert(schema.organizations).values({ id: 'org', name: 'Reports', ownerUserId: 'admin' });
    await database.insert(schema.organizations).values({ id: 'elsewhere', name: 'Outside', ownerUserId: 'eve' });
    await database.insert(schema.organizationMembers).values([
        { organizationId: 'elsewhere', userId: 'eve', role: 'owner', status: 'active' },
        { ...owner, userId: 'analyst', role: 'dataAnalyst', status: 'active' },
        { ...owner, userId: 'editor', role: 'member', status: 'active' },
        { ...owner, userId: 'admin', role: 'owner', status: 'active' },
        { ...owner, role: 'admin', status: 'active' },
        { ...owner, userId: 'bob', role: 'viewer', status: 'active' },
    ]);
    const alice = await db.organizations.resolveAccess('org', 'alice');
    const bob = await db.organizations.resolveAccess('org', 'bob');
    assert.ok(alice && bob && !bob.permissions.data.read && bob.permissions.report.read);
    const content = fixture();
    const base = { title: 'Private report', scope: { connectionIds: ['private-source'] }, content, revision: 4, status: 'ready' as const };
    const documentId = 'report';
    await database.insert(schema.workDocuments).values({ ...owner, ...base, id: documentId, creationKey: 'original' });
    await database.insert(schema.workDocumentVersions).values({ ...base, documentId, source: 'user' });
    const target = { ...owner, documentId };
    const body = { kind: 'link', days: 1, layout: options.layout, locale: options.locale, title: options.title, revision: 4, itemIds: options.itemIds };
    const read = (path: string, reader?: string, headers: Record<string, string> = {}) =>
        readReportShare(new Request('https://test.invalid' + path, { headers }), path.split('?')[0].slice('/report-share/'.length), async () => reader);
    const unlock = (path: string, password: string) => {
        const body = new URLSearchParams({ password });
        const req = new Request('https://test.invalid' + path, { method: 'POST', body, headers: { 'Content-Length': String(body.toString().length) } });
        return readReportShare(req, path.slice('/report-share/'.length), async () => undefined);
    };
    await assert.rejects(publishReport(db, bob, documentId, body), /Publishing access/);
    await assert.rejects(publishReport(db, alice, documentId, { ...body, html: '<script>' }), { name: 'ZodError' });
    await assert.rejects(publishReport(db, alice, documentId, { ...body, itemIds: ['v_0_cost'] }), /visible metrics/);
    await assert.rejects(publishReport(db, alice, documentId, { ...body, kind: 'member', email: 'eve@example.test' }), /Recipient/);
    const internal = await publishReport(db, alice, documentId, { ...body, kind: 'member', email: 'bob@example.test' });
    assert.equal((await read(internal.path)).status, 404);
    assert.equal((await read(internal.path, 'eve')).status, 404);
    assert.equal((await read(internal.path, 'bob')).status, 200);
    const workspace = await publishReport(db, alice, documentId, { ...body, kind: 'organization' });
    assert.equal((await read(workspace.path)).status, 404);
    assert.equal((await read(workspace.path, 'bob')).status, 200);
    assert.equal((await read(workspace.path, 'eve')).status, 404);
    const { readerWork, readerWorks, openShared, editShared, exploreShared, sharedInbox, sharedPrompt, delegateShared, withdrawShared } =
        await import('@/lib/server/shared-reader');
    const { resolveShareDelivery, requireGrant } = await import('@/lib/server/share-delivery');
    const admin = await db.organizations.resolveAccess('org', 'admin');
    assert.ok(admin);
    const sharedContent = cityFixture();
    const cityId = 'cities';
    const cityTarget = { ...owner, documentId: cityId };
    const cityBase = { ...base, content: sharedContent };
    await database.insert(schema.workDocuments).values({ ...owner, ...cityBase, id: cityId, creationKey: 'cities' });
    await database.insert(schema.workDocumentVersions).values({ ...cityBase, documentId: cityId, source: 'user' });
    const cityBody = { ...body, scope: cities, itemIds: cityOptions.itemIds, allowFilter: true, simulationId: 'v_0_sales' };
    await t.test('approved snapshots share a strict projection across local and hosted grants and recheck rights at read time', async () => {
        const { storeSnapshot, prepareSnapshot, uploadInput, changeSnapshot } = await import('@/lib/server/report-sharing/snapshots');
        const { snapshotItems } = await import('@/lib/work-documents/report-snapshot');
        const items = snapshotItems(content, 'document', {});
        const text = items.find(item => item.kind === 'text' && !item.blocked);
        assert.ok(text);
        const preview = await prepareSnapshot(db, target, { title: 'May summary', layout: 'document', locale: 'en', revision: 4, selection: { itemIds: [text.id] } });
        assert.match(preview.html, /Private notes/);
        assert.doesNotMatch(preview.html, /secret-query|Hidden cost|private_orders/);
        const base = { snapshot: preview.snapshot, days: 7, revision: 4 };
        const publicOptions = { kind: 'link', actions: ['download'] };
        const payload = uploadInput.parse({ ...base, options: publicOptions });
        assert.throws(() => uploadInput.parse({ ...base, options: { kind: 'link', actions: ['ask'] } }));
        assert.throws(() => uploadInput.parse({ ...base, options: publicOptions, snapshot: { ...base.snapshot, sql: 'private' } }));
        const operationId = crypto.randomUUID();
        const link = await storeSnapshot(db, alice, operationId, payload, null);
        assert.equal((await storeSnapshot(db, alice, operationId, payload, null)).path, link.path);
        assert.equal((await read(link.path + '?download=1')).status, 200);
        await assert.rejects(changeSnapshot(db, admin, link.shareId, { action: 'copy' }));
        await assert.rejects(changeSnapshot(db, alice, link.shareId, { action: 'rights', actions: ['ask'], grantRevision: 1 }));
        const limited = uploadInput.parse({ ...base, options: { kind: 'member', email: 'bob@example.test', actions: [] } });
        const onlyRead = await storeSnapshot(db, alice, crypto.randomUUID(), limited, documentId);
        assert.equal((await read(onlyRead.path)).status, 303);
        assert.equal((await read(onlyRead.path, 'admin')).status, 404);
        assert.equal((await read(onlyRead.path, 'bob')).status, 200);
        assert.equal((await read(onlyRead.path + '?download=1', 'bob')).status, 404);
        assert.deepEqual((await openShared({ db, access: bob, shareId: onlyRead.shareId })).actions, []);
        const member = await storeSnapshot(
            db,
            alice,
            crypto.randomUUID(),
            uploadInput.parse({ ...base, options: { kind: 'member', email: 'admin@example.test', actions: ['ask'] } }),
            null,
        );
        const ctx = { db, access: admin, shareId: member.shareId };
        const work = await readerWork(ctx, { op: 'new' });
        assert.ok(work);
        await assert.rejects(
            readerWork(ctx, { op: 'ask', id: work.work.id, revision: 1, question: 'Explain' }, async prompt => {
                assert.match(prompt, /Private notes/);
                assert.doesNotMatch(prompt, /secret-query|Hidden cost|private_orders|<style/);
                await db.reportShares.revokeSent({ ...owner, shareId: member.shareId });
                return 'late answer';
            }),
        );
        const hostedMember = await storeSnapshot(db, alice, crypto.randomUUID(), limited, null);
        await database.update(schema.organizationMembers).set({ role: 'dataAnalyst' }).where(eq(schema.organizationMembers.userId, 'alice'));
        try {
            assert.equal((await read(link.path)).status, 404);
            // This role still has internal sharing, but no source policy for the original Web document.
            assert.equal((await read(onlyRead.path, 'bob')).status, 404);
            assert.equal((await read(hostedMember.path, 'bob')).status, 200);
            const sent = await db.reportShares.sent(owner);
            assert.equal(sent.find(item => item.id === onlyRead.shareId)?.sourceAvailable, false);
            assert.equal(sent.find(item => item.id === hostedMember.shareId)?.sourceAvailable, true);
            await db.reportShares.revokeSent({ ...owner, shareId: hostedMember.shareId });
            await db.reportShares.revokeOperation({ ...owner, operationId, sourceKind: 'desktop_snapshot' });
        } finally {
            await database.update(schema.organizationMembers).set({ role: 'admin' }).where(eq(schema.organizationMembers.userId, 'alice'));
        }
        assert.equal((await read(link.path)).status, 404);
        await assert.rejects(storeSnapshot(db, alice, operationId, payload, null), { code: 410 });
        await db.reportShares.revokeSent({ ...owner, shareId: onlyRead.shareId });
    });
    await t.test('rollback blocks external reads, sharing and interactive copies while keeping authorized static access and revocation', async () => {
        const temporary = await publishReport(db, alice, documentId, body);
        const recipient = { db, access: admin, shareId: workspace.share.id };
        try {
            process.env.DORY_WORK_REPORT_DISABLED_STAGES = 'P4';
            assert.equal((await read(temporary.path)).status, 404);
            assert.ok((await openShared(recipient)).html);
            await assert.rejects(publishReport(db, alice, documentId, body), /P4/);
            await assert.rejects(readerWork(recipient, { op: 'new' }), /P4/);
            await db.reportShares.revoke({ ...target, shareId: temporary.share.id });
            process.env.DORY_WORK_REPORT_DISABLED_STAGES = 'P3';
            assert.equal((await read(workspace.path, 'bob')).status, 200);
            await assert.rejects(publishReport(db, alice, cityId, cityBody), /P3/);
            await assert.rejects(readerWork(recipient, { op: 'new', selection: { narrow: 'Hangzhou' } }), /P3/);
        } finally {
            delete process.env.DORY_WORK_REPORT_DISABLED_STAGES;
        }
        assert.equal((await read(temporary.path)).status, 404);
    });
    await t.test('viewer, data analyst, editor, manager and outside accounts receive only their effective rights', async () => {
        const [analyst, editor, outside] = await Promise.all([
            db.organizations.resolveAccess('org', 'analyst'),
            db.organizations.resolveAccess('org', 'editor'),
            db.organizations.resolveAccess('elsewhere', 'eve'),
        ]);
        assert.ok(analyst?.permissions.data.read && analyst.permissions.exports.run && editor?.permissions.report.write && outside?.isMember);
        const { inspectReportEvidence, readReportEvidenceRows } = await import('@/lib/server/report-evidence');
        const { refreshReport } = await import('@/lib/actions/server/domains/report/refresh');
        for (const access of [bob, analyst, outside]) {
            const ctx: Parameters<typeof refreshReport>[0] = {
                userId: access.userId,
                organizationId: access.organizationId,
                access,
                actor: { type: 'user', id: access.userId, scopes: ['query:read', 'write'] },
                services: { db },
                runtime: 'web',
            };
            const reference = { documentId: cityId, revision: 4, artifactId: sharedContent.evidence[0].artifactId, snapshotId: sharedContent.evidence[0].snapshotId };
            await assert.rejects(inspectReportEvidence(ctx, reference), { code: 404 });
            await assert.rejects(readReportEvidenceRows(ctx, { ...reference, offset: 0, limit: 10 }), { code: 404 });
            await assert.rejects(refreshReport(ctx, { documentId: cityId, revision: 4, requestId: crypto.randomUUID() }), { code: access.userId === 'bob' ? 403 : 404 });
        }
        const member = { ...body, kind: 'member', email: 'analyst@example.test' };
        const plain = await publishReport(db, alice, cityId, member);
        assert.deepEqual((await openShared({ db, access: analyst, shareId: plain.share.id })).actions, ['ask']);
        await assert.rejects(openShared({ db, access: outside, shareId: plain.share.id }));
        assert.equal((await read(plain.path, 'eve')).status, 404);
        assert.equal((await read(plain.path + '?download=1', 'analyst')).status, 404);
        await assert.rejects(db.workDocuments.get({ ...cityTarget, userId: 'analyst' }));
        await assert.rejects(db.workDocuments.get({ ...cityTarget, userId: 'bob' }));
        const edit = await publishReport(db, alice, cityId, { ...member, email: 'editor@example.test', role: 'editor' });
        assert.deepEqual((await openShared({ db, access: editor, shareId: edit.share.id })).actions, ['ask', 'edit']);
        await assert.rejects(delegateShared({ db, access: editor, shareId: edit.share.id }));
        const writable = await publishReport(db, alice, cityId, { ...member, role: 'manager' });
        assert.deepEqual((await openShared({ db, access: analyst, shareId: writable.share.id })).actions.sort(), ['ask', 'delegate', 'download', 'edit', 'subscribe']);
        const baseSettings = { ...member, actions: ['subscribe', 'download'] };
        const allowed = await publishReport(db, alice, cityId, baseSettings);
        const limited = await publishReport(db, alice, cityId, { ...baseSettings, email: 'bob@example.test' });
        assert.deepEqual((await openShared({ db, access: analyst, shareId: allowed.share.id })).actions, ['subscribe', 'download']);
        assert.deepEqual((await openShared({ db, access: bob, shareId: limited.share.id })).actions, ['subscribe']);
        assert.equal((await read(allowed.path + '?download=1', 'analyst')).status, 200);
        assert.equal((await read(limited.path + '?download=1', 'bob')).status, 404);
        assert.equal((await read(allowed.path + '?download=1', 'bob')).status, 404);
        assert.equal(
            (await resolveShareDelivery(db, { ...owner, shareId: allowed.share.id, recipientUserId: 'analyst', includeContent: true, includeAttachment: true })).canDownload,
            true,
        );
        await assert.rejects(resolveShareDelivery(db, { ...owner, shareId: limited.share.id, recipientUserId: 'bob', includeContent: true, includeAttachment: true }));
        const managerCtx = { db, access: analyst, shareId: writable.share.id };
        const delegated = await delegateShared(managerCtx, 'admin@example.test', undefined, ['download', 'ask']);
        assert.deepEqual((await openShared({ db, access: admin, shareId: delegated.id })).actions, ['download', 'ask']);
        await assert.rejects(delegateShared(managerCtx, 'bob@example.test', undefined, ['edit']));
        await assert.rejects(delegateShared(managerCtx, undefined, 'https://portal.example.test'));
        await assert.rejects(delegateShared(managerCtx));
        const publisher = await publishReport(db, alice, cityId, { ...member, email: 'admin@example.test', role: 'manager' });
        const publishCtx = { db, access: admin, shareId: publisher.share.id };
        const restricted = await delegateShared(publishCtx, undefined, 'https://portal.example.test');
        assert.equal(restricted.kind, 'embed');
        assert.equal((await read(restricted.path)).status, 404);
        const frame = { 'sec-fetch-dest': 'iframe', referer: 'https://portal.example.test/' };
        assert.equal((await read(restricted.path, undefined, frame)).status, 200);
        assert.ok((await openShared(publishCtx)).managed?.some(item => item.id === restricted.id));
        await assert.rejects(withdrawShared(managerCtx, plain.share.id));
        await withdrawShared(publishCtx, restricted.id);
        assert.equal((await read(restricted.path, undefined, frame)).status, 404);
        const grant = await requireGrant(db, 'org', writable.share.id);
        const changed = await db.reportShares.updateGrant(
            { ...cityTarget, shareId: grant.id, grantRevision: grant.grantRevision },
            { grantConfig: { ...grant.grantConfig, actions: ['delegate'] } },
        );
        await db.reportShares.updateGrant({ ...cityTarget, shareId: grant.id, grantRevision: changed.grantRevision }, { grantConfig: grant.grantConfig });
        assert.equal((await read(delegated.path, 'admin')).status, 404);
        const child = await delegateShared(managerCtx, 'bob@example.test');
        for (const result of [plain, edit, writable, allowed, limited, publisher]) await db.reportShares.revoke({ ...cityTarget, shareId: result.share.id });
        assert.equal((await read(child.path, 'bob')).status, 404);
        await assert.rejects(openShared(managerCtx));
    });
    await t.test('delegation follows current export rights and permits withdrawal after losing publishing access', async () => {
        const role = 'publisher-no-export';
        await database.insert(schema.organizationRole).values({
            organizationId: 'org',
            role,
            permission: JSON.stringify({ report: ['read', 'write', 'shareInternal'], work: ['read', 'write'] }),
        });
        const setRole = (role: string) => database.update(schema.organizationMembers).set({ role }).where(eq(schema.organizationMembers.userId, 'analyst'));
        const parent = await publishReport(db, alice, cityId, { ...body, kind: 'organization', actions: ['delegate', 'ask', 'subscribe', 'download'] });
        const shareId = parent.share.id;
        const analyst = await db.organizations.resolveAccess('org', 'analyst');
        assert.ok(analyst);
        const sender = { db, access: analyst, shareId };
        const colleague = { db, access: admin, shareId };
        try {
            const child = await delegateShared(sender, 'admin@example.test', undefined, ['download', 'ask', 'subscribe']);
            const other = await delegateShared(colleague, 'bob@example.test');
            const recipient = { db, access: admin, shareId: child.id };
            const delivery = { ...owner, shareId: child.id, recipientUserId: 'admin', includeAttachment: true };
            assert.equal((await read(child.path + '?download=1', 'admin')).status, 200);
            assert.equal((await resolveShareDelivery(db, delivery)).canDownload, true);
            await setRole(role);
            assert.equal((await read(child.path, 'admin')).status, 200);
            assert.equal((await read(child.path + '?download=1', 'admin')).status, 404);
            assert.deepEqual((await openShared(recipient)).actions, ['ask', 'subscribe']);
            await assert.rejects(resolveShareDelivery(db, delivery), { code: 403 });
            await setRole('member');
            const member = await db.organizations.resolveAccess('org', 'analyst');
            assert.ok(member);
            const reduced = { ...sender, access: member };
            assert.equal((await read(child.path, 'admin')).status, 404);
            await assert.rejects(delegateShared(reduced, 'bob@example.test'), { code: 403 });
            const managed = (await openShared(reduced)).managed;
            assert.deepEqual(
                managed?.map(item => item.id),
                [child.id],
            );
            assert.equal(managed?.[0].email, null);
            await assert.rejects(withdrawShared(reduced, other.id), { code: 403 });
            await assert.rejects(withdrawShared(colleague, child.id), { code: 403 });
            await withdrawShared(reduced, child.id);
            await setRole('dataAnalyst');
            assert.equal((await read(child.path, 'admin')).status, 404);
            assert.equal((await read(other.path, 'bob')).status, 200);
        } finally {
            await setRole('dataAnalyst');
            await db.reportShares.revoke({ ...cityTarget, shareId });
            await database.delete(schema.organizationRole).where(eq(schema.organizationRole.role, role));
        }
    });
    await t.test('dynamic embed intersects signed portal identities with scope and rechecks all actions, downloads and continuations', async ui => {
        let origin = 'https://portal.example.test';
        const browserTest = process.env.DORY_PUBLICATION_BROWSER_TEST === '1';
        if (browserTest) {
            const server = createServer(async (req, res) => {
                try {
                    const chunks: Buffer[] = [];
                    for await (const chunk of req) chunks.push(chunk);
                    const headers = new Headers();
                    for (const [key, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(key, value);
                    const web = new Request(origin + req.url!, { method: req.method, headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
                    const response = await readReportShare(web, req.url!.slice('/report-share/'.length), async () => undefined);
                    res.writeHead(response.status, Object.fromEntries(response.headers));
                    res.end(await response.text());
                } catch {
                    res.writeHead(500).end();
                }
            });
            server.listen(0, '127.0.0.1');
            await once(server, 'listening');
            ui.after(() => {
                server.closeAllConnections();
                server.close();
            });
            const address = server.address();
            assert.ok(address && typeof address !== 'string');
            origin = 'http://127.0.0.1:' + address.port;
        }
        const keys = await generateKeyPair('RS256');
        const portalPublicKey = await exportSPKI(keys.publicKey);
        const viewers = [
            { subject: 'hq', values: cities.values },
            { subject: 'hz', values: ['Hangzhou'] },
            { subject: 'sh', values: ['Shanghai'] },
        ];
        const settings = { ...cityBody, origin, kind: 'embed', viewers, portalPublicKey, actions: ['download'] };
        await assert.rejects(publishReport(db, alice, cityId, { ...settings, viewers: [{ subject: 'hz', values: ['Excluded'] }] }));
        const embed = await publishReport(db, alice, cityId, settings);
        assert.ok(embed.share.dynamic);
        const fixed = await publishReport(db, alice, cityId, { ...cityBody, kind: 'embed', origin });
        const iframe = { 'sec-fetch-dest': 'iframe', referer: origin };
        for (const userId of ['bob', 'eve']) {
            const fixedContent = await (await read(fixed.path, userId, iframe)).text();
            assert.match(fixedContent, /1,004,075/);
            assert.doesNotMatch(fixedContent, /Excluded|secret|private-marker/);
        }
        await db.reportShares.revoke({ ...cityTarget, shareId: fixed.share.id });
        const sign = (subject: string, exp = '3m', aud = embed.share.id) =>
            new SignJWT({}).setProtectedHeader({ alg: 'RS256' }).setAudience(aud).setIssuer(origin).setSubject(subject).setIssuedAt().setExpirationTime(exp).sign(keys.privateKey);
        const post = async (fields: Record<string, string>, referer = origin, query = '') => {
            const form = new URLSearchParams(fields);
            const req = new Request('https://test.invalid' + embed.path + query, {
                method: 'POST',
                body: form,
                headers: { 'content-length': String(form.toString().length), 'sec-fetch-dest': 'iframe', referer },
            });
            return readReportShare(req, embed.path.slice('/report-share/'.length), async () => undefined);
        };
        const assertion = await sign('hz');
        assert.equal((await read(embed.path, undefined, { 'sec-fetch-dest': 'iframe', referer: origin })).status, 404);
        for (const invalid of ['broken', await sign('stranger'), await sign('hz', '-1m'), await sign('hz', '20m'), await sign('hz', '3m', 'another')]) {
            assert.equal((await post({ assertion: invalid })).status, 404);
        }
        assert.equal((await post({ assertion }, origin + '.evil.test')).status, 404);
        const snapshot = await post({ assertion }, origin, '?city=Shanghai');
        assert.equal(snapshot.status, 200);
        const html = await snapshot.text();
        assert.match(html, /704,075\.40/);
        assert.doesNotMatch(html, /Shanghai|Excluded|secret|private-marker|300,000|900,000|formula|artifactId|sourceVisualId|\[amount\]/);
        const state = html.match(/name="state" value="([^"]+)"/)?.[1];
        assert.ok(state);
        assert.equal((await post({ state, assertion: await sign('sh') })).status, 404);
        const response = await post({ state, action: 'apply', value: '5', narrow: 'Hangzhou' });
        assert.match(await response.text(), /739,279\.17/);
        assert.equal((await post({ state, action: 'apply', value: '5', narrow: 'Shanghai' })).status, 404);
        assert.equal((await post({ state, action: 'apply', value: '99999' })).status, 404);
        assert.equal((await post({ state, action: 'reset' }, 'https://untrusted.test')).status, 404);
        const reset = await (await post({ state, action: 'reset', narrow: 'Shanghai' })).text();
        assert.match(reset, /704,075\.40/);
        assert.doesNotMatch(reset, /Shanghai|Excluded|300,000|739,279/);
        const download = await post({ state, action: 'download', value: '5', narrow: 'Shanghai' });
        assert.match(download.headers.get('Content-Disposition')!, /attachment/);
        const attached = await download.text();
        assert.match(attached, /704,075\.40/);
        assert.doesNotMatch(attached, /form method|Shanghai|Excluded|739,279/);
        const headquarters = await (await post({ assertion: await sign('hq') })).text();
        assert.match(headquarters, /1,004,075\.40/);
        assert.doesNotMatch(headquarters, /Excluded|900,000/);
        const sh = await (await post({ assertion: await sign('sh') })).text();
        assert.match(sh, /300,000\.00/);
        assert.doesNotMatch(sh, /Hangzhou|704,075|Excluded/);
        if (browserTest) {
            const { chromium } = await import('@playwright/test');
            const browser = await chromium.launch();
            try {
                const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
                page.setDefaultTimeout(7000);
                const src = origin + embed.path;
                const portal = origin + '/test';
                let subject = 'hq';
                await page.route(portal, async route => {
                    return route.fulfill({
                        status: 200,
                        contentType: 'text/html',
                        body:
                            '<meta name="viewport" content="width=device-width,initial-scale=1"><iframe style="width:100%;height:750px" name="view" sandbox="allow-forms allow-downloads"></iframe><form method="post" action="' +
                            src +
                            '" target="view"><input type="hidden" name="assertion" value="' +
                            (await sign(subject)) +
                            '"><button>Open</button></form>',
                    });
                });
                await page.goto(portal);
                await page.getByRole('button', { name: 'Open' }).click();
                const frame = page.frameLocator('iframe');
                await frame.getByText('1,004,075.4', { exact: true }).waitFor();
                await frame.getByRole('radio', { name: '2 / 2' }).check();
                await frame.getByRole('img', { name: 'Trend' }).waitFor();
                await frame.getByRole('combobox').selectOption('Hangzhou');
                await frame.getByRole('spinbutton').fill('5');
                await frame.getByRole('button', { name: 'Apply' }).click();
                await frame.getByText(/739,279\.17/).waitFor();
                assert.equal(await frame.getByText('300,000.00', { exact: true }).count(), 0);
                await frame.getByRole('button', { name: 'Reset' }).click();
                await frame.getByText('1,004,075.4', { exact: true }).waitFor();
                subject = 'hz';
                await page.reload();
                await page.getByRole('button', { name: 'Open' }).click();
                await frame.getByText('704,075.4', { exact: true }).waitFor();
                assert.deepEqual(await frame.locator('option').allTextContents(), ['All displayed values', 'Hangzhou']);
                assert.equal(await frame.getByText(/Shanghai|1,004,075/).count(), 0);
            } finally {
                await browser.close();
            }
        }
        await db.reportShares.revoke({ ...cityTarget, shareId: embed.share.id });
        assert.equal((await post({ state, action: 'reset' })).status, 404);
        assert.equal((await post({ assertion })).status, 404);
    });
    await t.test('private Work sessions recheck their shared Report reference, isolate drafts and retain only approved context', async () => {
        const source = await publishReport(db, alice, cityId, { ...cityBody, kind: 'organization', scope: { column: 'city', values: ['Hangzhou'] }, actions: ['ask'] });
        const shareId = source.share.id;
        const ctx = { db, access: admin, shareId };
        await assert.rejects(readerWork(ctx, { op: 'new', selection: { narrow: 'Shanghai' } }));
        await assert.rejects(readerWork(ctx, { op: 'new', chatId: 'private-chat' }));
        const created = await readerWork(ctx, { op: 'new', selection: { narrow: 'Hangzhou', values: [5] } });
        assert.ok(created);
        assert.match(created.source.html!, /739,279\.17/);
        assert.doesNotMatch(JSON.stringify(created), /Shanghai|Excluded|secret|private-marker|formula|artifactId|sourceVisualId|documentId|chatId|connectionId/);
        const { id, revision } = created.work;
        await assert.rejects(readerWork({ ...ctx, access: alice }, { op: 'read', id }));
        await readerWork(ctx, { op: 'draft', id, revision, draft: 'My draft' });
        await assert.rejects(readerWork(ctx, { op: 'draft', id, revision, draft: 'Stale' }), { code: 409 });
        assert.equal((await readerWork(ctx, { op: 'read', id }))?.work.draft, 'My draft');
        const second = await readerWork(ctx, { op: 'new' });
        assert.equal(second?.work.draft, '');
        const turn = await readerWork(ctx, { op: 'ask', id, revision: 2, question: 'Why?' }, async prompt => {
            assert.match(prompt, /739,279\.17/);
            assert.doesNotMatch(prompt, /Shanghai|Excluded|secret|private-marker|formula|artifactId|sourceVisualId|documentId|chatId|connectionId/);
            return 'Private answer';
        });
        assert.equal(turn?.work.draft, '');
        assert.equal((await readerWorks(db, admin)).find(w => w.id === id)?.firstQuestion, 'Why?');
        assert.equal((await readerWorks(db, alice)).length, 0);
        assert.deepEqual((await readerWork(ctx, { op: 'read', id: second!.work.id }))?.work.questions, []);
        await readerWork(ctx, { op: 'delete', id: second!.work.id, revision: 1 });
        await assert.rejects(readerWork(ctx, { op: 'read', id: second!.work.id }));
        await readerWork(ctx, { op: 'select', id, revision: 3, selection: {} });
        await assert.rejects(
            readerWork(ctx, { op: 'ask', id, revision: 4, question: 'Reset?' }, async prompt => {
                assert.doesNotMatch(prompt, /Private answer|739,279/);
                const grant = await requireGrant(db, 'org', shareId);
                await db.reportShares.updateGrant({ ...cityTarget, shareId, grantRevision: grant.grantRevision }, { grantConfig: { ...grant.grantConfig, actions: [] } });
                return 'Late answer';
            }),
            { code: 403 },
        );
        assert.deepEqual(await readerWorks(db, admin), []);
        await assert.rejects(readerWork(ctx, { op: 'read', id }));
        await assert.rejects(readerWork(ctx, { op: 'ask', id, revision: 4, question: 'Forbidden' }, async () => assert.fail('must not call the model')));
        await db.reportShares.revoke({ ...cityTarget, shareId });
    });
    await t.test('subscription and AI do not leak denied rows, SQL, hidden fields or private scenarios', async () => {
        const scope = { column: 'city', values: ['Hangzhou'] };
        const published = await publishReport(db, alice, cityId, {
            ...cityBody,
            kind: 'member',
            email: 'admin@example.test',
            scope,
            actions: ['ask', 'download', 'subscribe'],
            follow: true,
        });
        const shareId = published.share.id;
        const ctx = { db, access: admin, shareId };
        assert.ok((await sharedInbox(db, admin)).some(item => item.id === shareId));
        assert.ok(!(await sharedInbox(db, bob)).some(item => item.id === shareId));
        const initial = await openShared(ctx);
        assert.deepEqual(initial.controls?.choices, ['Hangzhou']);
        assert.doesNotMatch(JSON.stringify(initial), /Shanghai|Excluded|secret|private-marker|formula|artifactId|connectionId|evidenceId/);
        const explored = await exploreShared(ctx, { values: [5] });
        assert.match(explored.html, /739,279\.17/);
        await assert.rejects(exploreShared(ctx, { narrow: 'Shanghai' }));
        const prompt = sharedPrompt({ ...initial, html: explored.html }, [], 'What is the result?');
        assert.match(prompt, /739,279\.17/);
        assert.doesNotMatch(prompt, /Shanghai|Excluded|secret|private-marker|formula|artifactId|sourceVisualId/i);
        const delivery = { ...owner, shareId, recipientUserId: 'admin', includeAttachment: true, includeContent: true };
        const baseDelivery = await resolveShareDelivery(db, delivery);
        assert.equal(baseDelivery.follow, true);
        assert.equal(baseDelivery.html, initial.html);
        assert.equal(baseDelivery.path, published.path);
        assert.doesNotMatch(baseDelivery.html!, /739,279\.17/);
        const refreshed = structuredClone(sharedContent);
        refreshed.evidence[0].rows[0].amount = 800000;
        refreshed.visuals[0].title = 'private-marker';
        const refresh = { revision: 4, content: refreshed, capturedAt: new Date() };
        const changed = await resolveShareDelivery(db, { ...delivery, refresh });
        assert.match(changed.html!, /800,000\.00/);
        assert.doesNotMatch(changed.html!, /private-marker|Excluded|Shanghai|secret/);
        await assert.rejects(resolveShareDelivery(db, { ...delivery, refresh: { ...refresh, revision: 5 } }));
        await assert.rejects(resolveShareDelivery(db, { ...delivery, recipientUserId: 'bob' }));
        await assert.rejects(resolveShareDelivery(db, { ...delivery, recipientEmail: 'bob@example.test' }));
        const grant = await requireGrant(db, 'org', shareId);
        await db.reportShares.updateGrant({ ...cityTarget, shareId, grantRevision: grant.grantRevision }, { grantConfig: { ...grant.grantConfig, actions: ['subscribe'] } });
        await assert.rejects(resolveShareDelivery(db, delivery));
        assert.deepEqual((await openShared(ctx)).actions, ['subscribe']);
        await db.reportShares.revoke({ ...cityTarget, shareId });
        await assert.rejects(openShared(ctx));
        await assert.rejects(resolveShareDelivery(db, delivery));
        const explicit = await publishReport(db, alice, cityId, { ...cityBody, scope, actions: ['subscribe', 'download'], scenario: [5] });
        const report = await resolveShareDelivery(db, { ...owner, shareId: explicit.share.id, includeContent: true });
        assert.match(report.html!, /Assumptions/);
        assert.match(report.html!, /739,279\.17/);
        const { generatePreview, renderFiles } = await import('@/lib/server/report-automation/delivery');
        const notice = await generatePreview(
            db,
            cityTarget,
            {
                kind: 'delivery',
                shareId: explicit.share.id,
                grantRevision: explicit.share.grantRevision,
                revision: 4,
                channel: 'inbox',
                formats: ['link', 'metrics'],
                template: 'Approved results',
                recipientUserId: 'alice',
                follow: false,
                groupApproved: false,
            },
            undefined,
            AbortSignal.timeout(15000),
        );
        assert.match(notice.text, /Assumptions.*739,279\.17/);
        assert.doesNotMatch(notice.text, /Excluded|Shanghai|secret|formula/);
        if (process.env.DORY_PUBLICATION_BROWSER_TEST === '1') {
            const files = await renderFiles(report.html!.replace('</style>', '#page-2{min-height:1200px}</style>'), ['image', 'pdf']);
            const png = Buffer.from(files[0].base64, 'base64');
            const pdf = Buffer.from(files[1].base64, 'base64');
            assert.ok(png.readUInt32BE(20) > 1200, 'The second approved page must be present in the long screenshot.');
            assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
            assert.ok((pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length > 1);
        }
        await db.reportShares.revoke({ ...cityTarget, shareId: explicit.share.id });
    });
    await t.test('collaborators see opaque slots, stale drafts survive and grant removal blocks saves and delegation', async () => {
        const saved = await db.resultSets.persistQueryResultSet({
            ...owner,
            sessionId: 'city-fixture',
            sessionSqlText: sharedContent.evidence[0].sql!,
            resultSet: {
                sessionId: 'city-fixture',
                setIndex: 0,
                sqlText: sharedContent.evidence[0].sql!,
                status: 'success',
                rowCount: 3,
                columns: sharedContent.evidence[0].columns.map(name => ({ name, type: 'String' })),
            },
            rows: sharedContent.evidence[0].rows,
        });
        await database.update(schema.artifacts).set({ id: 'secret-query' }).where(eq(schema.artifacts.sourceResultSetId, saved.resultSetId));
        const published = await publishReport(db, alice, cityId, { ...cityBody, kind: 'organization', actions: ['edit', 'delegate', 'external'] });
        const shareId = published.share.id;
        const ctx = { db, access: admin, shareId };
        const reader = await openShared(ctx);
        assert.deepEqual(
            reader.editor?.fields.map(f => f.id),
            ['c0', 'c1', 'c2'],
        );
        assert.equal((await openShared({ ...ctx, access: bob })).editor, undefined);
        const draft = {
            revision: 4,
            placements: [
                { id: 'c1', span: 1 as const, title: 'Reviewed costs', precision: 2 },
                { id: 'c0', span: 3 as const },
                { id: 'c2', span: 4 as const, chartType: 'line' as const },
            ],
        };
        await assert.rejects(editShared(ctx, { ...draft, placements: [...draft.placements, { id: 'c3', span: 4 }] }, true));
        await assert.rejects(editShared(ctx, { ...draft, placements: draft.placements.map(p => ({ ...p, precision: 2 })) }, true));
        await editShared({ ...ctx, access: alice }, draft, false);
        assert.equal((await openShared(ctx)).editor?.draft, null);
        process.env.DORY_WORK_REPORT_DISABLED_STAGES = 'P1';
        try {
            await assert.rejects(editShared(ctx, draft, true), /P1/);
            assert.equal((await openShared(ctx)).editor?.draft, null);
        } finally {
            delete process.env.DORY_WORK_REPORT_DISABLED_STAGES;
        }
        await editShared(ctx, draft, true);
        const updated = await db.workDocuments.get(cityTarget);
        assert.equal(updated.revision, 5);
        assert.equal(updated.content.layouts?.dashboard?.[0].id, 'v_0_cost');
        assert.equal(updated.content.evidence[0].rows[2].city, 'Excluded');
        assert.equal(updated.content.visuals.find(item => item.id === 'cost')?.title, 'Reviewed costs');
        assert.equal(updated.content.embeds?.cost.config.title, 'Reviewed costs');
        assert.equal(updated.content.visuals.find(item => item.id === 'cost')?.metric?.precision, 2);
        assert.equal(updated.content.visuals.find(item => item.id === 'trend')?.chart?.type, 'line');
        assert.equal((await openShared(ctx)).editor?.fields[2].chartType, 'line');
        assert.equal((await openShared(ctx)).editor?.fields[0].title, 'Reviewed costs');
        assert.doesNotMatch((await openShared(ctx)).html!, /Reviewed costs/);
        assert.equal((await openShared(ctx)).html, reader.html);
        const edit = (await db.reportShares.events(shareId)).find(item => item.operation === 'edit');
        assert.equal(edit?.actor, 'admin');
        assert.equal(edit?.baseRevision, 4);
        assert.equal(edit?.savedRevision, 5);
        await assert.rejects(editShared({ ...ctx, access: alice }, draft, true), { code: 409 });
        assert.deepEqual((await openShared({ ...ctx, access: alice })).editor?.draft, draft);
        const delegated = await delegateShared(ctx, 'bob@example.test');
        assert.equal((await read(delegated.path, 'bob')).status, 200);
        const link = await delegateShared(ctx);
        assert.equal((await read(link.path)).status, 200);
        const grant = await requireGrant(db, 'org', shareId);
        await db.reportShares.updateGrant({ ...cityTarget, shareId, grantRevision: grant.grantRevision }, { grantConfig: { ...grant.grantConfig, actions: [] } });
        await assert.rejects(editShared({ ...ctx, access: alice }, { ...draft, revision: 5 }, true));
        await assert.rejects(db.reportShares.saveReaderState(shareId, 'alice', { draft }, grant.grantRevision));
        assert.equal((await read(delegated.path, 'bob')).status, 404);
        assert.equal((await read(link.path)).status, 404);
        assert.equal((await db.workDocuments.get(cityTarget)).revision, 5);
        await db.reportShares.revoke({ ...cityTarget, shareId });
    });
    await t.test('only an unscoped approved workspace chart can follow a matching materialized refresh', async () => {
        const approved = fixture();
        const visual = approved.visuals.find(v => v.id === 'trend')!;
        delete visual.chart;
        visual.chartSpec = { version: 1, chartType: 'bar', xKey: 'city', yKey: 'sum:amount', groupKey: '__none__' };
        visual.chartData = { data: [{ xLabel: 'Hangzhou', y0: 704075.4 }], series: [{ key: 'y0', label: 'Sales' }] };
        approved.embeds = reportEmbeds(approved.visuals, approved.evidence);
        const chartId = 'workspace-chart';
        await database.insert(schema.workDocuments).values({ ...owner, ...base, id: chartId, creationKey: 'workspace-chart', content: approved });
        await database.insert(schema.workDocumentVersions).values({ ...base, documentId: chartId, source: 'user', content: approved });
        const chartBody = { ...body, itemIds: ['v_0_trend'], follow: true, actions: ['subscribe'] };
        await assert.rejects(publishReport(db, alice, chartId, { ...chartBody, scope: cities }));
        const share = await publishReport(db, alice, chartId, chartBody);
        const batch = structuredClone(approved);
        batch.evidence[0].sourceArtifactId = batch.evidence[0].artifactId;
        batch.evidence[0].artifactId = 'batch_test';
        batch.evidence[0].snapshotId = 'next';
        batch.evidence[0].rows[0].amount = 810000;
        for (const item of batch.visuals) item.evidenceId = 'batch_test';
        const refreshed = batch.visuals.find(v => v.id === 'trend')!;
        refreshed.chartData!.data = [{ xLabel: 'Hangzhou', y0: 810000, hidden: 'secret-marker' }];
        const resolve = () => {
            batch.embeds = reportEmbeds(batch.visuals, batch.evidence);
            return resolveShareDelivery(db, { ...owner, shareId: share.share.id, includeContent: true, refresh: { content: batch, revision: 4, capturedAt: new Date() } });
        };
        const current = await resolve();
        assert.match(current.html!, /Hangzhou \/ Sales: 810000/);
        assert.doesNotMatch(current.html!, /704075|secret|batch_test|SELECT|private-source|formula|sum:amount/);
        refreshed.chartSpec!.yKey = 'sum:cost';
        await assert.rejects(resolve());
        refreshed.chartSpec!.yKey = 'sum:amount';
        refreshed.chartData!.series.push({ key: 'hidden', label: 'Cost' });
        await assert.rejects(resolve());
        refreshed.chartData!.series.pop();
        batch.evidence[0].sql = 'SELECT * FROM changed';
        await assert.rejects(resolve());
        batch.evidence[0].sql = approved.evidence[0].sql;
        batch.evidence[0].sourceArtifactId = 'other-artifact';
        await assert.rejects(resolve());
        await db.reportShares.revoke({ ...owner, documentId: chartId, shareId: share.share.id });
    });
    await t.test('Work shares are a separate, revocable snapshot of opted-in messages', async () => {
        const { workShareOperation, sharedWork } = await import('@/lib/server/work-shares');
        const sessionId = 'private-original';
        await database.insert(schema.chatSessions).values({ ...owner, id: sessionId, type: 'global', title: 'Private chat' });
        await database.insert(schema.chatMessages).values([
            {
                ...owner,
                sessionId,
                role: 'user',
                parts: [
                    { type: 'text', text: 'How many orders?' },
                    { type: 'file', filename: 'private.csv' },
                ],
            },
            {
                ...owner,
                sessionId,
                role: 'assistant',
                parts: [
                    { type: 'text', text: '18,646 orders' },
                    { type: 'tool-query', output: { sql: 'SELECT secret FROM sales' } },
                ],
            },
            { ...owner, sessionId, role: 'assistant', parts: [{ type: 'text', text: 'SELECT secret FROM private_orders' }] },
            { ...owner, sessionId, role: 'assistant', parts: [{ type: 'text', text: 'SQLSTATE: secret' }] },
        ]);
        const data = await workShareOperation(db, alice, sessionId, 'GET');
        assert.ok('entries' in data && data.entries);
        assert.equal(data.entries.length, 2);
        const result = data.entries.find(item => item.role === 'assistant');
        assert.ok(result);
        const share = await workShareOperation(db, alice, sessionId, 'POST', { title: 'Orders', kind: 'member', email: 'admin@example.test', ask: true, entryIds: [result.id] });
        assert.ok('id' in share);
        const ctx = { db, access: admin, shareId: share.id };
        const opened = await openShared(ctx);
        assert.deepEqual(opened.entries, [{ role: 'assistant', text: '18,646 orders' }]);
        assert.doesNotMatch(JSON.stringify(opened), /secret|private|SELECT|How many orders/i);
        assert.deepEqual(opened.actions, ['ask']);
        await assert.rejects(sharedWork(db, bob, share.id));
        await db.reportShares.saveReaderState(share.id, admin.userId, { questions: [{ question: 'My private question', answer: 'My private answer' }] });
        const standalone = await readerWork(ctx, { op: 'new', resume: true });
        assert.ok(standalone && standalone.source.kind === 'work');
        assert.equal(standalone.work.questions[0]?.answer, 'My private answer');
        const { id, revision } = standalone.work;
        await assert.rejects(
            readerWork(ctx, { op: 'ask', id, revision, question: 'How many?' }, async prompt => {
                assert.match(prompt, /18,646 orders/);
                assert.doesNotMatch(prompt, /SELECT|secret|private-original|How many orders|private.csv/i);
                await workShareOperation(db, alice, sessionId, 'DELETE', { shareId: share.id });
                return 'Late answer';
            }),
            { code: 403 },
        );
        await assert.rejects(readerWork(ctx, { op: 'read', id }));
        assert.deepEqual(await readerWorks(db, admin), []);
        await assert.rejects(db.reportShares.saveReaderState(share.id, admin.userId, { questions: [{ question: 'Late', answer: 'Late' }] }));
        assert.deepEqual((await db.reportShares.readerState(share.id, admin.userId)).questions, []);
        const org = await workShareOperation(db, alice, sessionId, 'POST', { title: 'Team snapshot', kind: 'organization', ask: false, entryIds: [result.id] });
        assert.ok('id' in org);
        const analyst = await db.organizations.resolveAccess('org', 'analyst');
        assert.ok(analyst);
        const coworker = { db, access: analyst, shareId: org.id };
        assert.deepEqual((await openShared(coworker)).actions, []);
        await database.update(schema.organizationMembers).set({ status: 'disabled' }).where(eq(schema.organizationMembers.userId, 'analyst'));
        await assert.rejects(openShared(coworker));
        await database.update(schema.chatSessions).set({ archivedAt: new Date() }).where(eq(schema.chatSessions.id, sessionId));
        await database.update(schema.chatSessions).set({ archivedAt: null }).where(eq(schema.chatSessions.id, sessionId));
        await assert.rejects(sharedWork(db, admin, org.id));
        await assert.rejects(openShared(ctx));
        await assert.rejects(sharedWork(db, admin, share.id));
        assert.equal(
            (await sharedInbox(db, admin)).some(item => item.id === share.id),
            false,
        );
    });
    await database.update(schema.organizationMembers).set({ status: 'disabled' }).where(eq(schema.organizationMembers.userId, 'bob'));
    assert.equal((await read(internal.path, 'bob')).status, 404);
    assert.equal((await read(workspace.path, 'bob')).status, 404);
    assert.equal((await read(workspace.path, 'alice')).status, 200);
    await assert.rejects(publishReport(db, alice, documentId, { ...body, kind: 'organization', password: 'privatePass' }), { name: 'ZodError' });
    await assert.rejects(publishReport(db, alice, documentId, { ...body, password: 'short' }), { name: 'ZodError' });
    const password = 'privatePass';
    const locked = await publishReport(db, alice, documentId, { ...body, password });
    assert.equal(locked.share.protected, true);
    const prompt = await (await read(locked.path)).text();
    assert.match(prompt, /type="password"/);
    assert.doesNotMatch(prompt, /704,075|Shared overview|privatePass/);
    const failure = await unlock(locked.path, 'incorrect');
    assert.equal(failure.status, 403);
    assert.doesNotMatch(await failure.text(), /704,075|Shared overview|privatePass/);
    assert.match(await (await unlock(locked.path, password)).text(), /704,075/);
    for (let i = 0; i < 5; i++) assert.equal((await unlock(locked.path, 'wrong')).status, 403);
    assert.equal((await unlock(locked.path, password)).status, 429);
    await database
        .update(schema.reportShares)
        .set({ attemptWindow: new Date(0) })
        .where(eq(schema.reportShares.id, locked.share.id));
    assert.equal((await unlock(locked.path, password)).status, 200);
    assert.match(await (await read(locked.path)).text(), /type="password"/);
    for (const origin of ['https://*.example.test', 'https://portal.example.test/path', 'https://example.test;', 'http://portal.example.test', 'https://bob@example.test'])
        await assert.rejects(publishReport(db, alice, documentId, { ...body, kind: 'embed', origin }), /HTTPS/);
    const origin = 'https://portal.example.test';
    const embed = await publishReport(db, alice, documentId, { ...body, kind: 'embed', origin });
    assert.equal((await read(embed.path)).status, 404);
    assert.equal((await read(embed.path, undefined, { 'sec-fetch-dest': 'iframe', referer: origin + '.evil.test/' })).status, 404);
    const frame = await read(embed.path, undefined, { 'sec-fetch-dest': 'iframe', referer: origin + '/' });
    assert.equal(frame.status, 200);
    assert.match(frame.headers.get('Content-Security-Policy')!, /frame-ancestors https:\/\/portal\.example\.test;/);
    const link = await publishReport(db, alice, documentId, body);
    const response = await read(link.path);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Cache-Control')!, /no-store/);
    assert.match(response.headers.get('Content-Security-Policy')!, /frame-ancestors 'none'/);
    const html = await response.text();
    assert.match(html, /704,075\.4/);
    assert.doesNotMatch(html, privateText);
    await db.workDocuments.update({
        ...target,
        scope: base.scope,
        title: 'Changed',
        content: { markdown: 'Now different', evidence: [], visuals: [], knowledge: [] },
        expectedRevision: 4,
        source: 'user',
        status: 'ready',
    });
    assert.equal(await (await read(link.path)).text(), html);
    const listed = await db.reportShares.list(target);
    assert.equal(listed.length, 5);
    assert.doesNotMatch(JSON.stringify([listed, locked]), /tokenHash|passwordHash|privatePass|html|704,075/);
    await db.reportShares.revoke({ ...target, shareId: locked.share.id });
    assert.equal((await unlock(locked.path, password)).status, 404);
    assert.deepEqual(await db.reportShares.list({ ...target, userId: 'bob' }), []);
    await db.reportShares.revoke({ ...target, userId: 'bob', shareId: link.share.id });
    assert.equal((await read(link.path)).status, 200);
    await db.reportShares.revoke({ ...target, shareId: link.share.id });
    assert.equal((await read(link.path)).status, 404);
    const expiring = await publishReport(db, alice, documentId, body);
    await database
        .update(schema.reportShares)
        .set({ expiresAt: new Date(0) })
        .where(eq(schema.reportShares.id, expiring.share.id));
    assert.equal((await read(expiring.path)).status, 404);
    const original = await publishReport(db, alice, documentId, body);
    await database.update(schema.organizationMembers).set({ status: 'disabled' }).where(eq(schema.organizationMembers.userId, 'alice'));
    assert.equal((await read(original.path)).status, 404);
    await database.update(schema.organizationMembers).set({ status: 'active' }).where(eq(schema.organizationMembers.userId, 'alice'));
    await db.workDocuments.archive({ ...target, archived: true });
    await db.workDocuments.archive({ ...target, archived: false });
    assert.equal((await read(original.path)).status, 404);
    assert.deepEqual(await db.reportShares.list(target), []);
});

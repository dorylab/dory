import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { eq } from 'drizzle-orm';

import { chatSessions, organizationMembers, organizations, reportSnapshots, resultSets, user, workDocuments } from '../../src/postgres/schemas';
import { reportRetentionFixture } from './report-retention-fixture';

const owner = { organizationId: 'org', userId: 'alice' };
const empty = { markdown: '', visuals: [], evidence: [], knowledge: [] };

async function fixture(t: TestContext) {
    const f = await reportRetentionFixture();
    t.after(() => f.close());
    await f.db.insert(user).values({ id: owner.userId, name: 'Alice', email: 'alice@example.test' });
    await f.db.insert(organizations).values({ id: owner.organizationId, name: 'Reports', ownerUserId: owner.userId });
    await f.db.insert(organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
    return f;
}

test('save as forks a specific saved revision with its own snapshots, layouts and version history', async t => {
    const f = await fixture(t);
    await f.db.insert(chatSessions).values({ ...owner, id: 'destination', type: 'global' });
    const evidence = await f.seedEvidence('sales', [{ value: 704075.4 }]);
    const content: WorkDocumentContent = {
        ...empty,
        format: 'restricted-mdx',
        schemaVersion: 1,
        markdown: 'Hangzhou',
        body: 'Hangzhou\n\n<Table id="salesTable" />',
        visuals: [{ id: 'salesTable', title: 'Sales', type: 'table', evidenceId: 'sales' }],
        evidence: [evidence],
        embeds: { salesTable: { artifactId: 'sales', type: 'table', snapshotId: '', config: { title: 'Sales' } } },
        layouts: { version: 1, defaultLayout: 'dashboard', dashboard: [{ id: 'salesTable', span: 2 }], slides: [{ id: 'salesTable', breakBefore: true }] },
        workspaceOrigin: { baseRevision: 1, draftRevision: 2 },
        agentWrite: { requestId: 'original', revision: 2, visualIds: ['salesTable'] },
    };
    const original = await f.reports.create({ ...owner, title: 'Report', creationKey: 'initial', chatId: 'source', scope: { connectionIds: [] }, content: empty });
    const target = { ...owner, documentId: original.id };
    const edit = { ...target, scope: original.scope, source: 'user' as const, status: 'ready' as const };
    const saved = await f.reports.update({ ...edit, expectedRevision: 1, title: 'Saved', content });
    const latest = await f.reports.update({ ...edit, expectedRevision: 2, title: 'Latest', content: { ...empty, markdown: 'Later edit' } });
    await f.reports.initializeWorkingDraft({
        ...target,
        baseRevision: latest.revision,
        state: { title: 'Unpublished', content: latest.content, tabs: [], activeTabId: null, proseNeedsReview: false },
    });
    const input = { ...target, revision: saved.revision, title: 'My copy', chatId: 'destination', requestId: crypto.randomUUID() };
    const copy = await f.reports.saveAs(input);
    assert.notEqual(copy.id, original.id);
    assert.equal(copy.chatId, 'destination');
    assert.equal(copy.title, 'My copy');
    assert.equal(copy.version, 1);
    assert.equal(copy.revision, 1);
    assert.equal(copy.status, 'ready');
    assert.equal(copy.content.agentWrite, undefined);
    assert.equal(copy.content.workspaceOrigin, undefined);
    assert.deepEqual(copy.content.layouts, saved.content.layouts);
    assert.deepEqual(copy.content.visuals, saved.content.visuals);
    assert.equal(copy.content.body, saved.content.body);
    assert.equal((await f.reports.saveAs(input)).id, copy.id);
    const copied = { ...owner, documentId: copy.id };
    assert.equal(await f.reports.workingDraft({ ...copied, baseRevision: 1 }), null);
    assert.equal((await f.reports.versions(copied))[0].sourceChatId, 'destination');
    assert.deepEqual(await f.reports.get(target), latest);
    assert.equal((await f.reports.workingDraft({ ...target, baseRevision: latest.revision }))?.state.title, 'Unpublished');
    const snapshotId = copy.content.evidence[0].snapshotId;
    assert.ok(snapshotId && snapshotId !== saved.content.evidence[0].snapshotId);
    assert.equal(copy.content.embeds?.salesTable.snapshotId, snapshotId);
    assert.deepEqual(copy.content.evidence[0], { ...evidence, snapshotId });
    await f.db.delete(workDocuments).where(eq(workDocuments.id, original.id));
    const [snapshot] = await f.db.select().from(reportSnapshots).where(eq(reportSnapshots.id, snapshotId));
    assert.equal(snapshot.documentId, copy.id);
    assert.deepEqual(snapshot.evidence, copy.content.evidence[0]);
    assert.deepEqual((await f.reports.getVersion({ ...copied, revision: 1 })).content, copy.content);
});

test('save as requires an accessible saved version, destination and retained result', async t => {
    const f = await fixture(t);
    const original = await f.reports.create({ ...owner, title: 'Report', creationKey: 'initial', chatId: 'source', scope: { connectionIds: [] }, content: empty });
    const input = { ...owner, documentId: original.id, title: 'My copy', requestId: crypto.randomUUID(), revision: 2 };
    await assert.rejects(f.reports.saveAs(input), /REPORT_VERSION_REMOVED/);
    const evidence = await f.seedEvidence('orders');
    evidence.attachmentSource = { chatId: 'source', userId: owner.userId, files: [] };
    await f.reports.update({
        ...owner,
        documentId: original.id,
        expectedRevision: 1,
        scope: original.scope,
        source: 'user',
        status: 'ready',
        title: original.title,
        content: { ...empty, markdown: 'Results', evidence: [evidence] },
    });
    await f.db.insert(chatSessions).values([
        { ...owner, id: 'other', type: 'global' },
        { ...owner, id: 'archived', type: 'global', archivedAt: new Date() },
        { ...owner, id: 'foreign', type: 'global', userId: 'bob' },
    ]);
    await assert.rejects(f.reports.saveAs({ ...input, userId: 'bob' }), /Report unavailable/);
    await assert.rejects(f.reports.saveAs({ ...input, organizationId: 'other' }), /Report unavailable/);
    await assert.rejects(f.reports.saveAs({ ...input, chatId: 'other' }), /Attachments/);
    for (const chatId of ['archived', 'foreign', 'missing']) await assert.rejects(f.reports.saveAs({ ...input, chatId }), /Work unavailable/);
    const copy = await f.reports.saveAs(input);
    assert.equal(copy.chatId, original.chatId);
    assert.ok(copy.content.evidence[0].snapshotId);
    const artifact = await f.catalog.get({ ...owner, artifactId: 'orders' });
    const [record] = await f.db.select().from(resultSets).where(eq(resultSets.id, artifact.sourceResultSetId!));
    await f.store.resultSets.deleteResultSet(record.artifactRefJson);
    await assert.rejects(f.reports.saveAs({ ...input, requestId: crypto.randomUUID() }), /complete retained result/);
    assert.equal((await f.reports.list(owner)).length, 2);
    await f.reports.archive({ ...input, archived: true });
    await assert.rejects(f.reports.saveAs(input), /Report unavailable/);
});

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getOrganizationPermissionMap } from '@dory/shared/types/organization';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

test('an inaccessible project proposal can be discarded without exposing it or blocking another review', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'dory-report-review-'));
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
    const { resolveOrganizationAccess } = await import('@/lib/server/authz');
    const { listReportEditReviews, decideReportEdit } = await import('@/lib/server/report-edit-review');
    const database = await getClient();
    await migrate(database as unknown as PgliteDatabase, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    const db = await getDBService();
    const owner = { userId: 'alice', organizationId: 'org' };
    await database.insert(schema.user).values({ id: owner.userId, name: 'Alice', email: 'alice@example.test' });
    await database.insert(schema.organizations).values({ id: owner.organizationId, name: 'Reports', ownerUserId: owner.userId });
    await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
    await database
        .insert(schema.connections)
        .values({ id: 'sales', organizationId: owner.organizationId, type: 'sqlite', engine: 'sqlite', name: 'Sales', path: join(directory, 'sales.sqlite') });
    const access = await resolveOrganizationAccess(owner.organizationId, owner.userId);
    assert.ok(access);
    const projectDraft = { ...owner, name: 'Project', instructions: '', connectionIds: ['sales'], databasesByConnection: {}, knowledgeModelIds: [] };
    const project = await db.workProjects.create(projectDraft);
    const chat = await db.chat.createGlobalSession({ ...owner, projectId: project.id });
    const scope = {
        connectionIds: projectDraft.connectionIds,
        connectionMode: 'manual' as const,
        knowledgeMode: 'none' as const,
        projectId: project.id,
        projectRevision: project.revision,
    };
    const content = { markdown: '', visuals: [], knowledge: [], evidence: [] };
    const { id } = await db.workDocuments.create({ ...owner, scope, chatId: chat.id, creationKey: 'first', content, title: 'Sales' });
    const target = { ...owner, documentId: id };
    const saved = await db.workDocuments.update({
        ...target,
        scope,
        expectedRevision: 1,
        title: 'Sales',
        status: 'ready',
        source: 'user',
        content: { ...content, markdown: 'Saved' },
    });
    async function propose(requestId: string, markdown: string, projectRevision: number) {
        const turn = { ...target, requestId };
        await db.workDocuments.stageAgent({
            ...turn,
            scope: { ...scope, projectRevision },
            sourceChatId: chat.id,
            title: 'Sales',
            expectedRevision: saved.revision,
            status: 'ready',
            content: { ...content, markdown },
        });
        await db.workDocuments.finishAgent(turn);
    }
    await propose('first', 'Confidential text', project.revision);
    const [original] = (await listReportEditReviews(db, access, id)).edits;
    assert.ok('after' in original);
    assert.equal(original.after.body, 'Confidential text');
    await db.workProjects.update({ ...projectDraft, projectId: project.id, revision: project.revision, name: 'Renamed' });
    await propose('second', 'Revised proposal', project.revision + 1);
    const { edits } = await listReportEditReviews(db, access, id);
    assert.equal(edits.length, 2);
    const stale = edits.find(item => item.requestId === 'first')!;
    const current = edits.find(item => item.requestId === 'second')!;
    assert.deepEqual(stale, { requestId: 'first', token: original.token, submittedAt: original.submittedAt, unavailable: true });
    assert.ok('after' in current);
    assert.equal(current.after.body, 'Revised proposal');
    const discard = { action: 'discard', requestId: 'first', token: stale.token };
    await assert.rejects(decideReportEdit(db, access, id, { ...discard, action: 'approve' }), /project changed/);
    await assert.rejects(decideReportEdit(db, { ...access, permissions: getOrganizationPermissionMap('viewer') }, id, discard), /edit access/);
    await assert.rejects(decideReportEdit(db, { ...access, userId: 'bob' }, id, discard), /unavailable/);
    await assert.rejects(decideReportEdit(db, access, id, { ...discard, token: current.token }), /no longer pending/);
    process.env.DORY_WORK_REPORT_DISABLED_STAGES = 'P1';
    try {
        await assert.rejects(decideReportEdit(db, access, id, { action: 'approve', requestId: 'second', token: current.token }), /P1/);
        await decideReportEdit(db, access, id, discard);
        await decideReportEdit(db, access, id, discard);
        assert.equal((await db.workDocuments.getVersion({ ...target, revision: saved.revision })).content.markdown, 'Saved');
    } finally {
        delete process.env.DORY_WORK_REPORT_DISABLED_STAGES;
    }
    assert.equal((await db.workDocuments.get(target)).revision, saved.revision);
    assert.deepEqual(
        (await listReportEditReviews(db, access, id)).edits.map(item => item.requestId),
        ['second'],
    );
    await decideReportEdit(db, access, id, { action: 'approve', requestId: 'second', token: current.token });
    const updated = await db.workDocuments.get(target);
    assert.equal(updated.revision, saved.revision + 1);
    assert.equal(updated.content.markdown, 'Revised proposal');
    assert.equal((await listReportEditReviews(db, access, id)).edits.length, 0);
});

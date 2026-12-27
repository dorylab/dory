import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getOrganizationPermissionMap } from '@dory/shared/types/organization';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import type { OrganizationAccess } from '@/lib/server/authz';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

test('save as uses the authenticated owner and never accepts client content or unauthorized Work targets', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'dory-save-as-'));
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
    const { saveReportAs } = await import('@/lib/server/report-save-as');
    const database = await getClient();
    await migrate(database as unknown as PgliteDatabase, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    const db = await getDBService();
    const owner = { userId: 'alice', organizationId: 'org' };
    await database.insert(schema.user).values({ id: owner.userId, name: 'Alice', email: 'alice@example.test' });
    await database.insert(schema.organizations).values({ id: owner.organizationId, name: 'Reports', ownerUserId: owner.userId });
    await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
    await database.insert(schema.chatSessions).values({ ...owner, type: 'global', id: 'chat' });
    const permissions = getOrganizationPermissionMap('owner');
    const access: OrganizationAccess = { ...owner, permissions, isMember: true, role: 'owner', source: 'local', organization: null };
    const scope = { connectionIds: [] };
    const content = { markdown: '', evidence: [], visuals: [], knowledge: [] };
    const { id } = await db.workDocuments.create({ ...owner, scope, title: 'Report', content, creationKey: 'report' });
    const saved = await db.workDocuments.update({
        ...owner,
        scope,
        documentId: id,
        title: 'Report',
        content: { ...content, markdown: 'Saved text' },
        expectedRevision: 1,
        status: 'ready',
        source: 'user',
    });
    const input = { revision: saved.revision, title: '  Copy  ', requestId: crypto.randomUUID(), chatId: 'chat' };
    await assert.rejects(saveReportAs(db, null, id, input), /Report edit access/);
    await assert.rejects(saveReportAs(db, { ...access, permissions: getOrganizationPermissionMap('viewer') }, id, input), /Report edit access/);
    const noWork = { ...access, permissions: { ...permissions, work: { read: true, write: false } } };
    await assert.rejects(saveReportAs(db, noWork, id, input), /Work access/);
    await assert.rejects(saveReportAs(db, access, id, { ...input, chatId: 'unavailable' }), /Work unavailable/);
    for (const fields of [{ title: '  ' }, { title: 'x'.repeat(161) }, { revision: 0 }, { userId: 'bob' }, { content }, { scope }, { chatId: '' }]) {
        await assert.rejects(saveReportAs(db, access, id, { ...input, ...fields }), { name: 'ZodError' });
    }
    assert.equal((await db.workDocuments.list(owner)).length, 1);
    const copy = await saveReportAs(db, access, id, input);
    assert.equal(copy.title, 'Copy');
    assert.equal(copy.chatId, 'chat');
    assert.equal(copy.content.markdown, 'Saved text');
    for (const field of ['creationKey', 'userId', 'organizationId', 'sourceHistory']) assert.equal(field in copy, false);
    const standalone = await saveReportAs(db, noWork, id, { ...input, chatId: undefined });
    assert.equal(standalone.chatId, null);
    assert.notEqual(standalone.id, copy.id);
});

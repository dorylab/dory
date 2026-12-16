import assert from 'node:assert/strict';
import type { NextRequest } from 'next/server';
import { getDBService } from '@dory/database';
import { resolveAiExecution } from '../../lib/ai/execution/resolver';
import { resolveAiAvailability } from '../../lib/server/ai-availability';
import { resolveBackgroundAccess } from '../../lib/server/authz/background';
import { documentGenerationExecutionContext } from '../../lib/server/knowledge-document-generation-worker';

export async function checkLocalWorkspace(organizationId: string, userId: string, req: NextRequest) {
    const db = await getDBService();
    const access = await resolveBackgroundAccess(db, organizationId, userId);
    assert.ok(access?.permissions.knowledge.write && access.permissions.aiSettings.manage && access.permissions.workspace.write);
    assert.equal(await resolveBackgroundAccess(db, organizationId, 'another-user'), null);

    const { connection } = await db.connections.create(userId, organizationId, {
        connection: { organizationId, type: 'sqlite', engine: 'sqlite', name: 'Local SQL', host: null, port: null, path: ':memory:' },
        identities: [],
    });
    const scope = { organizationId, userId, connectionId: connection.id };
    const folder = await db.savedQueryFolders.create({ ...scope, name: 'Local folder' });
    const saved = await db.savedQueries.create({ ...scope, folderId: folder.id, title: 'My SQL', sqlText: 'SELECT 1' });
    assert.equal((await db.savedQueries.getById({ ...scope, id: saved.id }))?.folderId, folder.id);
    assert.equal(await db.savedQueries.getById({ ...scope, id: saved.id, userId: 'another-user' }), null);

    const options = { db, organizationId, role: 'action', includeModel: false } as const;
    const availability = { db, organizationId, req, access, anonymous: true };
    for (const purpose of ['default', 'workspace-analysis', 'work'] as const) {
        assert.deepEqual(await resolveAiAvailability({ ...availability, purpose }), { status: 'guest', canManage: true });
    }
    await assert.rejects(resolveAiExecution(options), /WORK_MODEL_UNAVAILABLE/);
    await assert.rejects(resolveAiExecution({ ...options, req }), /AI_GUEST_CONSENT_REQUIRED/);
    const provider = await db.organizationAiProviders.create({
        organizationId,
        createdByUserId: userId,
        provider: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'my-local-model',
        isDefault: true,
    });
    for (const purpose of ['default', 'workspace-analysis', 'work'] as const) {
        assert.deepEqual(await resolveAiAvailability({ ...availability, purpose }), { status: 'ready', canManage: true });
    }
    for (const request of [req, undefined]) {
        const execution = await resolveAiExecution({ ...options, req: request });
        assert.equal(execution.transport, 'local');
        assert.equal(execution.organizationProviderId, provider.id);
    }
    assert.equal(await documentGenerationExecutionContext(db, organizationId, req), null);
}

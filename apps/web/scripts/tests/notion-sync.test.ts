import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

import { ActionRegistry, executeAction, type ActionContext } from '@dory/actions';
import type { DBService } from '@dory/database';
import { PostgresKnowledgeRepository } from '@dory/database/postgres/impl/knowledge';
import { PostgresOrganizationsRepository } from '@dory/database/postgres/impl/organization';
import { knowledgeModels, organizationMembers, organizations, user } from '@dory/database/postgres/schemas';
import type { PostgresDBClient } from '@dory/shared';
import { getOrganizationPermissionMap } from '@dory/shared/types/organization';
import { notionKnowledgeActions, notionSelectionFields } from '@/lib/actions/server/domains/knowledge/notion';
import type { WebActionServices } from '@/lib/actions/server/types';
import { getKnowledgeConnectorSyncRunner } from '@/lib/server/knowledge-connector-sync';

test('Notion actions and deferred sync enforce sharing, tenant and live permissions, and preserve the last snapshot on revocation', async t => {
    const env = { DORY_RUNTIME: process.env.DORY_RUNTIME, DORY_STORAGE_PROFILE: process.env.DORY_STORAGE_PROFILE, DS_SECRET_KEY: process.env.DS_SECRET_KEY };
    t.after(() => {
        for (const [key, value] of Object.entries(env)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    process.env.DORY_RUNTIME = 'web';
    delete process.env.DORY_STORAGE_PROFILE;
    process.env.DS_SECRET_KEY = Buffer.alloc(32, 7).toString('base64');

    const client = new PGlite();
    t.after(() => client.close());
    const storage = drizzle(client);
    await migrate(storage, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    const knowledge = new PostgresKnowledgeRepository();
    const members = new PostgresOrganizationsRepository();
    await knowledge.init(storage as unknown as PostgresDBClient);
    await members.init(storage as unknown as PostgresDBClient);
    const db = { knowledge, organizations: members } as DBService;
    const admin = { organizationId: 'org', userId: 'alice' };
    const model = { knowledgeModelId: 'model' };
    const scope = { organizationId: admin.organizationId, ...model };
    await storage.insert(user).values([
        { id: admin.userId, name: 'Alice', email: 'alice@example.test' },
        { id: 'bob', name: 'Bob', email: 'bob@example.test' },
    ]);
    await storage.insert(organizations).values({ id: admin.organizationId, name: 'Analytics', ownerUserId: 'bob' });
    await storage.insert(organizationMembers).values([
        { ...admin, role: 'admin', status: 'active' },
        { organizationId: admin.organizationId, userId: 'bob', role: 'owner', status: 'active' },
    ]);
    const changeRole = (role: 'member' | 'admin') => storage.update(organizationMembers).set({ role }).where(eq(organizationMembers.userId, admin.userId));
    await storage.insert(knowledgeModels).values([
        { id: model.knowledgeModelId, name: 'Docs', organizationId: admin.organizationId },
        { id: 'external', name: 'Other', organizationId: 'other' },
    ]);

    const pageId = randomUUID();
    const workspaceId = randomUUID();
    const token = 'ntn_test_private';
    let downgrade = false;
    let revoked = false;
    const requests = t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer ' + token);
        if (revoked) return Response.json({ message: token }, { status: 401 });
        const base = 'https://api.notion.com/v1/';
        if (url === base + 'users/me')
            return Response.json({
                object: 'user',
                type: 'bot',
                id: randomUUID(),
                bot: { owner: { type: 'workspace' }, workspace_id: workspaceId, workspace_name: 'Docs' },
            });
        if (url === base + 'pages/' + pageId)
            return Response.json({
                object: 'page',
                id: pageId,
                parent: { type: 'workspace' },
                in_trash: false,
                properties: { title: { type: 'title', title: [{ plain_text: 'Revenue' }] } },
            });
        if (url.startsWith(base + 'blocks/' + pageId + '/children?')) return Response.json({ object: 'list', has_more: false, next_cursor: null, results: [] });
        assert.equal(url, base + 'pages/' + pageId + '/markdown?markdown_version=v2');
        if (downgrade) await changeRole('member');
        return Response.json({ object: 'page_markdown', id: pageId, markdown: downgrade ? 'New content' : 'Original', truncated: false, unknown_block_ids: [] });
    });

    const registry = new ActionRegistry<WebActionServices>();
    registry.registerMany(notionKnowledgeActions);
    const tasks: Array<() => void | Promise<void>> = [];
    const defer = (task: () => void | Promise<void>) => tasks.push(task);
    async function flush() {
        assert.equal(tasks.length, 1);
        await tasks.shift()!();
    }
    const ctx: ActionContext<WebActionServices> = {
        ...admin,
        actor: { type: 'user', scopes: ['knowledge:write'] },
        access: { isMember: true, permissions: getOrganizationPermissionMap('admin') },
        services: { db, defer },
    };
    const external = { ...ctx, organizationId: 'other' };
    const setup = 'knowledge.getNotionConnectorSetup';
    const save = 'knowledge.saveNotionSelection';
    const { data: credential } = await executeAction<{ id: string; version: number }, WebActionServices>(registry, ctx, 'knowledge.saveNotionToken', { ...model, token });
    assert.deepEqual((await executeAction(registry, ctx, setup, model)).data, { configured: true, credentials: [credential] });
    await assert.rejects(executeAction(registry, external, setup, model), /Knowledge base not found/);
    const input = { ...model, credentialId: credential.id, credentialVersion: credential.version, pageIds: [pageId], sharingConfirmed: true };
    await assert.rejects(executeAction(registry, external, save, { ...input, knowledgeModelId: 'external' }), /credential unavailable/);
    await assert.rejects(executeAction(registry, ctx, save, { ...input, sharingConfirmed: false }), { code: 'ACTION_INPUT_INVALID' });
    assert.equal(requests.mock.callCount(), 1);
    assert.equal(tasks.length, 0);

    const { data: connector } = await executeAction<{ id: string }, WebActionServices>(registry, ctx, save, input);
    await flush();
    const status = () => knowledge.getConnectorById(connector.id);
    const [original] = await knowledge.listKnowledgeSources(scope);
    const content = async () => (await knowledge.getKnowledgeSource({ ...scope, id: original.id })).contentText;
    assert.equal((await status()).status, 'ready');
    assert.equal(await content(), '# Revenue\n\nOriginal');
    const [stored] = await knowledge.listConnectors(scope);
    assert.deepEqual(notionSelectionFields(stored, true).notionPageIds, [pageId]);
    const row = notionSelectionFields(stored, false);
    assert.equal(row.notionPageCount, 1);
    assert.equal(row.notionPageIds, undefined);
    assert.equal(row.notionCredentialId, undefined);

    async function refresh() {
        await knowledge.queueConnectorSync({ connectorId: connector.id });
        getKnowledgeConnectorSyncRunner(db).wake(defer);
        await flush();
    }
    downgrade = true;
    await refresh();
    assert.match((await status()).lastError ?? '', /access denied/);
    assert.equal(await content(), '# Revenue\n\nOriginal');
    const before = requests.mock.callCount();
    await refresh();
    assert.equal(requests.mock.callCount(), before);
    await changeRole('admin');
    revoked = true;
    await refresh();
    assert.equal((await status()).status, 'disabled');
    assert.equal((await knowledge.notion.getCredential(admin.organizationId, credential.id)).status, 'invalid');
    assert.equal(await content(), '# Revenue\n\nOriginal');
});

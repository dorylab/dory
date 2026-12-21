import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import type { PostgresDBClient } from '@dory/shared';
import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { Pool } from 'pg';

import { PostgresKnowledgeRepository } from '../../src/postgres/impl/knowledge';
import { knowledgeConnectors, knowledgeConnectorSyncJobs, knowledgeModels } from '../../src/postgres/schemas/knowledge';

const scope = { organizationId: 'org', knowledgeModelId: 'model' };
const workspace = { organizationId: scope.organizationId, workspaceId: randomUUID(), workspaceName: 'Notion team', tokenEncrypted: 'encrypted-one' };
const parent = { id: randomUUID(), name: 'Reports' };
const child = { id: randomUUID(), name: 'Finance' };
const page = {
    path: 'page/' + child.id + '.md',
    title: child.name,
    contentText: '# Finance',
    sha: 'v1',
    sourceUrl: 'https://www.notion.so/' + child.id.replaceAll('-', ''),
    folderTrail: [parent],
};

async function fixture(t: TestContext) {
    const url = process.env.DORY_NOTION_TEST_POSTGRES_URL;
    let db: PostgresDBClient;
    if (url) {
        const name = 'notion_' + randomUUID().replaceAll('-', '');
        const admin = new Pool({ connectionString: url });
        await admin.query('CREATE DATABASE ' + name);
        const target = new URL(url);
        target.pathname = '/' + name;
        const pool = new Pool({ connectionString: target.href });
        t.after(async () => {
            await pool.end();
            try {
                await admin.query('DROP DATABASE ' + name);
            } finally {
                await admin.end();
            }
        });
        db = drizzlePg(pool);
        await migratePg(db, { migrationsFolder: new URL('../../src/postgres/migrations', import.meta.url).pathname });
    } else {
        const client = new PGlite();
        t.after(() => client.close());
        const memory = drizzle(client);
        await migrate(memory, { migrationsFolder: new URL('../../src/pglite/migrations', import.meta.url).pathname });
        db = memory as unknown as PostgresDBClient;
    }
    const repo = new PostgresKnowledgeRepository();
    await repo.init(db);
    await db.insert(knowledgeModels).values([
        { id: scope.knowledgeModelId, organizationId: scope.organizationId, name: 'Knowledge' },
        { id: 'second', organizationId: scope.organizationId, name: 'Second' },
        { id: 'external', organizationId: 'other', name: 'Other' },
    ]);
    const store = repo.notion;
    const credential = await store.saveCredential(workspace);
    const selection = { ...scope, userId: 'admin', credentialId: credential.id, credentialVersion: credential.version, pageIds: [parent.id] };
    async function claim() {
        const job = await repo.claimConnectorSyncJob();
        assert.ok(job?.leaseToken);
        return { jobId: job.id, connectorId: job.connectorId, leaseToken: job.leaseToken, configRevision: job.configRevision };
    }
    return { db, repo, store, credential, selection, claim };
}

test('Notion credentials are private to the organization and cannot be replaced by a different workspace', async t => {
    const { repo, store, selection, credential } = await fixture(t);
    assert.equal('tokenEncrypted' in credential, false);
    assert.deepEqual(await store.listCredentials(scope.organizationId), [credential]);
    assert.deepEqual(await store.listCredentials('other'), []);
    await assert.rejects(store.getCredential('other', credential.id), /unavailable/);
    await assert.rejects(store.saveCredential(workspace), /existing Notion workspace/);
    const other = await store.saveCredential({ ...workspace, organizationId: 'other', tokenEncrypted: 'other-key' });
    assert.notEqual(other.id, credential.id);
    const replacement = { id: credential.id, version: credential.version };
    await assert.rejects(store.saveCredential({ ...workspace, replacement, workspaceId: randomUUID(), tokenEncrypted: 'wrong' }), /mismatch/);
    await assert.rejects(store.saveCredential({ ...workspace, replacement, organizationId: 'other' }), /mismatch/);
    await store.invalidateCredential('other', credential.id, credential.version);
    const unchanged = await store.getCredential(scope.organizationId, credential.id);
    assert.equal(unchanged.tokenEncrypted, workspace.tokenEncrypted);
    assert.equal(unchanged.status, 'active');
    await assert.rejects(store.saveSelection({ ...selection, credentialId: other.id }), /credential unavailable/);
    await assert.rejects(store.saveSelection({ ...selection, knowledgeModelId: 'external' }), /model unavailable/);
    await assert.rejects(store.saveSelection({ ...selection, pageIds: [] }), /Select a Notion page/);
    assert.deepEqual(await repo.listConnectors(scope), []);
    assert.equal(await repo.claimConnectorSyncJob(), null);
});

test('revocation disables every linked model and rotation requeues each once, ignoring late failures and stale credentials', async t => {
    const { db, repo, store, selection, credential, claim } = await fixture(t);
    const first = await store.saveSelection(selection);
    const running = await claim();
    const second = await store.saveSelection({ ...selection, knowledgeModelId: 'second' });
    await store.invalidateCredential(scope.organizationId, credential.id, credential.version);
    assert.equal((await store.getCredential(scope.organizationId, credential.id)).status, 'invalid');
    for (const { id } of [first, second]) {
        assert.equal((await repo.getConnectorById(id)).status, 'disabled');
        await assert.rejects(repo.queueConnectorSync({ connectorId: id }), /unavailable/);
    }
    assert.ok((await db.select().from(knowledgeConnectorSyncJobs)).every(job => job.status === 'failed' && !job.leaseToken));
    await assert.rejects(repo.applyConnectorSnapshot({ ...running, files: [page] }), /unavailable/);
    await assert.rejects(store.saveSelection(selection), /credential unavailable/);
    await repo.queueDueConnectors('notion');
    assert.equal(await repo.claimConnectorSyncJob(), null);

    const rotate = { ...workspace, replacement: { id: credential.id, version: credential.version }, tokenEncrypted: 'encrypted-two', workspaceName: 'Renamed team' };
    const updated = await store.saveCredential(rotate);
    assert.equal(updated.id, credential.id);
    assert.equal(updated.version, credential.version + 1);
    assert.equal(updated.status, 'active');
    await assert.rejects(store.saveCredential(rotate), /token changed/);
    await assert.rejects(store.saveSelection(selection), /credential unavailable/);
    await store.invalidateCredential(scope.organizationId, credential.id, credential.version);
    await repo.finishConnectorSyncJob({ ...running, error: 'Old token rejected', retryAt: new Date() });
    assert.equal((await store.getCredential(scope.organizationId, credential.id)).tokenEncrypted, rotate.tokenEncrypted);
    for (const { id } of [first, second]) {
        const row = await repo.getConnectorById(id);
        assert.equal(row.status, 'pending');
        assert.equal(row.displayName, rotate.workspaceName);
        assert.equal(row.lastError, null);
    }
    const jobs = [await claim(), await claim()];
    assert.deepEqual(new Set(jobs.map(job => job.connectorId)), new Set([first.id, second.id]));
    for (const job of jobs) {
        await repo.applyConnectorSnapshot({ ...job, files: [page] });
        await repo.finishConnectorSyncJob(job);
    }
    assert.equal(await repo.claimConnectorSyncJob(), null);
});

test('the first Notion sync runs immediately and the hourly scheduler does not duplicate it', async t => {
    const { db, repo, store, selection, claim } = await fixture(t);
    assert.equal(await repo.nextMaintenanceAt(['notion']), null);
    const connector = await store.saveSelection(selection);
    const queued = await repo.nextMaintenanceAt(['notion']);
    assert.ok(queued !== null && queued <= Date.now());
    const initial = await claim();
    const lease = await repo.nextMaintenanceAt(['notion']);
    assert.ok(lease !== null && lease > Date.now() && lease <= Date.now() + 300_001);
    assert.equal(initial.connectorId, connector.id);
    await repo.queueDueConnectors('notion');
    const before = Date.now();
    await repo.applyConnectorSnapshot({ ...initial, files: [page] });
    await repo.finishConnectorSyncJob(initial);
    const { nextSyncAt } = await repo.getConnectorById(connector.id);
    assert.equal(await repo.nextMaintenanceAt(['drive']), null);
    assert.equal(await repo.nextMaintenanceAt(['notion']), nextSyncAt.getTime());
    assert.ok(nextSyncAt.getTime() >= before + 3_600_000 && nextSyncAt.getTime() <= Date.now() + 3_600_000);
    await repo.queueDueConnectors('notion');
    assert.equal(await repo.claimConnectorSyncJob(), null);
    await db
        .update(knowledgeConnectors)
        .set({ nextSyncAt: new Date(0) })
        .where(eq(knowledgeConnectors.id, connector.id));
    await repo.queueDueConnectors('notion');
    await repo.queueDueConnectors('notion');
    const next = await claim();
    assert.notEqual(next.jobId, initial.jobId);
    assert.equal(next.connectorId, connector.id);
    await repo.applyConnectorSnapshot({ ...next, files: [page] });
    await repo.finishConnectorSyncJob(next);
    assert.equal(await repo.claimConnectorSyncJob(), null);
});

test('Notion pages stay read-only and keep their identity across edits, moves and renames until disconnected', async t => {
    const { repo, store, selection, claim } = await fixture(t);
    const manual = await repo.createKnowledgeSource({ ...scope, fileName: 'local.md', contentText: 'Keep me' });
    const connector = await store.saveSelection({ ...selection, pageIds: [parent.id, parent.id] });
    const initial = await claim();
    const { id } = connector;
    assert.deepEqual((await repo.getConnectorById(id)).notionPageIds, [parent.id]);
    await assert.rejects(store.saveSelection(selection), /already connected/);
    await assert.rejects(repo.deleteConnector({ organizationId: 'other', connectorId: id }), /not found/);
    const root = { ...page, title: parent.name, path: 'page/' + parent.id + '.md', sourceUrl: 'https://www.notion.so/' + parent.id.replaceAll('-', ''), contentText: '# Reports' };
    const folders = [{ ...parent, parent: '' }];
    await repo.applyConnectorSnapshot({ ...initial, files: [root, page], folders });
    await repo.finishConnectorSyncJob(initial);
    const documents = await repo.listKnowledgeSources(scope);
    const original = documents.find(doc => doc.remotePath === page.path)!;
    assert.equal(original.fileName, child.name);
    assert.equal(original.connectorProvider, 'notion');
    assert.deepEqual(original.folderTrail, [parent]);
    assert.equal(original.sourceUrl, page.sourceUrl);
    assert.deepEqual((await repo.directory.list(scope)).connectors[0].syncedFolders, folders);
    const search = await repo.directory.search(scope.organizationId, {
        query: child.name,
        offset: 0,
        limit: 10,
        includeRules: false,
        queryFolderName: 'Queries',
        guideName: 'Guide',
    });
    assert.deepEqual(search.items.find(item => item.id === original.id)?.path, ['Knowledge', workspace.workspaceName, parent.name, child.name]);
    const source = { ...scope, id: original.id };
    await assert.rejects(repo.updateKnowledgeSource({ ...source, contentText: 'Overwrite' }), /read-only/);
    await assert.rejects(repo.deleteKnowledgeSource(source), /read-only/);
    await assert.rejects(repo.directory.change(scope, { kind: 'document', operation: 'move', id: original.id, parentId: null }, true), /read-only/);

    await repo.queueConnectorSync({ connectorId: id });
    const stale = await claim();
    const edit = { ...selection, pageIds: [child.id], editing: { id, revision: stale.configRevision } };
    await assert.rejects(store.saveSelection({ ...edit, knowledgeModelId: 'second' }), /selection changed/);
    assert.equal((await store.saveSelection(edit)).id, id);
    await assert.rejects(store.saveSelection(edit), /selection changed/);
    await assert.rejects(repo.applyConnectorSnapshot({ ...stale, files: [] }), /selection changed/);
    await assert.rejects(repo.applyConnectorSnapshot({ ...stale, configRevision: undefined, files: [] }), /lease expired/);
    await repo.finishConnectorSyncJob({ ...stale, error: 'Stale worker' });
    assert.equal((await repo.getConnectorById(id)).status, 'pending');
    assert.deepEqual(await repo.listKnowledgeSources(scope), documents);
    const fresh = await claim();
    assert.equal(fresh.configRevision, stale.configRevision + 1);
    assert.deepEqual((await repo.getConnectorById(id)).notionPageIds, [child.id]);
    const renamed = { ...page, title: 'Revenue', folderTrail: [], contentText: '# Revenue', sha: 'v2' };
    await repo.applyConnectorSnapshot({ ...fresh, files: [renamed], folders: [] });
    await repo.finishConnectorSyncJob(fresh);
    const moved = await repo.getKnowledgeSource(source);
    assert.equal(moved.fileName, renamed.title);
    assert.deepEqual(moved.folderTrail, []);
    assert.equal(moved.contentText, renamed.contentText);
    assert.equal((await repo.searchKnowledgeSources({ ...scope, query: 'Revenue' }))[0].sourceUrl, page.sourceUrl);
    assert.deepEqual((await repo.directory.list(scope)).connectors[0].syncedFolders, []);
    assert.equal((await repo.listKnowledgeSources(scope)).length, 2);
    await repo.deleteConnector({ organizationId: scope.organizationId, connectorId: id });
    assert.deepEqual(
        (await repo.listKnowledgeSources(scope)).map(doc => doc.id),
        [manual.id],
    );
    assert.deepEqual(await repo.listConnectors(scope), []);
    assert.equal((await store.getCredential(scope.organizationId, selection.credentialId)).status, 'active');
});

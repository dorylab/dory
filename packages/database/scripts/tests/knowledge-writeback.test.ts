import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { PostgresDBClient } from '@dory/shared';
import type { KnowledgeProposalDraft } from '@dory/shared/types/knowledge-proposal';
import type { SqlHandoffEvidence } from '@dory/shared/types/sql-handoff';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle } from 'drizzle-orm/pglite';
import { Pool } from 'pg';

import { chatAnonymousOwnershipMigration } from '../../src/postgres/impl/organization/anonymous-migrations/chat';
import { PostgresWorkProjectsRepository } from '../../src/postgres/impl/work-projects';
import { PostgresArtifactsRepository } from '../../src/postgres/impl/artifacts';
import { PostgresChatRepository } from '../../src/postgres/impl/chat';
import { PostgresKnowledgeRepository } from '../../src/postgres/impl/knowledge';
import { chatMessages, connections, knowledgeProposalTasks, knowledgeSources, queryAudit, resultSets, sqlHandoffs, works } from '../../src/postgres/schemas';

const owner = { organizationId: 'org', userId: 'author' };
const scope = { ...owner, knowledgeModelId: 'kb' };
const thread = { ...owner, chatId: 'chat' };
const msg = { ...thread, messageId: 'user-message' };
const pointer = {
    connectionId: 'conn',
    database: 'main',
    resultSetId: 'result',
    setIndex: 0,
    sessionId: 'session',
    tabId: 'tab',
    rowCount: 1,
    sql: 'SELECT COUNT(*) FROM orders WHERE paid',
};
const evidence: SqlHandoffEvidence = {
    source: 'work',
    workId: 'work',
    items: [
        {
            title: 'Paid orders',
            result: pointer,
            original: { ...pointer, sql: 'SELECT COUNT(*) FROM orders', resultSetId: 'before' },
            sourceArtifactId: 'original',
            artifactId: 'changed',
            columns: ['count'],
            executedAt: new Date().toISOString(),
        },
    ],
};
const draft: KnowledgeProposalDraft = {
    kind: 'metric',
    itemIndex: 0,
    title: 'Paid orders',
    definition: 'Count paid orders',
    conditions: 'paid',
    exceptions: '',
    basis: 'filter added',
    inferred: true,
    fields: ['paid'],
};
const handoffInput = { ...thread, projectId: null, evidence, expiresAt: new Date(Date.now() + 120_000) };
const append = {
    ...owner,
    sessionId: thread.chatId,
    sqlHandoffContext: { locale: 'en' },
    message: { ...owner, sessionId: thread.chatId, id: msg.messageId, role: 'user' as const, parts: [{ type: 'text' as const, text: 'Try again' }] },
};

async function fixture(t: TestContext, persistent = false) {
    let reconnect: () => Promise<PostgresDBClient>;
    let db: PostgresDBClient;
    let exec: (statement: string) => Promise<unknown>;
    const url = process.env.DORY_GENERATION_TEST_POSTGRES_URL;
    if (url) {
        const name = 'writeback_' + randomUUID().replaceAll('-', '');
        const admin = new Pool({ connectionString: url });
        await admin.query('CREATE DATABASE ' + name);
        const target = new URL(url);
        target.pathname = '/' + name;
        let pool = new Pool({ connectionString: target.toString() });
        reconnect = async () => {
            await pool.end();
            pool = new Pool({ connectionString: target.toString() });
            return drizzlePg(pool);
        };
        t.after(async () => {
            await pool.end();
            await admin.query('DROP DATABASE ' + name);
            await admin.end();
        });
        db = drizzlePg(pool);
        exec = statement => pool.query(statement);
    } else {
        const directory = persistent ? await mkdtemp(path.join(os.tmpdir(), 'dory-handoff-')) : undefined;
        let client = new PGlite(directory);
        reconnect = async () => {
            assert.ok(directory);
            await client.close();
            client = new PGlite(directory);
            return drizzle(client) as unknown as PostgresDBClient;
        };
        t.after(async () => {
            await client.close();
            if (directory) await rm(directory, { recursive: true, force: true });
        });
        db = drizzle(client) as unknown as PostgresDBClient;
        exec = statement => client.exec(statement);
    }
    const migrations = readMigrationFiles({ migrationsFolder: new URL('../../src/' + (url ? 'postgres' : 'pglite') + '/migrations', import.meta.url).pathname });
    const upgrade = migrations.findIndex(m => m.sql.some(s => s.includes('CREATE TABLE knowledge_source_versions')));
    assert.ok(upgrade > 0);
    for (const m of migrations.slice(0, upgrade)) await exec(m.sql.join('\n'));
    await exec(`
        INSERT INTO "user" (id,name,email,email_verified) VALUES ('author','Author','test@example.test',true);
        INSERT INTO organizations (id,name,owner_user_id) VALUES ('org','Test','author');
        INSERT INTO members (id,organization_id,user_id,role) VALUES ('owner','org','author','owner');
        INSERT INTO connections (id, organization_id, name, type, engine, updated_at) VALUES
        ('conn','org','Warehouse','sqlite','sqlite',now()),('other','org','Test','sqlite','sqlite',now());
        INSERT INTO knowledge_models (id,organization_id,name) VALUES ('kb','org','Knowledge');
        INSERT INTO knowledge_model_sources (knowledge_model_id,connection_id) VALUES ('kb','conn'),('kb','other');
        INSERT INTO knowledge_sources(id,organization_id,knowledge_model_id,connection_id,file_name,format,content_text,byte_size) VALUES
        ('doc','org','kb','conn','Count.md','markdown','Count orders',12),
        ('different','org','kb','other','Other.md','markdown','Other',5),
        ('global','org','kb',NULL,'Shared.md','markdown','Shared',6),
        ('raw','org','kb','conn','Notes.txt','text','Raw',3),
        ('remote','org','kb','conn','Remote.md','markdown','Synced',6);
        INSERT INTO knowledge_connectors(id,organization_id,knowledge_model_id,provider) VALUES ('sync','org','kb','github');
        INSERT INTO knowledge_connector_items(connector_id,knowledge_source_id,remote_path,remote_sha) VALUES ('sync','remote','Remote.md','abc');
    `);
    for (const m of migrations.slice(upgrade)) await exec('BEGIN;\n' + m.sql.join('\n') + '\nCOMMIT;');
    const repo = new PostgresKnowledgeRepository();
    const chat = new PostgresChatRepository();
    await repo.init(db);
    await chat.init(db);
    await chat.createGlobalSession({ ...owner, id: thread.chatId });
    const store = repo.writeback;
    return { db, repo, chat, store, reconnect };
}

test('upgrade versions local Markdown only, including subsequent edits and newly created analysis rules', async t => {
    const { repo, store } = await fixture(t);
    const doc = { ...scope, sourceId: 'doc' };
    const baseline = await store.getVersion({ ...doc, revision: 1 });
    assert.equal(baseline.origin, 'baseline');
    assert.equal(baseline.contentText, 'Count orders');
    for (const sourceId of ['raw', 'remote']) {
        assert.deepEqual(await store.listVersions({ ...scope, sourceId }), []);
        await assert.rejects(repo.updateKnowledgeSource({ ...scope, id: sourceId, contentText: 'edit' }), /read-only/);
    }
    const edited = await repo.updateKnowledgeSource({ ...scope, id: 'doc', contentText: 'Qualified orders', expectedRevision: 1, updatedBy: owner.userId });
    assert.equal(edited.currentRevision, 2);
    assert.equal(edited.connectionId, 'conn');
    assert.equal((await store.getVersion({ ...doc, revision: 2 })).createdBy, owner.userId);
    await assert.rejects(repo.updateKnowledgeSource({ ...scope, id: 'doc', contentText: 'stale', expectedRevision: 1 }), /changed/);
    await assert.rejects(store.getVersion({ ...doc, organizationId: 'other', revision: 2 }), /unavailable/);
    const model = await repo.createModel({ ...owner, name: 'New knowledge', connectionIds: ['conn'] });
    const rules = await repo.getAnalysisRules(owner.organizationId, model.id);
    assert.equal(rules?.currentRevision, 1);
    assert.equal((await store.getVersion({ ...owner, knowledgeModelId: model.id, sourceId: rules!.id, revision: 1 })).contentText, rules!.contentText);
    const catalog = await repo.searchCatalog({ ...scope, connectionIds: ['conn'], query: 'Qualified', documents: true, queries: false });
    assert.equal(catalog.documents.find(row => row.id === 'doc')?.currentRevision, 2);
});

test('binding a message is atomic and scoped, retry-safe, and enqueues only on successful release', async t => {
    const f = await fixture(t, true);
    const { chat } = f;
    let { db, store } = f;
    const { id } = await store.createHandoff(handoffInput);
    assert.ok(await store.nextMaintenanceAt());
    assert.equal(await store.getHandoff({ ...thread, id, userId: 'other' }), null);
    await chat.createGlobalSession({ ...owner, id: 'other-chat' });
    const input = { ...append, sqlHandoffId: id, message: { ...append.message, metadata: { sqlHandoffId: id } } };
    const page = { ...thread, messageIds: [msg.messageId, 'answer', 'missing'] };
    await db.insert(works).values({ ...owner, workId: evidence.workId, status: 'completed', metadata: { source: 'internal_chat', chatId: thread.chatId } });
    assert.deepEqual(await store.listHandoffHistory(page), []);
    await assert.rejects(chat.appendMessage({ ...input, sessionId: 'other-chat' }), /expired/);
    assert.equal((await db.select().from(chatMessages)).length, 0);
    assert.equal((await store.getHandoff({ ...thread, id }))?.messageId, null);
    await Promise.all([chat.appendMessage(input), chat.appendMessage(input)]);
    assert.equal((await db.select().from(chatMessages)).length, 1);
    assert.equal((await store.getHandoff({ ...thread, id }))?.messageId, msg.messageId);
    const history = [{ messageId: msg.messageId, handoffId: id, projectId: null, evidence, workId: evidence.workId, reportScope: null }];
    assert.deepEqual(await store.listHandoffHistory(page), history);
    assert.deepEqual(await store.listHandoffHistory({ ...page, userId: 'other' }), []);
    assert.deepEqual(await store.listHandoffHistory({ ...page, organizationId: 'other' }), []);
    assert.deepEqual(await store.listHandoffHistory({ ...page, chatId: 'other-chat' }), []);
    await db
        .update(chatMessages)
        .set({ metadata: { sqlHandoffId: 'wrong' } })
        .where(eq(chatMessages.id, msg.messageId));
    assert.deepEqual(await store.listHandoffHistory(page), []);
    await db.update(chatMessages).set({ metadata: input.message.metadata }).where(eq(chatMessages.id, msg.messageId));
    await assert.rejects(chat.appendMessage({ ...input, message: { ...input.message, parts: [] } }), /changed/);
    await assert.rejects(chat.appendMessage({ ...input, message: { ...input.message, id: 'other' } }), /already used/);
    assert.equal((await store.getTask(msg))?.status, 'waiting');
    assert.equal(await store.getTask({ ...msg, userId: 'other' }), null);
    assert.equal(await store.claim(), null);
    assert.equal(await store.release({ ...msg, userId: 'other' }), false);
    const reply = {
        ...owner,
        sessionId: thread.chatId,
        finishSqlHandoff: { id, messageId: msg.messageId, skip: false },
        message: {
            ...owner,
            sessionId: thread.chatId,
            id: 'answer',
            role: 'assistant' as const,
            parts: [{ type: 'text' as const, text: 'Done' }],
            metadata: { userMessageId: msg.messageId, requestId: 'r' },
        },
    };
    await assert.rejects(chat.appendMessage({ ...reply, finishSqlHandoff: { ...reply.finishSqlHandoff, messageId: 'unrelated' } }), /does not match/);
    assert.equal(await store.claim(), null);
    await chat.appendMessage(reply);
    await chat.appendMessage(reply);
    assert.equal(await store.release(msg), false);
    const claims = await Promise.all([store.claim(), store.claim()]);
    assert.equal(claims.filter(Boolean).length, 1);
    const task = claims.find(Boolean)!;
    assert.deepEqual(task.context, input.sqlHandoffContext);
    assert.deepEqual(task.handoff.evidence, evidence);
    await db.update(knowledgeProposalTasks).set({ leaseExpiresAt: sql`clock_timestamp()-interval '1 second'` });
    await db.update(sqlHandoffs).set({ createdAt: sql`now()-interval '2 days'`, expiresAt: sql`now()-interval '1 day'` });
    // Drop every connection and reopen the on-disk database or PostgreSQL pool.
    db = await f.reconnect();
    const restarted = new PostgresKnowledgeRepository();
    await restarted.init(db);
    store = restarted.writeback;
    assert.deepEqual(await store.listHandoffHistory(page), history);
    const due = await store.nextMaintenanceAt();
    assert.ok(due !== null && due <= Date.now());
    const next = await store.claim();
    assert.ok(next);
    assert.equal(next.attempts, 2);
    assert.notEqual(next.leaseToken, task.leaseToken);
    assert.equal(await store.complete({ ...task, proposals: [draft] }), false);
    assert.equal(await store.fail({ ...next, error: 'retry' }), true);
    assert.equal(await store.retry(msg), true);
    const retry = await store.claim();
    assert.ok(retry);
    assert.equal(await store.complete({ ...retry, proposals: [] }), true);
    assert.equal((await store.getTask(msg))?.status, 'skipped');
    const expired = await store.createHandoff(handoffInput);
    await db
        .update(sqlHandoffs)
        .set({ expiresAt: sql`clock_timestamp()-interval '1 second'` })
        .where(eq(sqlHandoffs.id, expired.id));
    assert.equal(await store.getHandoff({ ...thread, id: expired.id }), null);
    assert.ok(await store.nextMaintenanceAt());
    assert.equal(await store.claim(), null);
    assert.equal(await store.nextMaintenanceAt(), null);
    assert.equal((await db.select().from(sqlHandoffs)).length, 1);
    assert.deepEqual(await store.listHandoffHistory(page), history);
    const projects = new PostgresWorkProjectsRepository(db);
    const project = await projects.create({ ...owner, name: 'Moved', instructions: '', connectionIds: ['conn'], databasesByConnection: {}, knowledgeModelIds: [] });
    await projects.move({ ...owner, sessionId: thread.chatId, projectId: project.id });
    assert.deepEqual(await store.listHandoffHistory(page), []);
});

test('history distinguishes lost artifact access from expired or removed result rows', async t => {
    const { db } = await fixture(t);
    const repo = new PostgresArtifactsRepository();
    await repo.init(db);
    const { resultSetId, connectionId } = pointer;
    const artifactId = 'artifact_' + resultSetId;
    const source = { organizationId: owner.organizationId, connectionId, createdByActorId: owner.userId, createdByActorType: 'user' };
    await db.insert(resultSets).values({
        ...source,
        id: resultSetId,
        sourceDatabaseName: pointer.database,
        sourceType: 'query-run',
        status: 'success',
        kind: 'sql-result-set',
        dataAvailability: 'full',
        artifactRefJson: { store: 'filesystem', artifactId, basePath: '', manifestPath: 'unused', dataAvailability: 'full' },
    });
    await repo.register({ ...source, id: artifactId, type: 'result_set', resourceId: resultSetId, sourceResultSetId: resultSetId });
    const lookup = (allowedIds = [connectionId]) => repo.handoffAvailability({ ...owner, artifactIds: [artifactId, 'missing'], allowedIds });
    const [live] = await lookup();
    assert.ok(live.readable && live.available);
    assert.equal(live.database, pointer.database);
    assert.equal((await lookup(['other']))[0].readable, false);
    await db
        .update(resultSets)
        .set({ expiresAt: new Date(0) })
        .where(eq(resultSets.id, resultSetId));
    assert.deepEqual(await lookup(), [{ ...live, available: false }]);
    await db.update(resultSets).set({ pinnedAt: new Date() }).where(eq(resultSets.id, resultSetId));
    assert.deepEqual(await lookup(), [live]);
    await db.update(resultSets).set({ dataAvailability: 'none' }).where(eq(resultSets.id, resultSetId));
    assert.deepEqual(await lookup(), [{ ...live, available: false }]);
});

async function prepareTask(
    { chat, store }: Pick<Awaited<ReturnType<typeof fixture>>, 'chat' | 'store'>,
    input: Parameters<PostgresKnowledgeRepository['writeback']['createHandoff']>[0],
    proposals = [draft],
) {
    const handoff = await store.createHandoff(input);
    await chat.appendMessage({ ...append, sqlHandoffId: handoff.id });
    await store.release(msg);
    const task = await store.claim();
    assert.ok(task);
    await store.complete({ ...task, proposals });
    return { handoff, proposals: (await store.getTask(msg))!.proposals };
}

test('confirmation checks evidence, scope and concurrency, restoring an immutable SQL example and its text together', async t => {
    const { chat, db, repo, store } = await fixture(t);
    const { handoff, proposals } = await prepareTask({ chat, store }, handoffInput, [draft, draft, draft, draft]);
    const id = proposals[0].id;
    assert.equal((await store.getProposal({ ...owner, id }))?.handoff.id, handoff.id);
    assert.equal(await store.getProposal({ ...owner, id, userId: 'other' }), null);
    const doc = { ...scope, sourceId: 'doc' };
    const example = { sql: pointer.sql, connectionId: 'conn', database: 'main', dialect: 'sqlite' };
    const confirm = { ...doc, id, expectedRevision: 1, connectionId: 'conn', fileName: 'Count.md', contentText: 'Paid orders', requestId: 'confirm', sqlExample: example };
    for (const sourceId of ['different', 'global', 'remote']) {
        await assert.rejects(store.confirm({ ...confirm, sourceId }), /cannot receive|read-only/);
    }
    await assert.rejects(store.confirm({ ...confirm, sqlExample: { ...example, sql: 'SELECT 1' } }), /does not match/);
    await assert.rejects(store.confirm({ ...confirm, sqlExample: { ...example, snapshotSources: [{ table: 'test', version: 1 }] } }), /Snapshot versions/);
    await assert.rejects(store.confirm({ ...confirm, userId: 'other' }), /unavailable/);
    assert.equal((await store.getProposal({ ...owner, id }))?.status, 'pending');
    const folder = await repo.directory.change(scope, { operation: 'create', name: 'Metrics', parentId: null }, true);
    await repo.directory.change(scope, { operation: 'move', kind: 'document', id: 'doc', parentId: folder.id }, true);
    const [version, replay] = await Promise.all([store.confirm(confirm), store.confirm(confirm)]);
    assert.equal(version.revision, 2);
    assert.deepEqual(version, replay);
    assert.deepEqual(version.sqlExample, example);
    assert.equal((await repo.getKnowledgeSource({ ...scope, id: 'doc' })).folderId, folder.id);
    assert.equal((await store.getProposal({ ...owner, id }))?.sourceVersion, 2);
    await assert.rejects(store.confirm({ ...confirm, contentText: 'redirect' }), /already used/);
    await assert.rejects(store.confirm({ ...confirm, requestId: 'again' }), /already handled/);
    assert.equal(await store.dismiss({ ...owner, id }), false);
    const conflicting = { ...confirm, id: proposals[1].id, requestId: 'second' };
    await assert.rejects(store.confirm(conflicting), /changed/);
    assert.equal(await store.dismiss({ ...owner, id: conflicting.id }), true);
    await assert.rejects(store.confirm({ ...conflicting, expectedRevision: 2 }), /already handled/);
    await repo.directory.change(scope, { operation: 'rename', kind: 'document', id: 'doc', name: 'Renamed.md' }, true);
    assert.deepEqual((await store.getVersion({ ...doc, revision: 3 })).sqlExample, example);
    const withoutExample = { ...confirm, id: proposals[2].id, requestId: 'third', fileName: 'Renamed.md', expectedRevision: 3, sqlExample: null, contentText: 'Qualified orders' };
    assert.equal((await store.confirm(withoutExample)).sqlExample, null);
    const restore = { ...doc, expectedRevision: 4, revision: 2, requestId: 'restore' };
    const restored = await store.restoreVersion(restore);
    assert.equal(restored.fileName, 'Count.md');
    assert.equal(restored.revision, 5);
    assert.equal(restored.restoredFrom, 2);
    assert.equal(restored.contentText, version.contentText);
    assert.deepEqual(restored.sqlExample, example);
    assert.deepEqual(await store.restoreVersion(restore), restored);
    await assert.rejects(store.restoreVersion({ ...restore, requestId: 'stale' }), /changed/);
    const create = { ...confirm, id: proposals[3].id, requestId: 'fourth', sourceId: null, expectedRevision: null, fileName: 'New.md' };
    await assert.rejects(store.confirm({ ...create, contentText: ' Paid  orders ' }), /already exists/);
    const newDocument = await store.confirm({ ...create, contentText: 'Orders must be paid' });
    assert.equal(newDocument.revision, 1);
    await db.delete(chatMessages).where(eq(chatMessages.id, msg.messageId));
    assert.equal(await store.getProposal({ ...owner, id }), null);
    const history = await store.listVersions(doc);
    assert.deepEqual(
        history.map(row => [row.revision, row.hasSql]),
        [
            [5, true],
            [4, false],
            [3, true],
            [2, true],
            [1, false],
        ],
    );
    assert.ok(!('contentText' in history[0]) && !('sqlExample' in history[0]));
    await db.delete(connections).where(eq(connections.id, 'conn'));
    const [source] = await db.select().from(knowledgeSources).where(eq(knowledgeSources.id, 'doc'));
    assert.equal(source.connectionId, 'conn');
    assert.deepEqual(await repo.searchKnowledgeSources({ ...scope, query: 'Paid orders' }), []);
    await assert.rejects(repo.getKnowledgeSource({ ...scope, id: 'doc' }), /not found/);
    await assert.rejects(store.restoreVersion({ ...restore, requestId: 'lost', expectedRevision: 5 }), /not available/);
});

test('project changes and anonymous account linking cannot redirect or expose private proposals', async t => {
    const f = await fixture(t);
    const { db, store } = f;
    const projects = new PostgresWorkProjectsRepository(db);
    const selection = { ...owner, name: 'Work', instructions: '', connectionIds: ['conn'], databasesByConnection: { conn: ['main'] }, knowledgeModelIds: ['kb'] };
    const project = await projects.create(selection);
    await projects.move({ ...owner, sessionId: thread.chatId, projectId: project.id });
    await assert.rejects(store.createHandoff(handoffInput), /unavailable/);
    const { handoff, proposals } = await prepareTask(f, { ...handoffInput, projectId: project.id }, [draft, draft]);
    const write = { ...scope, id: proposals[0].id, requestId: 'request', fileName: 'Paid.md', connectionId: 'conn', contentText: 'Paid only' };
    const updated = await projects.update({ ...selection, projectId: project.id, revision: project.revision, databasesByConnection: { conn: ['other'] } });
    await assert.rejects(store.confirm(write), /Project scope changed/);
    const removed = await projects.update({ ...selection, projectId: project.id, revision: updated.revision, knowledgeModelIds: [] });
    await assert.rejects(store.confirm(write), /Project scope changed/);
    await projects.update({ ...selection, projectId: project.id, revision: removed.revision });
    const saved = await store.confirm(write);
    const linked = { organizationId: 'other-org', userId: 'other-user' };
    await db.transaction(tx =>
        chatAnonymousOwnershipMigration.migrate(tx, {
            sourceOrganizationId: owner.organizationId,
            anonymousUserId: owner.userId,
            targetOrganizationId: linked.organizationId,
            newUserId: linked.userId,
        }),
    );
    for (const user of [owner, linked]) {
        assert.equal(await store.getHandoff({ ...user, id: handoff.id }), null);
        assert.equal(await store.getProposal({ ...user, id: proposals[1].id }), null);
        await assert.rejects(store.confirm({ ...write, ...user, id: proposals[1].id, requestId: 'second' }), /unavailable/);
    }
    assert.equal((await store.getVersion(saved)).createdBy, owner.userId);
    assert.deepEqual(await store.listVersions({ ...saved, organizationId: linked.organizationId }), []);
});

test('an installed connection can retain an SQL example only for the exact attested table versions', async t => {
    const f = await fixture(t);
    const { repo, store } = f;
    const connectionId = 'app_test';
    await repo.registerSnapshotSource(owner.organizationId, { id: connectionId, name: 'Snapshot', driverId: 'test' });
    await repo.addDataSource({ ...scope, connectionId });
    const snapshotSources = [{ table: 'orders', version: 7 }];
    const item = evidence.items[0];
    const result = { ...pointer, connectionId };
    const { proposals } = await prepareTask(f, {
        ...handoffInput,
        evidence: { ...evidence, items: [{ ...item, original: { ...item.original, connectionId }, result, snapshotSources }] },
    });
    const write = { ...scope, id: proposals[0].id, requestId: 'request', fileName: 'Paid.md', connectionId, contentText: 'Paid only' };
    const sqlExample = { connectionId, sql: result.sql, database: result.database };
    await assert.rejects(store.confirm({ ...write, sqlExample }), /Snapshot/);
    await assert.rejects(store.confirm({ ...write, sqlExample: { ...sqlExample, snapshotSources: [{ table: 'orders', version: 8 }] } }), /Snapshot/);
    const saved = await store.confirm({ ...write, sqlExample: { ...sqlExample, snapshotSources } });
    const version = await store.getVersion(saved);
    assert.deepEqual(version.sqlExample?.snapshotSources, snapshotSources);
    assert.equal(version.connectionId, connectionId);
});

test('candidate publication limits targets to the project and rereads both revisions before an atomic cross-base edit', async t => {
    const { db, repo, store } = await fixture(t);
    const target = { connectionId: 'conn', database: 'main', schema: null, table: 'orders' };
    await db.insert(chatMessages).values({ organizationId: owner.organizationId, sessionId: thread.chatId, id: 'answer', role: 'assistant', parts: [] });
    const candidate = await repo.candidates.capture({
        ...scope,
        sourceKey: 'work:answer',
        origin: 'chat',
        connectionId: 'conn',
        target,
        text: 'Exclude test orders',
        kind: 'business',
        impact: 'result',
    });
    const other = await repo.createModel({ ...owner, name: 'Operations', connectionIds: ['conn'] });
    const models = [{ id: 'kb', name: 'Finance' }, other];
    const ops = { ...owner, knowledgeModelId: other.id };
    const doc = await repo.createKnowledgeSource({ ...ops, fileName: 'Orders.md', contentText: 'Count shipped orders' });
    const targets = await store.candidateTargets(owner, candidate, models);
    assert.deepEqual(
        targets[0].documents.map(d => d.id),
        ['doc', 'global'],
    );
    assert.deepEqual(
        targets[1].documents.map(d => d.id),
        [doc.id],
    );
    const confirm = {
        ...ops,
        id: candidate.id,
        revision: candidate.revision,
        requestId: 'send',
        expectedRevision: 1,
        sourceId: doc.id,
        fileName: 'Orders.md',
        contentText: 'Count shipped orders excluding test orders.',
        sharedEntry: false,
        allowedConnectionIds: ['conn'],
    };
    const projects = new PostgresWorkProjectsRepository(db);
    const project = await projects.create({
        ...owner,
        name: 'Finance',
        instructions: '',
        connectionIds: ['conn'],
        databasesByConnection: { conn: ['main'] },
        knowledgeModelIds: ['kb'],
    });
    await projects.move({ ...owner, sessionId: thread.chatId, projectId: project.id });
    assert.deepEqual(
        (await store.candidateTargets(owner, candidate, models)).map(m => m.id),
        ['kb'],
    );
    await assert.rejects(store.confirmCandidateDocument(confirm), /accessible/);
    await projects.move({ ...owner, sessionId: thread.chatId, projectId: null });
    await assert.rejects(store.confirmCandidateDocument({ ...confirm, userId: 'colleague' }), /unavailable/);
    await assert.rejects(store.confirmCandidateDocument({ ...confirm, allowedConnectionIds: [] }), /accessible/);
    await assert.rejects(store.confirmCandidateDocument({ ...confirm, revision: 99 }), /changed/);
    await repo.updateKnowledgeSource({ ...ops, id: doc.id, contentText: 'Count shipped orders only', expectedRevision: 1 });
    await assert.rejects(store.confirmCandidateDocument(confirm), /changed/);
    assert.equal((await repo.candidates.get({ ...owner, id: candidate.id }))?.status, 'pending');
    const amended = { ...confirm, expectedRevision: 2, contentText: 'Count shipped orders only. Exclude test orders.' };
    const [saved, replay] = await Promise.all([store.confirmCandidateDocument(amended), store.confirmCandidateDocument(amended)]);
    assert.deepEqual(saved, replay);
    assert.equal(saved.revision, 3);
    await assert.rejects(store.confirmCandidateDocument({ ...amended, contentText: 'changed' }), /changed/);
    assert.equal((await repo.getKnowledgeSource({ ...ops, id: doc.id })).contentText, amended.contentText);
    assert.equal((await repo.getKnowledgeSource({ ...scope, id: 'doc' })).contentText, 'Count orders');
    assert.equal((await repo.candidates.get({ ...owner, id: candidate.id }))?.status, 'documented');
    assert.ok((await repo.searchKnowledgeSources({ ...ops, connectionId: 'conn', query: 'Exclude' })).some(h => h.id === saved.sourceId));
});

test('object publication requires an exact active binding and explicit sharing, then stays out of ordinary search', async t => {
    const { db, repo, store } = await fixture(t);
    const target = { connectionId: 'conn', database: 'main', schema: 'public', table: 'orders' };
    await db.insert(chatMessages).values({ organizationId: owner.organizationId, sessionId: thread.chatId, id: 'answer', role: 'assistant', parts: [] });
    const candidate = await repo.candidates.capture({
        ...scope,
        sourceKey: 'handoff:answer',
        origin: 'sql',
        connectionId: 'conn',
        target,
        text: 'Partition by day',
        kind: 'object',
        impact: 'risk',
    });
    const other = await repo.createModel({ ...owner, name: 'Operations', connectionIds: ['conn'] });
    const models = [{ id: 'kb', name: 'Finance' }, other];
    const selected = await store.candidateTargets(owner, candidate, models);
    assert.deepEqual(selected, [{ ...models[0], sharedEntry: true, documents: [] }]);
    const confirm = {
        ...scope,
        id: candidate.id,
        revision: candidate.revision,
        requestId: 'send',
        expectedRevision: null,
        sourceId: null,
        fileName: '',
        contentText: 'Partition by day',
        sharedEntry: true,
        allowedConnectionIds: null,
    };
    await assert.rejects(store.confirmCandidateDocument({ ...confirm, knowledgeModelId: other.id }), /changed/);
    await assert.rejects(store.confirmCandidateDocument({ ...confirm, sharedEntry: false }), /changed/);
    assert.equal((await repo.objects.read({ ...scope, target, includeTeam: true })).document, null);
    const saved = await store.confirmCandidateDocument(confirm);
    assert.deepEqual(await store.confirmCandidateDocument(confirm), saved);
    assert.equal(saved.revision, 1);
    assert.equal((await store.candidateTargets(owner, candidate, models))[0].sharedEntry, false);
    assert.equal(
        (await repo.objects.readContext({ ...owner, userId: 'colleague', targets: [target], knowledgeModelIds: ['kb'], includePersonal: false, includeTeam: true })).documents[0]
            ?.contentText,
        confirm.contentText,
    );
    assert.ok(!(await repo.searchKnowledgeSources({ ...scope, connectionId: 'conn', query: 'Partition' })).some(h => h.id === saved.sourceId));
    await db.insert(chatMessages).values({ organizationId: owner.organizationId, sessionId: thread.chatId, id: 'revision', role: 'assistant', parts: [] });
    const next = await repo.candidates.capture({
        ...scope,
        sourceKey: 'work:revision',
        origin: 'chat',
        connectionId: 'conn',
        target,
        text: 'Use UTC timestamps',
        kind: 'object',
        impact: 'result',
    });
    await repo.objects.removeObject({ ...scope, target });
    await assert.rejects(
        store.confirmCandidateDocument({
            ...confirm,
            id: next.id,
            sourceId: saved.sourceId,
            expectedRevision: saved.revision,
            sharedEntry: false,
            requestId: 'stale',
            contentText: next.text,
        }),
        /changed/,
    );
    assert.equal((await repo.candidates.get({ ...owner, id: next.id }))?.status, 'pending');
});

test('a standalone SQL suggestion only publishes from its owner’s successful audit entry', async t => {
    const { db, repo, store } = await fixture(t);
    const target = { connectionId: 'conn', database: 'main', schema: null, table: 'orders' };
    const candidate = await repo.candidates.capture({
        ...owner,
        knowledgeModelId: null,
        sourceKey: 'sql:verified',
        origin: 'sql',
        connectionId: 'conn',
        target,
        text: 'Count each order once.',
        kind: 'business',
        impact: 'result',
    });
    const publication = {
        ...scope,
        id: candidate.id,
        revision: candidate.revision,
        sourceId: null,
        expectedRevision: null,
        sharedEntry: false,
        fileName: 'Unique.md',
        requestId: 'publish',
        contentText: candidate.text,
        allowedConnectionIds: null,
    };
    await db.insert(queryAudit).values({
        ...owner,
        id: 'verified',
        source: 'console',
        userId: 'other-user',
        connectionId: 'conn',
        status: 'success',
        sqlText: 'SELECT COUNT(DISTINCT id) FROM orders',
    });
    await assert.rejects(store.confirmCandidateDocument(publication), /accessible/);
    await db.update(queryAudit).set({ userId: owner.userId, status: 'error' }).where(eq(queryAudit.id, 'verified'));
    await assert.rejects(store.confirmCandidateDocument(publication), /accessible/);
    await db.update(queryAudit).set({ status: 'success' }).where(eq(queryAudit.id, 'verified'));
    const saved = await store.confirmCandidateDocument(publication);
    assert.equal(saved.revision, 1);
    const version = await store.getVersion({ ...scope, sourceId: saved.sourceId, revision: 1 });
    assert.equal(version.connectionId, 'conn');
    assert.equal(version.contentText, candidate.text);
    assert.equal(version.sqlExample, null);
    assert.equal(version.proposalId, null);
});

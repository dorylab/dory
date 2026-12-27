import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PostgresDBClient } from '@dory/shared';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { drizzle as pglite } from 'drizzle-orm/pglite';
import { Pool } from 'pg';

import { PostgresChatRepository } from '../../src/postgres/impl/chat';
import { chatAnonymousOwnershipMigration } from '../../src/postgres/impl/organization/anonymous-migrations/chat';
import { PostgresWorkProjectsRepository } from '../../src/postgres/impl/work-projects';
import { chatSessions, workDocuments, workProjectConnections, workProjectKnowledgeModels, works } from '../../src/postgres/schemas';

async function fixture() {
    const url = process.env.DORY_GENERATION_TEST_POSTGRES_URL;
    if (!url) {
        const client = new PGlite();
        return { provider: 'pglite', db: pglite(client) as unknown as PostgresDBClient, exec: (sql: string) => client.exec(sql), close: () => client.close() };
    }
    const name = 'work_projects_' + randomUUID().replaceAll('-', '');
    const admin = new Pool({ connectionString: url });
    await admin.query('CREATE DATABASE ' + name);
    const target = new URL(url);
    target.pathname = '/' + name;
    const pool = new Pool({ connectionString: target.href });
    return {
        provider: 'postgres',
        db: postgres(pool),
        exec: (sql: string) => pool.query(sql),
        close: async () => {
            await pool.end();
            await admin.query('DROP DATABASE ' + name);
            await admin.end();
        },
    };
}

const owner = { organizationId: 'org', userId: 'owner' };
const member = { ...owner, userId: 'member' };
const draft = {
    name: 'Sales',
    instructions: 'Report in USD.',
    connectionIds: ['beta', 'alpha'],
    databasesByConnection: { alpha: ['one', 'db,2'] },
    knowledgeModelIds: ['metrics', 'glossary'],
};
const metadata = {
    workTitleSource: 'agent',
    projectSelection: { connectionIds: ['alpha'] },
    projectRevision: 1,
    analysisScope: { connectionIds: ['alpha'], knowledgeSourceIds: ['beta'] },
};

test('personal Work projects', async t => {
    const { db, provider, exec, close } = await fixture();
    t.after(close);
    const migrations = readMigrationFiles({ migrationsFolder: new URL('../../src/' + provider + '/migrations', import.meta.url).pathname });
    const index = migrations.findIndex(m => m.sql.some(s => s.includes('CREATE TABLE work_projects')));
    assert.ok(index > 0);
    for (const migration of migrations.slice(0, index)) await exec(migration.sql.join('\n'));
    await exec(`
        INSERT INTO "user" (id, name, email, email_verified) VALUES ('owner','A','a@example.test',true), ('member','B','b@example.test',true);
        INSERT INTO organizations (id,name,owner_user_id) VALUES ('org','Team','owner');
        INSERT INTO members (id,organization_id,user_id,role) VALUES ('a','org','owner','owner'), ('b','org','member','member');
        INSERT INTO connections (id,organization_id,name,type,engine,updated_at) VALUES ('alpha','org','test','sqlite','sqlite',now());
        INSERT INTO role_source_policies (organization_id,role,policy)
            VALUES ('org','member','{"mode":"rules","rules":[{"connectionIds":["alpha"],"environments":[],"tagIds":[]}]}');
        INSERT INTO chat_sessions (id,organization_id,user_id,type,updated_at,metadata)
            VALUES ('legacy','org','owner','global',now(),'{"analysisScope":{"knowledgeModelId":"legacy"}}');
    `);
    for (const migration of migrations.slice(index)) await exec(migration.sql.join('\n'));
    const projects = new PostgresWorkProjectsRepository(db);
    const chat = new PostgresChatRepository();
    await chat.init(db);

    await t.test('existing sessions remain ungrouped and readable', async () => {
        const legacy = await chat.readSession({ ...owner, sessionId: 'legacy' });
        assert.equal(legacy?.projectId, null);
        assert.equal(legacy?.pinnedAt, null);
        assert.deepEqual(legacy?.metadata, { analysisScope: { knowledgeModelId: 'legacy' } });
    });

    await t.test('ordered resources survive unavailable sources, revisions protect edits, owners stay isolated', async () => {
        const created = await projects.create({ ...owner, ...draft });
        const target = { ...owner, projectId: created.id };
        assert.deepEqual(created, { ...draft, id: created.id, createdAt: created.createdAt, updatedAt: created.updatedAt, revision: 1, pinnedAt: null });
        assert.deepEqual(await projects.list(owner), [created]);
        assert.deepEqual(await projects.list(member), []);
        for (const foreign of [member, { ...owner, organizationId: 'elsewhere' }]) {
            const other = { ...foreign, projectId: created.id };
            await assert.rejects(projects.get(other), { code: 404 });
            await assert.rejects(projects.update({ ...other, ...draft, revision: 1 }), { code: 404 });
            await assert.rejects(projects.delete(other), { code: 404 });
            await assert.rejects(chat.createGlobalSession(other), { code: 404 });
        }
        const edited = await projects.update({ ...target, ...draft, name: 'Revised', revision: 1, connectionIds: [], databasesByConnection: {} });
        assert.equal(edited.revision, 2);
        assert.deepEqual(edited.connectionIds, []);
        assert.deepEqual(edited.databasesByConnection, {});
        await assert.rejects(projects.update({ ...target, ...draft, revision: 1 }), { code: 409 });
        assert.deepEqual(await projects.get(target), edited);
        await assert.rejects(chat.createGlobalSession({ ...target, metadata }), { code: 409 });
        await projects.delete(target);
    });

    await t.test('move and delete reject running Work, preserve history and detach archived chats', async () => {
        const first = await projects.create({ ...owner, ...draft });
        const next = await projects.create({ ...owner, ...draft, name: 'New' });
        const a = { ...owner, projectId: first.id };
        const b = { ...owner, projectId: next.id };
        const session = await chat.createGlobalSession({ ...a, metadata, title: 'Revenue' });
        assert.equal(session.projectId, first.id);
        assert.deepEqual(
            (await chat.listSessions(a)).map(item => item.id),
            [session.id],
        );
        assert.deepEqual(
            (await chat.listSessions({ ...owner, projectId: null })).map(item => item.id),
            ['legacy'],
        );
        await assert.rejects(projects.move({ ...member, sessionId: session.id, projectId: null }), { code: 404 });
        await assert.rejects(projects.move({ ...owner, sessionId: session.id, projectId: 'absent' }), { code: 404 });
        await db.insert(works).values({ ...owner, workId: 'run', externalSessionId: 'chat:' + session.id, status: 'active' });
        await assert.rejects(projects.move({ ...b, sessionId: session.id }), { code: 409 });
        await assert.rejects(projects.delete(a), { code: 409 });
        assert.deepEqual((await chat.readSession({ ...owner, sessionId: session.id }))?.metadata, metadata);
        await db.update(works).set({ status: 'completed' }).where(eq(works.workId, 'run'));
        await projects.move({ ...b, sessionId: session.id });
        const moved = await chat.readSession({ ...owner, sessionId: session.id });
        assert.equal(moved?.projectId, next.id);
        assert.deepEqual(moved?.metadata, { workTitleSource: 'agent' });
        const archived = await chat.createGlobalSession({ ...b, metadata });
        await chat.archiveSession({ ...owner, sessionId: archived.id });
        await assert.rejects(projects.move({ ...a, sessionId: archived.id }), { code: 404 });
        await projects.delete(b);
        await projects.delete(a);
        for (const id of [session.id, archived.id]) {
            const [row] = await db.select().from(chatSessions).where(eq(chatSessions.id, id));
            assert.equal(row.projectId, null);
            assert.deepEqual(row.metadata, { workTitleSource: 'agent' });
            assert.deepEqual(row.sourceHistory, ['alpha', 'beta']);
        }
        assert.equal((await db.select().from(works)).length, 1);
        assert.deepEqual(await db.select().from(workProjectConnections), []);
        assert.deepEqual(await db.select().from(workProjectKnowledgeModels), []);
    });

    await t.test('a pending turn cannot restore a previous project selection after an edit or move', async () => {
        const project = await projects.create({ ...owner, ...draft });
        const target = { ...owner, projectId: project.id };
        const session = await chat.createGlobalSession({ ...target, metadata });
        const turn = { ...owner, sessionId: session.id, patch: { metadata }, expectedProjectId: project.id, expectedProjectRevision: 1 };
        await chat.updateSession(turn);
        await projects.update({ ...target, ...draft, revision: 1, name: 'Revised' });
        await assert.rejects(chat.updateSession(turn), { code: 409 });
        await assert.rejects(chat.updateSession({ ...turn, expectedProjectId: null, expectedProjectRevision: undefined }), { code: 409 });
        await projects.move({ ...owner, sessionId: session.id, projectId: null });
        await assert.rejects(chat.updateSession({ ...turn, expectedProjectRevision: 2 }), { code: 409 });
        assert.deepEqual((await chat.readSession({ ...owner, sessionId: session.id }))?.metadata, { workTitleSource: 'agent' });
        await projects.delete(target);
        await assert.rejects(chat.createGlobalSession(target), { code: 404 });
    });

    await t.test('pins persist independently without changing project revisions, conversation state or activity dates', async () => {
        const project = await projects.create({ ...owner, ...draft });
        const target = { ...owner, projectId: project.id };
        const session = await chat.createGlobalSession({ ...target, metadata, settings: { workModelId: 'saved' } });
        const work = { ...owner, sessionId: session.id };
        for (const foreign of [member, { ...owner, organizationId: 'elsewhere' }]) {
            await assert.rejects(projects.setPinned({ ...foreign, projectId: project.id, pinned: true }), { code: 404 });
            await assert.rejects(chat.setWorkPinned({ ...foreign, sessionId: session.id, pinned: true }), { code: 404 });
        }
        await projects.setPinned({ ...target, pinned: true });
        const [pinnedProject] = await projects.list(owner);
        assert.ok(pinnedProject.pinnedAt);
        assert.deepEqual(pinnedProject, { ...project, pinnedAt: pinnedProject.pinnedAt });
        assert.deepEqual(await chat.readSession(work), session);
        await chat.setWorkPinned({ ...work, pinned: true });
        const [pinnedWork] = await chat.listSessions(target);
        assert.ok(pinnedWork.pinnedAt instanceof Date);
        assert.deepEqual(pinnedWork, { ...session, pinnedAt: pinnedWork.pinnedAt });

        await projects.setPinned({ ...target, pinned: true });
        await chat.setWorkPinned({ ...work, pinned: true });
        assert.deepEqual(await projects.get(target), pinnedProject);
        assert.deepEqual(await chat.readSession(work), pinnedWork);
        await projects.setPinned({ ...target, pinned: false });
        assert.deepEqual(await projects.get(target), project);
        assert.deepEqual(await chat.readSession(work), pinnedWork);
        await chat.setWorkPinned({ ...work, pinned: false });
        assert.deepEqual(await chat.readSession(work), session);

        await projects.delete(target);
        await chat.setWorkPinned({ ...work, pinned: true });
        assert.ok((await chat.readSession(work))?.pinnedAt);
        await chat.archiveSession(work);
        await assert.rejects(chat.setWorkPinned({ ...work, pinned: false }), { code: 404 });
        const copilot = await chat.createOrGetCopilotSession({ ...owner, tabId: 'sql-tab' });
        await assert.rejects(chat.setWorkPinned({ ...owner, sessionId: copilot.id, pinned: true }), { code: 404 });
    });

    await t.test('knowledge-only history follows source grants without adding query connections', async () => {
        const project = await projects.create({ ...member, ...draft, connectionIds: [], databasesByConnection: {} });
        const selection = { connectionIds: [], knowledgeSourceIds: ['alpha'] };
        const { id } = await chat.createGlobalSession({ ...member, projectId: project.id, metadata: { analysisScope: selection } });
        const [run] = await db
            .insert(works)
            .values({ ...member, status: 'completed', metadata: { chatId: id, analysisScope: selection } })
            .returning();
        await exec(`INSERT INTO work_documents (id,organization_id,user_id,creation_key,title,scope,content)
            VALUES ('report','org','member','k','title','{"connectionIds":[],"knowledgeSourceIds":["alpha"]}','{}')`);
        const [report] = await db.select().from(workDocuments).where(eq(workDocuments.id, 'report'));
        assert.deepEqual(run.sourceHistory, ['alpha']);
        assert.deepEqual(report.sourceHistory, ['alpha']);
        assert.deepEqual(report.scope.connectionIds, []);
        assert.ok(await chat.readSession({ ...member, sessionId: id }));
        await db.execute(sql`DELETE FROM role_source_policies WHERE organization_id = 'org' AND role = 'member'`);
        if (!isDesktopRuntime()) {
            assert.equal(await chat.readSession({ ...member, sessionId: id }), null);
            assert.deepEqual((await chat.listRecentWorkSessions(member, 10)).sessions, []);
            await assert.rejects(chat.setWorkPinned({ ...member, sessionId: id, pinned: true }), { code: 404 });
        }
        await projects.delete({ ...member, projectId: project.id });
        const [row] = await db.select().from(chatSessions).where(eq(chatSessions.id, id));
        assert.deepEqual(row.sourceHistory, ['alpha']);
        assert.equal(row.projectId, null);
    });

    await t.test('anonymous account migration detaches projects and retains the original history', async () => {
        const anonymous = { userId: 'anonymous', organizationId: 'anonymous-org' };
        const project = await projects.create({ ...anonymous, ...draft });
        const session = await chat.createGlobalSession({ ...anonymous, projectId: project.id, metadata });
        await chatAnonymousOwnershipMigration.migrate(db, {
            anonymousUserId: anonymous.userId,
            sourceOrganizationId: anonymous.organizationId,
            targetOrganizationId: owner.organizationId,
            newUserId: owner.userId,
        });
        const [row] = await db.select().from(chatSessions).where(eq(chatSessions.id, session.id));
        assert.equal(row.projectId, null);
        assert.equal(row.organizationId, owner.organizationId);
        assert.equal(row.userId, owner.userId);
        assert.deepEqual(row.metadata, { workTitleSource: 'agent' });
        assert.deepEqual(row.sourceHistory, ['alpha', 'beta']);
        assert.deepEqual(await projects.list(owner), []);
    });

    await t.test('Recents pages all visible chats by activity, breaking millisecond ties by id independently of projects and pins', async () => {
        const reader = { ...owner, organizationId: 'recent' };
        await exec(`
            INSERT INTO organizations (id,name,owner_user_id) VALUES ('recent','Recents','owner');
            INSERT INTO members (id,organization_id,user_id,role) VALUES ('recent-owner','recent','owner','owner');
            INSERT INTO work_projects (id,organization_id,user_id,name) VALUES ('folder','recent','owner','Folder');
            INSERT INTO chat_sessions (id,organization_id,user_id,type,created_at,updated_at,project_id,pinned_at)
                SELECT id,'recent','owner','global','2024-01-01','2024-01-01',
                    CASE WHEN id='c' THEN 'folder' END, CASE WHEN id='a' THEN now() END
                FROM unnest(ARRAY['a','b','c','d','e']) AS id;
            UPDATE chat_sessions SET last_message_at='2024-01-02' WHERE id='a';
            INSERT INTO chat_sessions (id,organization_id,user_id,type,updated_at,archived_at) VALUES
                ('archived','recent','owner','global',now(),now()), ('task','recent','owner','task',now(),null), ('foreign','recent','member','global',now(),null);
            INSERT INTO works (work_id,organization_id,user_id,updated_at,external_session_id,metadata) VALUES
                ('rb','recent','owner','2024-01-03',null,null), ('rc','recent','owner','2024-01-01','chat:c',null),
                ('rd','recent','owner','2024-01-01',null,'{"chatId":"d"}'), ('foreign-run','recent','member',now(),'chat:a',null);
            INSERT INTO chat_messages (id,organization_id,session_id,role,parts,metadata) VALUES ('mb','recent','b','assistant','[]','{"agentRunId":"rb"}');
            INSERT INTO work_documents (id,organization_id,user_id,chat_id,creation_key,title,scope,content,updated_at)
                VALUES ('doc','recent','owner','e','doc','Title','{}','{}','2024-01-05');
            INSERT INTO result_sets (id,organization_id,source_type,kind,status,artifact_ref_json,created_by_actor_type)
                VALUES ('success','recent','query','rows','success','{}','user'), ('error','recent','query','rows','error','{}','user');
            INSERT INTO artifacts (id,organization_id,type,title,resource_id,created_by_actor_type,work_id,agent_run_id,source_result_set_id,updated_at) VALUES
                ('chart','recent','chart','Chart','chart','user',null,'rd',null,'2024-01-04T00:00:00.123100Z'),
                ('result','recent','result_set','Result','success','user','rc',null,'success','2024-01-04T00:00:00.123900Z'),
                ('failed','recent','result_set','Failed','error','user','rb',null,'error',now());
        `);
        const sidebar = await chat.listSessions({ ...reader, type: 'global', sidebarOnly: true });
        assert.deepEqual(sidebar.map(row => row.id).sort(), ['a', 'c']);
        const first = await chat.listRecentWorkSessions(reader, 2);
        assert.deepEqual(
            first.sessions.map(row => row.id),
            ['e', 'd'],
        );
        assert.deepEqual(first.nextCursor, { updatedAt: '2024-01-04T00:00:00.123Z', id: 'd' });
        assert.ok(first.nextCursor);
        const second = await chat.listRecentWorkSessions(reader, 2, first.nextCursor);
        assert.deepEqual(
            second.sessions.map(row => row.id),
            ['c', 'b'],
        );
        assert.ok(second.nextCursor);
        const last = await chat.listRecentWorkSessions(reader, 2, second.nextCursor);
        assert.deepEqual(
            last.sessions.map(row => row.id),
            ['a'],
        );
        assert.equal(last.nextCursor, null);
    });
});

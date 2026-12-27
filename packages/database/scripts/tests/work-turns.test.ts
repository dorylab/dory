import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PostgresDBClient } from '@dory/shared';
import { PGlite } from '@electric-sql/pglite';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { drizzle as pglite } from 'drizzle-orm/pglite';
import { Pool } from 'pg';

import { PostgresChatRepository } from '../../src/postgres/impl/chat';
import { PostgresWorkDocumentsRepository } from '../../src/postgres/impl/work-documents';
import { actionAudit } from '../../src/postgres/schemas/audit';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';

async function fixture() {
    const url = process.env.DORY_GENERATION_TEST_POSTGRES_URL;
    if (!url) {
        const client = new PGlite();
        return { provider: 'pglite', db: pglite(client) as unknown as PostgresDBClient, exec: (sql: string) => client.exec(sql), close: () => client.close() };
    }
    const name = 'work_turns_' + randomUUID().replaceAll('-', '');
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
test('Work turns serialize submissions and protect steering, approval and recovery', async t => {
    const { db, provider, exec, close } = await fixture();
    t.after(close);
    for (const migration of readMigrationFiles({ migrationsFolder: new URL('../../src/' + provider + '/migrations', import.meta.url).pathname }))
        await exec(migration.sql.join('\n'));
    await exec(`
        INSERT INTO "user" (id, name, email, email_verified) VALUES ('owner','A','a@example.test',true), ('member','B','b@example.test',true);
        INSERT INTO organizations (id,name,owner_user_id) VALUES ('org','Team','owner');
        INSERT INTO members (id,organization_id,user_id,role) VALUES ('a','org','owner','owner'), ('b','org','member','member');
    `);
    const chat = new PostgresChatRepository();
    await chat.init(db);
    const o = { ...owner, sessionId: 'orders' };
    await chat.createGlobalSession({ ...owner, id: o.sessionId });
    const first = { ...o, requestId: 'r1', messageId: 'u1' };
    const results = await Promise.allSettled([chat.turns.begin(first), chat.turns.begin({ ...first, requestId: 'duplicate' })]);
    if (results.every(r => r.status === 'rejected')) throw results[0].reason;
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const requestId = (await chat.turns.state(o))!.requestId;
    const running = { ...o, requestId };
    await assert.rejects(chat.turns.begin({ ...o, requestId: 'r2', messageId: 'u2' }), /BUSY/);
    await assert.rejects(chat.turns.begin({ ...member, sessionId: o.sessionId, requestId: 'bad', messageId: 'bad' }), { code: 404 });
    assert.equal(await chat.turns.state({ ...member, sessionId: o.sessionId }), null);
    const steer = { ...running, id: 'steer', text: 'Only Hangzhou' };
    const draft = { id: steer.id, text: steer.text };
    assert.deepEqual(await chat.turns.queue(o), { revision: 0, drafts: [] });
    await assert.rejects(chat.turns.queue({ ...o, userId: member.userId }), { code: 404 });
    await assert.rejects(chat.turns.saveQueue({ ...o, organizationId: 'other' }, { revision: 0, drafts: [draft] }), { code: 404 });
    const queued = await chat.turns.saveQueue(o, { revision: 0, drafts: [draft] });
    assert.deepEqual(await chat.turns.queue(o), queued);
    await assert.rejects(chat.turns.saveQueue(o, { revision: 0, drafts: [] }), /QUEUE_CHANGED/);
    await assert.rejects(chat.turns.requestSteer(steer), /CHANGED/);
    await chat.turns.heartbeat(running, true);
    await chat.turns.requestSteer(steer);
    await assert.rejects(chat.turns.saveQueue(o, { revision: queued.revision, drafts: [] }), /QUEUE_STEERING/);
    await chat.turns.requestSteer({ ...steer, text: null });
    assert.equal(await chat.turns.consumeSteer(running), null);
    await chat.turns.requestSteer(steer);
    assert.deepEqual(await chat.turns.consumeSteer(running), { id: 'steer', text: 'Only Hangzhou' });
    assert.equal(await chat.turns.consumeSteer(running), null);
    await chat.turns.finish({ ...running, responseId: 'a1', status: 'completed' });
    await assert.rejects(chat.turns.begin({ ...o, messageId: 'steer', requestId: 'r3' }), /DUPLICATE/);
    await assert.rejects(chat.turns.begin({ ...first, requestId: 'later' }), /DUPLICATE/);
    assert.equal((await chat.turns.state({ ...o, messageId: 'u1' }))?.responseId, 'a1');
    const after = await chat.turns.queue(o);
    assert.deepEqual(after.drafts, []);
    const restored = await chat.turns.saveQueue(o, { revision: after.revision, drafts: [draft, { id: 'u1', text: 'Already sent' }, { id: 'u2', text: 'Follow up' }] });
    assert.deepEqual(restored.drafts, [{ id: 'u2', text: 'Follow up' }]);
    await assert.rejects(chat.turns.begin({ ...o, requestId: 'r2', messageId: 'u2', queued: true, queuedText: 'Stale question' }), /QUEUE_CHANGED/);
    const next = await chat.turns.begin({ ...o, requestId: 'r2', messageId: 'u2', queued: true, queuedText: 'Follow up' });
    assert.deepEqual((await chat.turns.queue(o)).drafts, []);
    assert.equal(next.ordinal, 2);
    await exec("UPDATE work_turns SET updated_at = now() - interval '5 minutes' WHERE request_id='r2'");
    assert.equal((await chat.turns.state(o))?.status, 'unknown');
    await assert.rejects(chat.turns.begin({ ...o, requestId: 'r3', messageId: 'u3' }), /BUSY/);
    await chat.turns.acknowledge({ ...o, requestId: 'r2' });
    const third = await chat.turns.begin({ ...o, requestId: 'r3', messageId: 'u3' });
    assert.equal(third.ordinal, 3);
    await chat.turns.finish({ ...o, requestId: 'r3', status: 'clarification' });
    assert.equal((await chat.turns.state(o))?.status, 'clarification');

    await exec(`
        INSERT INTO connections (id,organization_id,name,type,engine,updated_at) VALUES ('alpha','org','Coffee warehouse','sqlite','sqlite',now());
        INSERT INTO chat_messages (id,organization_id,session_id,user_id,role,parts) VALUES
            ('query-answer','org','orders','owner','user','[{"type":"text","text":"Find the Hangzhou orders"},{"type":"reasoning","text":"hidden detail"}]');
        INSERT INTO works (work_id,organization_id,user_id,external_session_id,source_history) VALUES ('run','org','owner','chat:orders',ARRAY['alpha']);
        INSERT INTO work_query_sessions (work_id,session_id,user_id,tab_id,connection_id,database,sql_text)
            VALUES('run','statement','owner','tab','alpha','main','SELECT revenue FROM coffee');
        UPDATE chat_sessions SET source_history=ARRAY['alpha'] WHERE id='orders';
    `);
    const search = { ...owner, term: 'hangzhou', includeSql: true, allowedSources: null };
    assert.equal((await chat.searchHistory(search))[0]?.messageId, 'query-answer');
    assert.deepEqual(await chat.searchHistory({ ...search, term: 'hidden detail' }), []);
    assert.deepEqual(await chat.searchHistory({ ...search, ...member }), []);
    assert.equal((await chat.searchHistory({ ...search, term: 'revenue' }))[0]?.querySession, 'statement');
    assert.equal((await chat.searchHistory({ ...search, term: 'warehouse' }))[0]?.kind, 'source');
    assert.deepEqual(await chat.searchHistory({ ...search, includeSql: false, term: 'revenue' }), []);
    assert.deepEqual(await chat.searchHistory({ ...search, allowedSources: [], term: 'warehouse' }), []);
    assert.deepEqual(await chat.searchHistory({ ...search, allowedSources: [] }), []);
    assert.deepEqual(await chat.searchHistory({ ...search, allowedSources: ['other'] }), []);
    assert.equal((await chat.searchHistory({ ...search, allowedSources: ['alpha'] }))[0]?.messageId, 'query-answer');

    const fourth = { ...o, requestId: 'r4', messageId: 'u4' };
    await chat.turns.begin(fourth);
    await chat.turns.heartbeat(fourth, true);
    const queueBefore = await chat.turns.queue(o);
    const followUp = { id: 'u5', text: 'Follow up after approval' };
    await chat.turns.saveQueue(o, { revision: queueBefore.revision, drafts: [followUp] });
    await exec(`
        INSERT INTO work_action_approvals (id, session_id, organization_id, user_id, work_id, request_id, action_id, fingerprint, status)
            VALUES ('approval','orders','org','owner','run','r4','action','unique','pending');
    `);
    await assert.rejects(chat.turns.requestSteer({ ...fourth, ...followUp }), /APPROVAL/);
    assert.equal((await chat.turns.state(o))?.steerable, false);
    await chat.turns.finish({ ...fourth, status: 'partial' });
    const later = { ...o, requestId: 'r5', messageId: followUp.id, queued: true, queuedText: followUp.text };
    for (const status of ['pending', 'running', 'unknown']) {
        await exec(`UPDATE work_action_approvals SET status='${status}' WHERE id='approval'`);
        assert.equal((await chat.turns.state(o))?.approval, true);
        assert.equal((await chat.turns.state(o))?.status, 'partial');
        await assert.rejects(chat.turns.begin(later), /APPROVAL/);
        await assert.rejects(chat.turns.begin({ ...later, queued: false, regenerate: true }), /APPROVAL/);
        assert.deepEqual((await chat.turns.queue(o)).drafts, [followUp]);
    }
    await exec("UPDATE work_action_approvals SET status='rejected' WHERE id='approval'");
    assert.equal((await chat.turns.state(o))?.approval, false);
    assert.equal((await chat.turns.begin(later)).ordinal, 5);
    await chat.turns.finish({ ...later, status: 'completed' });

    // Apply project scope before limiting messages and SQL to the latest 24 matches each.
    await exec("INSERT INTO work_projects (id,organization_id,user_id,name) VALUES ('billing','org','owner','Billing')");
    await chat.createGlobalSession({ ...owner, id: 'invoices', projectId: 'billing' });
    await exec(`
        INSERT INTO chat_messages (id,organization_id,session_id,user_id,role,parts,created_at)
            SELECT 'other-'||i,'org','orders','owner','user','[{"type":"text","text":"invoice"}]'::jsonb,now()
            FROM generate_series(1,24) i;
        INSERT INTO chat_messages (id,organization_id,session_id,user_id,role,parts,created_at)
            VALUES ('invoice-request','org','invoices','owner','user','[{"type":"text","text":"invoice"}]',now()-interval '1 day');
        INSERT INTO works (work_id,organization_id,user_id,external_session_id,source_history)
            VALUES ('billing-run','org','owner','chat:invoices',ARRAY['alpha']);
        INSERT INTO work_query_sessions (work_id,session_id,user_id,tab_id,connection_id,database,sql_text)
            SELECT 'run','other-'||i,'owner','tab','alpha','main','SELECT invoice FROM coffee' FROM generate_series(1,24) i;
        INSERT INTO work_query_sessions (work_id,session_id,user_id,tab_id,connection_id,database,sql_text,started_at)
            VALUES ('billing-run','invoice-query','owner','tab','alpha','main','SELECT invoice FROM coffee',now()-interval '1 day');
        UPDATE chat_sessions SET source_history=ARRAY['alpha'] WHERE id='invoices';
    `);
    const scoped = { ...search, term: 'invoice', projectId: 'billing' };
    assert.deepEqual(
        (await chat.searchHistory(scoped)).map(row => row.querySession ?? row.messageId),
        ['invoice-query', 'invoice-request'],
    );
    assert.deepEqual(await chat.searchHistory({ ...scoped, projectId: 'missing' }), []);
    assert.deepEqual(await chat.searchHistory({ ...scoped, ...member }), []);
    assert.deepEqual(
        (await chat.searchHistory({ ...scoped, includeSql: false })).map(row => row.kind),
        ['message'],
    );
    assert.deepEqual(
        (await chat.searchHistory({ ...scoped, term: 'warehouse' })).map(row => row.querySession),
        ['invoice-query'],
    );
    assert.deepEqual(await chat.searchHistory({ ...scoped, term: 'warehouse', allowedSources: [] }), []);
    await exec(
        `BEGIN; UPDATE members SET role='member' WHERE id='a'; UPDATE members SET role='owner' WHERE id='b'; UPDATE organizations SET owner_user_id='member' WHERE id='org'; COMMIT;`,
    );
    assert.deepEqual(await chat.searchHistory(search), []);
    assert.deepEqual(await chat.searchHistory({ ...search, term: 'revenue' }), []);
    assert.deepEqual(await chat.searchHistory(scoped), []);
    assert.equal(await chat.turns.state(o), null);
});

test('local report metrics aggregate only authorized records without recording content or raw target IDs', async t => {
    const { db, provider, exec, close } = await fixture();
    t.after(close);
    for (const migration of readMigrationFiles({ migrationsFolder: new URL('../../src/' + provider + '/migrations', import.meta.url).pathname }))
        await exec(migration.sql.join('\n'));
    await exec(`
        INSERT INTO "user" (id, name, email, email_verified) VALUES ('owner','A','a@example.test',true), ('member','B','b@example.test',true);
        INSERT INTO organizations (id,name,owner_user_id) VALUES ('org','Team','owner'), ('other','Other','owner');
        INSERT INTO members (id,organization_id,user_id,role) VALUES ('a','org','owner','owner'), ('b','org','member','member'), ('c','other','owner','owner');
        INSERT INTO connections (id,organization_id,name,type,engine,updated_at) VALUES ('private','org','Orders','sqlite','sqlite',now());
    `);
    const repo = new PostgresWorkDocumentsRepository();
    await repo.init(db);
    const metrics = repo.metrics;
    const summary = () => metrics.summary(owner, true, new Date(Date.now() + 2000));
    const initial = await summary();
    assert.deepEqual(initial.refresh, { runs: 0, meanSeconds: null, maxSeconds: null });
    const input = {
        ...owner,
        creationKey: 'private-key',
        title: 'confidential title',
        scope: { connectionIds: [] },
        content: { markdown: 'SELECT hidden', evidence: [], knowledge: [], visuals: [] },
    };
    const doc = await repo.create(input);
    await repo.create(input);
    await repo.create({ ...input, creationKey: 'second' });
    await repo.create({ ...input, creationKey: 'blank', content: { ...input.content, markdown: '' } });
    const target = { ...owner, documentId: doc.id };
    await metrics.record('opened', target);
    await metrics.record('opened', target);
    await metrics.record('filtered', target);
    await metrics.record('mismatch', target);
    await metrics.record('filterFailed', target);
    await metrics.observeSave(target, async () => input);
    await assert.rejects(
        metrics.observeSave(target, async () => {
            throw new DatabaseError('confidential conflict', 409);
        }),
        /confidential/,
    );
    await assert.rejects(
        metrics.observeSave(target, async () => {
            throw new Error('private-key');
        }),
        /private-key/,
    );
    await metrics.record('failed', { ...target, userId: 'member' });
    await metrics.record('failed', { ...target, organizationId: 'other' });
    const chat = new PostgresChatRepository();
    await chat.init(db);
    const sessionId = 'opaque-session-id';
    await chat.createGlobalSession({ ...owner, id: sessionId });
    await metrics.accepted({ ...owner, sessionId, messageId: 'private-message-id' });
    await metrics.accepted({ ...owner, sessionId, messageId: 'private-message-id' });
    await metrics.accepted({ ...owner, sessionId, messageId: 'other-message' });
    await exec(`
        INSERT INTO report_jobs (id, organization_id,user_id,document_id,name,plan,cadence,next_at,changed_by) VALUES
          ('refresh','org','owner','${doc.id}','confidential','{"kind":"refresh"}','{}',now(),'owner'),
          ('deliver','org','owner','${doc.id}','confidential','{"kind":"delivery"}','{}',now(),'owner');
        INSERT INTO report_job_runs (id,job_id,scheduled_at,started_at,finished_at,actor_id,changed_by,state) VALUES
          ('r1','refresh',now()-interval '30 seconds',now()-interval '25 seconds',now(),'owner','owner','accepted'),
          ('r2','refresh',now()-interval '60 seconds',now()-interval '50 seconds',now(),'owner','owner','accepted'),
          ('r3','refresh',now()-interval '31 days',now()-interval '31 days',now(),'owner','owner','accepted'),
          ('d1','deliver',now(),now(),now(),'owner','owner','accepted'),
          ('d2','deliver',now()-interval '1 second',now(),now(),'owner','owner','failed'),
          ('d3','deliver',now()-interval '2 seconds',now(),now(),'owner','owner','unknown'),
          ('d4','deliver',now()-interval '3 seconds',now(),now(),'owner','owner','skipped');
    `);
    const stats = await summary();
    assert.deepEqual(stats.reports, { created: 2, reopened: 1 });
    assert.deepEqual(stats.saves, { attempts: 3, failed: 1, conflicts: 1 });
    assert.deepEqual(stats.filters, { attempts: 3, failed: 1, mismatches: 1 });
    assert.deepEqual(stats.queue, { items: 2, repeated: 1 });
    assert.deepEqual(stats.refresh, { runs: 2, meanSeconds: 45, maxSeconds: 60 });
    assert.deepEqual(stats.delivery, { attempts: 3, failed: 1, unknown: 1 });
    assert.equal((await metrics.summary(owner, false)).queue, null);
    assert.equal((await metrics.summary(member, true)).saves.attempts, 0);
    assert.equal((await metrics.summary({ ...owner, organizationId: 'other' }, true)).saves.attempts, 0);
    const rows = await db.select().from(actionAudit);
    assert.equal(rows.filter(row => row.actionId === 'report.metric.opened').length, 1);
    const wire = JSON.stringify([stats, rows]);
    for (const text of [doc.id, sessionId, 'private-message-id', 'confidential', 'SELECT hidden', 'private-key']) assert.ok(!wire.includes(text));
    const expired = await metrics.summary(owner, true, new Date(Date.now() + 31 * 86_400_000));
    assert.deepEqual(expired, { ...initial, since: expired.since, until: expired.until });
    await exec(`
        UPDATE work_documents SET source_history=ARRAY['private'];
        UPDATE chat_sessions SET source_history=ARRAY['private'];
        BEGIN; UPDATE members SET role='member' WHERE id='a'; UPDATE members SET role='owner' WHERE id='b'; UPDATE organizations SET owner_user_id='member' WHERE id='org'; COMMIT;
    `);
    const revoked = await summary();
    assert.deepEqual(revoked, { ...initial, since: revoked.since, until: revoked.until });
    // A metrics outage must not undo a successful operation or replace a real failure.
    await exec('ALTER TABLE action_audit RENAME TO unavailable_in_test');
    assert.equal(await metrics.observeSave(target, async () => 'saved'), 'saved');
    await assert.rejects(
        metrics.observeSave(target, async () => {
            throw new Error('save failed');
        }),
        /save failed/,
    );
});

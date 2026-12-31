import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { migrate as migratePostgres } from 'drizzle-orm/node-postgres/migrator';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate as migrateLite } from 'drizzle-orm/pglite/migrator';
import { Pool } from 'pg';
import type { PostgresDBClient } from '@dory/shared';
import type { WorkWriteStep } from '@dory/shared/types/work-write';
import { migratePgliteDB } from '../../src/pglite/migrate-pglite';
import { getPgliteClient, resetPgliteClient } from '../../src/postgres/client/pglite';
import { organizationMembers, workWriteBatches } from '../../src/postgres/schemas';
import { WorkActionRepository } from '../../src/postgres/impl/chat/work-actions';
import { WorkWriteRepository } from '../../src/postgres/impl/chat/work-writes';

const owner = { userId: 'alice', organizationId: 'org', sessionId: 'chat' };
const revision = 'current';
const grant = { ...owner, revision, mode: 'full' as const, policyRevision: 'policy', targets: ['key'] };
const step = { kind: 'insert', table: 'main.notes', sql: 'INSERT INTO notes VALUES (?)', params: ['private'], paramLabels: ['note'] };
const batch = (id: string, requestId: string, steps: WorkWriteStep[] = [step]) => ({
    id,
    requestId,
    revision,
    sessionId: owner.sessionId,
    workId: 'work',
    messageId: id,
    target: 'key',
    connectionId: 'sqlite',
    connection: 'SQLite',
    database: 'main',
    status: 'pending' as const,
    steps,
});
const action = (id: string, requestId: string) => ({
    ...owner,
    id,
    requestId,
    workId: 'work',
    fingerprint: id,
    actionId: 'connection.createLocalSample',
    encryptedInput: 'fixture-ciphertext',
    status: 'pending' as const,
});

async function seedLegacy(db: PostgresDBClient) {
    await db.execute(sql`INSERT INTO "user" (id,name,email,email_verified) VALUES ('alice','Alice','alice@example.test',true)`);
    await db.execute(sql`INSERT INTO organizations (id,name,owner_user_id) VALUES ('org','Fixture','alice')`);
    await db.insert(organizationMembers).values({ organizationId: 'org', userId: 'alice', role: 'owner', status: 'active' });
    await db.execute(
        sql`INSERT INTO chat_sessions (id,organization_id,user_id,type,updated_at) VALUES ('chat','org','alice','global',now()), ('other','org','alice','global',now())`,
    );
    await db.execute(sql`INSERT INTO works (work_id,organization_id,user_id,status,metadata)
        VALUES ('work','org','alice','completed','{"source":"internal_chat","chatId":"chat","chatTurn":{"requestId":"review"}}')`);
    await db.execute(sql`INSERT INTO work_write_sessions(session_id,organization_id,user_id,mode,revision,policy_revision,targets,request_id)
        VALUES ('chat','org','alice','full','current','policy','["key"]','legacy')`);
    await db.execute(sql`INSERT INTO work_write_batches(id,session_id,request_id,message_id,work_id,revision,target,connection_id,connection,database_name,steps,status)
        VALUES ('old','chat','legacy','old','work','current','key','sqlite','SQLite','main','[]','rejected')`);
    await db.execute(sql`INSERT INTO work_action_approvals(id,session_id,organization_id,user_id,work_id,request_id,action_id,fingerprint,encrypted_input,status)
        VALUES ('legacy','chat','org','alice','work','legacy','execute','hash','fixture-ciphertext','pending')`);
}

async function exercise(db: PostgresDBClient) {
    const writes = new WorkWriteRepository(db);
    const actions = new WorkActionRepository(db);
    const old = await writes.session(owner);
    assert.equal(old.mode, 'full');
    assert.equal(old.approvalOnlyRequestId, null);
    assert.equal((await writes.list(owner, revision))[0].rejectedSummary, null);
    const legacy = await db.execute(sql`SELECT approval_only,encrypted_input,status FROM work_action_approvals WHERE id='legacy'`);
    assert.deepEqual(legacy.rows, [{ approval_only: false, encrypted_input: 'fixture-ciphertext', status: 'pending' }]);

    const requestId = 'review';
    await assert.rejects(writes.save({ ...grant, requestId, approvalOnlyRequestId: 'different' }, revision), /Invalid approval/);
    await writes.save({ ...grant, requestId, approvalOnlyRequestId: requestId }, revision);
    await writes.save(grant, revision);
    assert.equal((await writes.session(owner)).approvalOnlyRequestId, requestId);
    await writes.save({ ...grant, requestId }, revision);
    assert.equal((await writes.session(owner)).approvalOnlyRequestId, requestId);
    const proposal = batch('reject', requestId, [
        { ...step, check: { sql: 'verify', params: ['private'], expected: 'private' } },
        { ...step, kind: 'plugin', table: 'main.orders', pluginMethod: 'update' },
    ]);
    assert.equal((await writes.propose(proposal)).approvalOnly, true);
    assert.equal(await writes.claim(owner, proposal.id, revision, true, true), undefined);
    assert.equal(await writes.claim({ ...owner, userId: 'outsider' }, proposal.id, revision, true), undefined);
    const denied = await writes.claim(owner, proposal.id, revision, false);
    const summary = [
        { kind: 'insert', table: 'main.notes' },
        { kind: 'update', table: 'main.orders' },
    ];
    assert.deepEqual(denied.steps, []);
    assert.deepEqual(denied.rejectedSummary, summary);
    assert.doesNotMatch(JSON.stringify(denied), /private|INSERT INTO|verify|paramLabels|pluginMethod/);
    assert.equal(await writes.claim(owner, proposal.id, revision, true), undefined);
    assert.deepEqual((await new WorkWriteRepository(db).list(owner, revision)).find(row => row.id === proposal.id)?.rejectedSummary, summary);

    await assert.rejects(actions.propose({ ...action('bypass', requestId), status: 'running' }, revision), /Manual approval/);
    await assert.rejects(actions.propose(action('wrong', requestId), 'wrong-revision'), /Inactive/);
    await actions.propose(action('manual', requestId), revision);
    const manual = (await actions.list(owner)).find(value => value.id === 'manual');
    assert.equal(manual?.status, 'pending');
    assert.equal(manual?.approvalOnly, true);
    const claimed = await Promise.all([actions.claim(owner, 'manual', true), actions.claim(owner, 'manual', true)]);
    assert.equal(claimed.filter(Boolean).length, 1);
    await actions.settle(owner, 'manual', 'success');

    await writes.propose(batch('once', requestId));
    const results = await Promise.all([writes.claim(owner, 'once', revision, true), writes.claim(owner, 'once', revision, true)]);
    assert.equal(results.filter(Boolean).length, 1);
    await writes.progress('once', [{ ...step, status: 'success', affected: 1 }], 'success');
    await writes.propose({ ...batch('timeout', requestId), updatedAt: new Date(0) });
    assert.equal(await writes.claim(owner, 'timeout', revision, true), undefined);
    await writes.propose(batch('stale', requestId));
    await actions.propose(action('stale-action', requestId));
    await writes.save({ ...grant, requestId: 'normal' }, revision);
    assert.equal((await writes.session(owner)).mode, 'full');
    assert.equal((await writes.session(owner)).approvalOnlyRequestId, null);
    assert.equal(await writes.claim(owner, 'stale', revision, true), undefined);
    assert.equal(await writes.claim(owner, 'stale', revision, true, true), undefined);
    assert.equal(await actions.claim(owner, 'stale-action', true), undefined);
    const receipts = await actions.receipts(owner, [{ sessionId: owner.sessionId, requestId }]);
    assert.ok(receipts.some(row => row.status === 'expired'));
    assert.ok(!receipts.some(row => row.status === 'pending'));
    assert.equal((await writes.list(owner, revision)).find(row => row.id === 'stale')?.status, 'expired');
    await assert.rejects(writes.propose(batch('late', requestId)), /Inactive/);
    await writes.propose(batch('auto', 'normal'));
    assert.equal((await writes.claim(owner, 'auto', revision, true, true))?.status, 'running');

    // Permission to edit requires positive evidence for every proposal, even
    // those the status endpoint no longer shows, and is isolated by session.
    const failed = { ...step, status: 'failed' as const, notSubmitted: true as const };
    const edits = (request: string) => writes.editableRequestIds(owner, revision, [request]);
    for (const [key, steps] of Object.entries({
        safe: [failed, step],
        single: [failed],
        hidden: [failed],
        partial: [{ ...step, status: 'success' as const }, failed],
        unknown: [{ ...step, status: 'unknown' as const }],
        noEvidence: [{ ...step, status: 'failed' as const }],
        affected: [{ ...failed, affected: 1 }],
        empty: [],
    })) {
        await writes.save({ ...grant, requestId: key }, revision);
        await writes.propose(batch(key, key, steps));
        await writes.claim(owner, key, revision, true, true);
        await writes.progress(key, steps, 'failed');
        if (key === 'hidden') await actions.propose({ ...action('hidden', key), status: 'success' });
        assert.deepEqual(await edits(key), key === 'safe' || key === 'single' ? [key] : []);
    }
    const retry = { ...grant, requestId: 'retry', approvalOnlyRequestId: 'retry' };
    await assert.rejects(writes.save(retry, revision, 'hidden'), /no longer editable/);
    assert.equal((await writes.session(owner)).requestId, 'empty');
    assert.equal((await writes.save(retry, revision, 'single')).approvalOnlyRequestId, 'retry');
    await assert.rejects(writes.save({ ...grant, requestId: 'bypass' }, revision, 'single'), /Invalid approval/);
    // A late tool and an edit of the same request cannot both be accepted.
    await writes.save({ ...grant, requestId: 'race' }, revision);
    await writes.propose(batch('race', 'race'));
    await writes.claim(owner, 'race', revision, true, true);
    await writes.progress('race', [failed], 'failed');
    const contenders = await Promise.allSettled([
        writes.propose(batch('late-sibling', 'race')),
        writes.save({ ...grant, requestId: 'edited', approvalOnlyRequestId: 'edited' }, revision, 'race'),
    ]);
    assert.equal(contenders.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal((await writes.session(owner)).requestId, contenders[0].status === 'fulfilled' ? 'race' : 'edited');

    assert.deepEqual(await writes.editableRequestIds({ ...owner, userId: 'outsider' }, revision, ['safe']), []);
    await writes.save({ ...grant, sessionId: 'other', requestId: 'safe' });
    await writes.propose({ ...batch('other-write', 'safe'), sessionId: 'other' });
    assert.deepEqual(await edits('safe'), ['safe']);
    await writes.save({ ...grant, requestId: 'new', revision: 'rotated' }, revision);
    assert.deepEqual(await writes.editableRequestIds(owner, 'rotated', ['safe']), []);
    assert.equal((await writes.list(owner, 'rotated')).find(b => b.id === 'reject')?.rejectedSummary, null);

    const blocked = { ...grant, requestId: 'blocked', revision: 'rotated' };
    await writes.save(blocked, 'rotated');
    const siblings = Array.from({ length: 21 }, (_, i) => ({
        ...batch('sibling-' + i, 'blocked', i === 0 ? [{ ...step, status: 'success', affected: 1 }] : [failed]),
        revision: 'rotated',
        updatedAt: new Date(i),
        status: i === 0 ? ('success' as const) : ('failed' as const),
    }));
    await db.insert(workWriteBatches).values(siblings);
    assert.equal(
        (await writes.list(owner, 'rotated')).some(b => b.id === 'sibling-0'),
        false,
    );
    assert.deepEqual(await writes.editableRequestIds(owner, 'rotated', ['blocked']), []);
    await assert.rejects(writes.save({ ...retry, revision: 'rotated' }, 'rotated', 'blocked'), /no longer editable/);
    assert.equal((await writes.session(owner)).requestId, 'blocked');
}

for (const engine of ['pglite', 'postgres'] as const) {
    const adminUrl = process.env.DORY_TEST_AI_USAGE_POSTGRES_ADMIN_URL;
    test(engine + ' preserves legacy approvals and enforces review for only the edited request', { skip: engine === 'postgres' && !adminUrl }, async t => {
        const dir = await mkdtemp(join(tmpdir(), 'dory-review-upgrade-'));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const current = new URL('../../src/' + engine + '/migrations', import.meta.url).pathname;
        const journal = JSON.parse(await readFile(join(current, 'meta', '_journal.json'), 'utf8'));
        const index = journal.entries.findIndex((entry: { tag: string }) => entry.tag === '0087_work_write_review');
        assert.ok(index > 0);
        journal.entries = journal.entries.slice(0, index);
        await mkdir(join(dir, 'meta'));
        await writeFile(join(dir, 'meta', '_journal.json'), JSON.stringify(journal));
        await Promise.all(journal.entries.map(({ tag }: { tag: string }) => copyFile(join(current, tag + '.sql'), join(dir, tag + '.sql'))));
        if (engine === 'pglite') {
            const previous = process.env.PGLITE_DB_PATH;
            process.env.PGLITE_DB_PATH = join(dir, 'data');
            try {
                const db = await getPgliteClient();
                await migrateLite(db as unknown as PgliteDatabase, { migrationsFolder: dir, migrationsTable: 'drizzle_migrations' });
                await seedLegacy(db);
                // Interrupt the final statement. The startup recovery path must
                // not archive a workspace that still holds pending approvals.
                await db.execute(sql`ALTER TABLE work_action_approvals ADD COLUMN approval_only boolean`);
                await assert.rejects(migratePgliteDB(), /ALTER TABLE "work_action_approvals"/);
                assert.equal((await db.execute(sql`SELECT status FROM work_action_approvals WHERE id='legacy'`)).rows[0].status, 'pending');
                await db.execute(sql`ALTER TABLE work_action_approvals DROP COLUMN approval_only`);
                await resetPgliteClient();
                await migratePgliteDB();
                await migratePgliteDB();
                await exercise(await getPgliteClient());
            } finally {
                await resetPgliteClient();
                if (previous === undefined) delete process.env.PGLITE_DB_PATH;
                else process.env.PGLITE_DB_PATH = previous;
            }
            return;
        }
        const admin = new Pool({ connectionString: adminUrl });
        const name = 'dory_test_' + randomUUID().replaceAll('-', '');
        const target = new URL(adminUrl!);
        target.pathname = '/' + name;
        try {
            await admin.query('CREATE DATABASE ' + name);
            const pool = new Pool({ connectionString: target.toString() });
            try {
                const db = postgres(pool);
                await migratePostgres(db, { migrationsFolder: dir });
                await seedLegacy(db);
                await migratePostgres(db, { migrationsFolder: current });
                await migratePostgres(db, { migrationsFolder: current });
                await exercise(db);
            } finally {
                await pool.end();
                await admin.query('DROP DATABASE ' + name);
            }
        } finally {
            await admin.end();
        }
    });
}

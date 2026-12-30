import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import type { PostgresDBClient } from '@dory/shared';
import type { ReportShareSnapshotV1 } from '@dory/shared/types/report-snapshot';
import { PGlite } from '@electric-sql/pglite';
import { eq, sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { drizzle as embedded } from 'drizzle-orm/pglite';
import { Pool } from 'pg';

import { runPgliteMigrations } from '../../src/pglite/run-migrations';
import { PostgresReportSharesRepository } from '../../src/postgres/impl/report-shares';
import { PostgresWorkDocumentsRepository } from '../../src/postgres/impl/work-documents';
import { organizationMembers, reportShares, workDocuments, workDocumentVersions } from '../../src/postgres/schemas';

const url = process.env.REPORT_TEST_POSTGRES_URL;
type Backend = 'postgres' | 'pglite';
const owner = { organizationId: 'org', userId: 'author' };
const reader = { organizationId: 'org', userId: 'reader' };
const source = { ...owner, documentId: 'doc', revision: 1 };
const expiresAt = new Date(Date.now() + 86_400_000);
const snapshot: ReportShareSnapshotV1 = {
    schemaVersion: 1,
    title: 'May orders',
    version: 1,
    layout: 'dashboard',
    locale: 'en',
    blocks: [{ page: 1, width: 12, kind: 'table', title: 'Orders', columns: ['Order'], rows: Array.from({ length: 80 }, (_, i) => [String(i + 1)]) }],
};
function upload(operationId: string) {
    return {
        ...owner,
        operationId,
        sourceKind: 'desktop_snapshot' as const,
        documentId: null,
        digest: 'may-orders',
        revision: 1,
        title: snapshot.title,
        layout: snapshot.layout,
        version: 1,
        kind: 'member' as const,
        memberId: 'reader-membership',
        tokenHash: 'hash-' + operationId,
        encryptedToken: 'encrypted',
        grantConfig: { role: 'viewer' as const, actions: ['ask' as const] },
        expiresAt,
        html: '<p>Orders</p>',
        snapshot,
    };
}

async function fixture(t: TestContext, backend: Backend, upgrade = false) {
    const migrationsFolder = new URL('../../src/' + backend + '/migrations', import.meta.url).pathname;
    let db: PostgresDBClient;
    if (backend === 'postgres') {
        const admin = new Pool({ connectionString: url });
        const name = 'share_snapshot_' + randomUUID().replaceAll('-', '');
        const endpoint = new URL(url!);
        endpoint.pathname = '/' + name;
        const pool = new Pool({ connectionString: endpoint.href });
        t.after(async () => {
            try {
                await pool.end();
                await admin.query('DROP DATABASE IF EXISTS ' + name);
            } finally {
                await admin.end();
            }
        });
        await admin.query('CREATE DATABASE ' + name);
        db = postgres(pool);
        if (!upgrade) await migrate(db, { migrationsFolder });
    } else {
        const client = await PGlite.create();
        t.after(() => client.close());
        db = embedded(client) as unknown as PostgresDBClient;
        if (!upgrade) await runPgliteMigrations(db);
    }
    const migrations = readMigrationFiles({ migrationsFolder });
    const cut = migrations.findIndex(item => item.sql.some(statement => statement.includes('CREATE TABLE report_share_operations')));
    assert.ok(cut > 0);
    async function apply(from: number, to: number) {
        // Older journal entries use ON COMMIT DROP temporary tables across statement breakpoints.
        await db.transaction(async tx => {
            for (const entry of migrations.slice(from, to)) {
                for (const statement of entry.sql) if (statement.trim()) await tx.execute(sql.raw(statement));
            }
        });
    }
    if (upgrade) await apply(0, cut);
    await db.execute(sql`INSERT INTO "user" (id,name,email,email_verified) VALUES
        ('author','Author','author@example.test',true),('reader','Reader','reader@example.test',true)`);
    await db.execute(sql`INSERT INTO organizations (id,name,owner_user_id) VALUES ('org','Sharing','author'),('other','Sharing','author')`);
    await db.execute(sql`INSERT INTO members (id,organization_id,user_id,role) VALUES ('author-membership','org','author','owner'),
        ('reader-membership','org','reader','member'),('foreign','other','reader','member')`);
    await db.execute(sql`INSERT INTO work_documents (id,organization_id,user_id,creation_key,title,scope,content,status)
        VALUES ('doc','org','author','report','Orders','{}','{}','ready')`);
    await db.execute(sql`INSERT INTO work_document_versions (document_id,revision,title,content,scope,status,source)
        VALUES ('doc',1,'Orders','{}','{}','ready','user')`);
    if (upgrade) {
        await db.execute(sql`INSERT INTO report_shares (id,organization_id,user_id,document_id,revision,version,layout,kind,member_id,origin,token_hash,
            title,html,expires_at,encrypted_token,password_hash,grant_config)
            SELECT label,'org','author','doc',1,1,'document',audience,recipient,site,'hash-'||label,label,'legacy',now()+interval '7 days',
            'ciphertext',password,config::jsonb FROM (VALUES
                ('member','member','reader-membership',NULL,NULL,'{"actions":["ask","external"]}'),
                ('workspace','organization',NULL,NULL,NULL,'{}'),
                ('public','link',NULL,NULL,NULL,'{"actions":["subscribe"]}'),
                ('password','link',NULL,NULL,'password-hash','{}'),
                ('portal','embed',NULL,'https://portal.example.test',NULL,'{}'),
                ('delegated','link',NULL,NULL,NULL,'{"parentId":"member","delegatedBy":"reader"}')
            ) entries(label,audience,recipient,site,password,config)`);
        await db.execute(sql`INSERT INTO share_reader_states (share_id,user_id,questions) VALUES ('member','reader','[{"question":"retained","answer":"yes"}]')`);
        await db.execute(sql`INSERT INTO report_jobs (id,organization_id,user_id,document_id,name,plan,cadence,state,next_at,changed_by)
            VALUES ('job','org','author','doc','Subscription','{"kind":"delivery","shareId":"public"}','{}','active',now(),'author')`);
        await apply(cut, migrations.length);
    }
    const reports = new PostgresWorkDocumentsRepository();
    await reports.init(db);
    const shares = new PostgresReportSharesRepository(db);
    return { db, reports, shares, devices: shares.devices };
}

const bindingInput = {
    ...owner,
    origin: 'https://sharing.example.test',
    remoteUserId: 'account',
    remoteOrganizationId: 'remote',
    credentialEncrypted: 'sealed',
    label: 'Account',
};

function receipt({ operationId, leaseId }: { operationId: string; leaseId: string }) {
    return { operationId, leaseId };
}

for (const backend of ['pglite', 'postgres'] as const) {
    const options = { skip: backend === 'postgres' && !url, timeout: 90000 };
    test(backend + ' upgrades 0088 grants in place and preserves archive semantics', options, async t => {
        const { db, shares, reports } = await fixture(t, backend, true);
        assert.equal((await shares.list(source)).length, 6);
        assert.deepEqual(await shares.sent(owner), []);
        for (const id of ['member', 'workspace', 'public', 'password', 'portal', 'delegated']) {
            const item = await shares.resolve('hash-' + id);
            assert.equal(item?.sourceKind, 'document');
            assert.equal(item?.documentId, 'doc');
            assert.equal(item?.id, id);
            assert.equal(item?.encryptedToken, 'ciphertext');
        }
        assert.equal((await shares.resolve('hash-password'))?.passwordHash, 'password-hash');
        assert.equal((await shares.resolve('hash-delegated'))?.grantConfig.parentId, 'member');
        assert.equal((await shares.resolve('hash-portal'))?.origin, 'https://portal.example.test');
        assert.equal((await shares.resolve('hash-workspace'))?.kind, 'organization');
        assert.equal((await shares.resolve('hash-public'))?.grantConfig.actions?.[0], 'subscribe');
        assert.ok((await db.execute(sql`SELECT id FROM report_jobs WHERE plan->>'shareId'='public'`)).rows.length);
        assert.deepEqual((await shares.readerState('member', 'reader')).questions, [{ question: 'retained', answer: 'yes' }]);
        await reports.archive({ ...source, archived: true });
        await reports.archive({ ...source, archived: false });
        assert.equal(await shares.resolve('hash-public'), null);
        assert.deepEqual((await shares.readerState('member', 'reader')).questions, []);
        for (const row of await db.select().from(reportShares)) {
            assert.ok(row.revokedAt);
            assert.equal(row.html, '');
            assert.equal(row.encryptedToken, null);
            assert.equal(row.passwordHash, null);
            assert.deepEqual(row.grantConfig, {});
        }
    });

    test(backend + ' fences competing publications on the archive transaction and wakes only the original target', options, async t => {
        const { reports, shares, devices } = await fixture(t, backend);
        const binding = await devices.bind(bindingInput);
        const local = { ...source, operationId: 'race', bindingId: binding.id, digest: 'request', kind: 'link' as const, title: 'May', expiresAt };
        const web = { ...upload('race-web'), sourceKind: 'web_snapshot' as const, documentId: 'doc' };
        await devices.beginUpload({ ...local, operationId: 'existing' });
        const denied = (error: Error) => assert.match(error.message, /Report unavailable/);
        await Promise.all([devices.beginUpload(local).catch(denied), shares.createSnapshot(web).catch(denied), reports.archive({ ...source, archived: true })]);
        await assert.rejects(devices.beginUpload(local), /Report unavailable/);
        await assert.rejects(shares.createSnapshot(web), /Report unavailable/);
        assert.equal(await shares.resolve(web.tokenHash), null);
        await reports.archive({ ...source, archived: false });
        assert.equal(await shares.resolve(web.tokenHash), null);
        const pending = await devices.tasks(owner);
        assert.ok(pending.length >= 1);
        const now = new Date(Date.now() + 1000);
        for (const job of pending) {
            assert.equal(job.state, 'revoking');
            assert.equal(await devices.confirmUpload({ ...job, shareId: 'late' }), null);
            const lease = await devices.claimRevocation(now);
            assert.ok(lease);
            assert.equal(await devices.finishRevocation({ ...receipt(lease), error: 'RECONNECT', retryAt: expiresAt }), true);
        }
        await devices.unbind({ ...owner, id: binding.id });
        await devices.bind({ ...bindingInput, remoteOrganizationId: 'another' });
        assert.equal(await devices.claimRevocation(now), null);
        await devices.bind({ ...bindingInput, credentialEncrypted: 'reauthorized' });
        assert.equal((await devices.claimRevocation(now))?.bindingId, binding.id);
    });

    test(backend + ' stores hosted snapshots independently with single-use device grants and durable revocations', options, async t => {
        const { db, reports, shares, devices } = await fixture(t, backend);
        const hosted = upload('hosted');
        const web = { ...upload('web'), sourceKind: 'web_snapshot' as const, documentId: 'doc' };
        await t.test('deduplicates exact requests, isolates owners, rejects early withdrawals and invalid sources', async () => {
            const [a, b] = await Promise.all([shares.createSnapshot(hosted), shares.createSnapshot({ ...hosted, tokenHash: 'second-token' })]);
            assert.equal(a.shareId, b.shareId);
            assert.equal((await shares.sent(owner)).length, 1);
            assert.deepEqual(await shares.sent(reader), []);
            assert.deepEqual(await shares.sent({ ...owner, sourceKind: 'web_snapshot' }), []);
            assert.equal(await shares.operation({ ...hosted, userId: 'reader' }), null);
            assert.equal(await shares.operation({ ...hosted, sourceKind: 'web_snapshot' }), null);
            await assert.rejects(shares.createSnapshot({ ...hosted, digest: 'different' }), /conflict/);
            await assert.rejects(shares.createSnapshot({ ...upload('wrong'), memberId: 'foreign' }), /Recipient/);
            await assert.rejects(shares.revokeOperation({ ...hosted, sourceKind: 'web_snapshot' }), /conflict/);
            await assert.rejects(shares.revokeSent({ ...reader, ...a }), /unavailable/);
            await assert.rejects(shares.revokeSent({ ...owner, ...a, sourceKind: 'web_snapshot' }), /unavailable/);
            await assert.rejects(shares.createSnapshot({ ...web, documentId: 'missing' }), /unavailable/);
            await assert.rejects(shares.createSnapshot({ ...upload('bad'), grantConfig: { actions: ['edit'] } }), /Invalid/);
            await assert.rejects(shares.updateGrant({ ...owner, ...a, documentId: null, grantRevision: 1 }, { grantConfig: { role: 'viewer', actions: ['delegate'] } }));
            await assert.rejects(db.insert(reportShares).values({ ...hosted, tokenHash: 'bad-source', documentId: 'doc' }));
            await assert.rejects(db.insert(reportShares).values({ ...hosted, tokenHash: 'bad-kind', kind: 'organization', memberId: null }));
            await assert.rejects(db.insert(reportShares).values({ ...web, tokenHash: 'bad-version', revision: 4 }));
            const early = upload('early');
            await shares.revokeOperation(early);
            await assert.rejects(shares.createSnapshot(early), /terminated/);
            assert.deepEqual(await shares.operation(early), { state: 'revoked', shareId: null });
            const race = upload('race');
            await Promise.all([shares.createSnapshot(race).catch(error => assert.match(error.message, /terminated/)), shares.revokeOperation(race)]);
            assert.equal((await shares.operation(race))?.state, 'revoked');
            assert.equal(await shares.resolve(race.tokenHash), null);
            const record = await shares.findGrant({ ...a, organizationId: owner.organizationId });
            assert.equal(record?.sourceKind, 'desktop_snapshot');
            assert.equal(record?.documentId, null);
            assert.equal(record?.recipient, reader.userId);
            assert.equal(await shares.findGrant({ ...a, organizationId: 'other' }), null);
            assert.equal((await shares.inbox(reader)).reports.length, 1);
            assert.deepEqual(await shares.readProjection(record!.tokenHash, 1), snapshot);
            assert.equal(await shares.readProjection(record!.tokenHash, 2), null);
            await shares.saveReaderState(a.shareId, 'reader', { questions: [{ question: 'What?', answer: '80' }] }, 1);
            assert.deepEqual((await shares.readerState(a.shareId, 'author')).questions, []);
            await shares.recordEvent({ ...a, actorId: 'reader', operation: 'read' });
            assert.equal((await shares.events(a.shareId)).length, 1);
        });

        await t.test('restricts exchange and token use to an active member and one browser approval', async () => {
            const req = { id: randomUUID(), challenge: 'verified-challenge', expiresAt };
            await devices.start(req);
            assert.equal((await devices.request(req.id))?.status, 'pending');
            const exchange = { ...req, tokenHash: 'device-token' };
            assert.equal(await devices.exchange(exchange), null);
            assert.equal(await devices.decide({ ...reader, id: req.id, approved: true }), true);
            assert.equal(await devices.decide({ ...owner, id: req.id, approved: true }), false);
            assert.equal(await devices.exchange({ ...exchange, challenge: 'incorrect' }), null);
            const attempts = await Promise.all([devices.exchange(exchange), devices.exchange(exchange)]);
            assert.equal(attempts.filter(Boolean).length, 1);
            assert.equal(attempts.find(Boolean)?.userEmail, 'reader@example.test');
            assert.equal((await devices.authenticate(exchange.tokenHash))?.userId, 'reader');
            await db.update(organizationMembers).set({ status: 'disabled' }).where(eq(organizationMembers.id, 'reader-membership'));
            assert.equal(await devices.authenticate(exchange.tokenHash), null);
            await db.update(organizationMembers).set({ status: 'active' }).where(eq(organizationMembers.id, 'reader-membership'));
            await devices.disconnect(exchange.tokenHash);
            assert.equal(await devices.authenticate(exchange.tokenHash), null);
            await devices.start({ ...req, id: 'denied' });
            await devices.decide({ ...owner, id: 'denied', approved: false });
            assert.equal(await devices.exchange({ ...exchange, id: 'denied' }), null);
            await devices.start({ ...req, id: 'expired', expiresAt: new Date(0) });
            assert.equal(await devices.decide({ ...owner, id: 'expired', approved: true }), false);
            assert.equal(await devices.request('expired'), null);
            await devices.start({ ...req, id: 'leave' });
            await devices.decide({ ...reader, id: 'leave', approved: true });
            assert.ok(await devices.exchange({ ...exchange, id: 'leave', tokenHash: 'leaving-device' }));
        });

        await t.test('keeps only the selected account active and fences old upload acknowledgements after archival', async () => {
            const input = bindingInput;
            const original = await devices.bind(input);
            assert.equal((await devices.binding(owner))?.id, original.id);
            assert.equal(await devices.binding({ ...reader, id: original.id }), null);
            const task = { ...source, operationId: 'pending', bindingId: original.id, kind: 'member' as const, digest: 'first', title: 'May', expiresAt };
            await devices.beginUpload(task);
            await devices.beginUpload(task);
            await assert.rejects(devices.beginUpload({ ...task, digest: 'second' }), /conflict/);
            const change = await devices.bind({ ...input, origin: 'https://other.example.test' });
            assert.notEqual(change.id, original.id);
            await assert.rejects(devices.beginUpload({ ...task, operationId: 'stale' }), /changed/);
            await assert.rejects(devices.activate({ ...reader, id: original.id }), /Reconnect/);
            await devices.activate({ ...owner, id: original.id });
            const active = { ...task, operationId: 'confirmed' };
            await devices.beginUpload(active);
            await devices.confirmUpload({ ...active, shareId: 'hosted-result' });
            assert.equal((await devices.tasks(source)).length, 2);
            assert.deepEqual(await devices.tasks(reader), []);
            const { shareId } = await shares.createSnapshot(web);
            await shares.saveReaderState(shareId, 'reader', { questions: [{ question: 'Last row?', answer: '80' }] }, 1);
            assert.equal((await shares.sent(source)).length, 1);
            await reports.archive({ ...source, archived: true });
            await reports.archive({ ...source, archived: false });
            assert.equal(await shares.resolve(web.tokenHash), null);
            assert.equal((await shares.operation(web))?.state, 'revoked');
            await assert.rejects(shares.createSnapshot(web), /terminated/);
            assert.equal(await devices.confirmUpload({ ...task, shareId: 'late' }), null);
            assert.equal(await devices.confirmUpload({ ...active, shareId: 'hosted-result' }), null);
            await assert.rejects(devices.beginUpload(task), /terminated/);
            assert.deepEqual((await shares.readerState(shareId, 'reader')).questions, []);
            await assert.rejects(shares.saveReaderState(shareId, 'reader', { questions: [] }, 1));
            const [row] = await db.select().from(reportShares).where(eq(reportShares.id, shareId));
            assert.equal(row.snapshot, null);
            assert.equal(row.html, '');
            assert.equal(row.encryptedToken, null);
            assert.equal((await shares.operation(hosted))?.state, 'active');
            await devices.unbind({ ...owner, id: original.id });
            assert.equal((await devices.binding({ ...owner, id: original.id }))?.credentialEncrypted, null);
            await devices.activate({ ...owner, id: change.id });
            const replacement = await devices.bind({ ...input, remoteUserId: 'different' });
            assert.notEqual(replacement.id, original.id);
            assert.equal((await devices.task(task))?.bindingId, original.id);
            assert.equal((await devices.bind({ ...input, credentialEncrypted: 'renewed' })).id, original.id);
        });
        await t.test('serializes leases, backs off on failure and leaves unsent work durable when the source disappears', async () => {
            const now = new Date(Date.now() + 2000);
            assert.ok((await devices.nextRevocationAt())! <= +now);
            const first = await devices.claimRevocation(now);
            const second = await devices.claimRevocation(now);
            assert.ok(first && second);
            assert.notEqual(first.operationId, second.operationId);
            assert.equal(await devices.claimRevocation(now), null);
            assert.equal(await devices.finishRevocation(receipt(second)), true);
            const retry = new Date(+now + 3600000);
            assert.equal(await devices.finishRevocation({ ...first, error: 'RECONNECT', retryAt: retry }), true);
            assert.equal(await devices.nextRevocationAt(), +retry);
            assert.equal(await devices.claimRevocation(now), null);
            await devices.wakeRevocations(reader);
            assert.equal(await devices.claimRevocation(now), null);
            await devices.wakeRevocations(owner);
            const claims = await Promise.all([devices.claimRevocation(now), devices.claimRevocation(now)]);
            assert.equal(claims.filter(Boolean).length, 1);
            const abandoned = claims.find(Boolean)!;
            assert.equal(abandoned.attempts, 1);
            const reclaimed = await devices.claimRevocation(new Date(+now + 91000));
            assert.ok(reclaimed);
            assert.equal(reclaimed.operationId, abandoned.operationId);
            assert.equal(await devices.finishRevocation(receipt(abandoned)), false);
            assert.equal(await devices.finishRevocation(receipt(reclaimed)), true);
            assert.equal(await devices.nextRevocationAt(), null);
            const binding = await devices.binding(owner);
            const pending = { ...source, bindingId: binding!.id, kind: 'link' as const, title: 'May', operationId: 'unconfirmed', expiresAt, digest: 'pending' };
            await devices.beginUpload(pending);
            const version = { ...web, operationId: 'unlink', tokenHash: 'unlink' };
            await shares.createSnapshot(version);
            await db.delete(workDocumentVersions).where(eq(workDocumentVersions.documentId, 'doc'));
            assert.equal(await shares.resolve(version.tokenHash), null);
            assert.equal((await shares.operation(version))?.state, 'revoked');
            await db.delete(workDocuments).where(eq(workDocuments.id, 'doc'));
            assert.equal((await devices.task(pending))?.state, 'revoking');
            assert.equal((await shares.operation(hosted))?.state, 'active');
        });

        await t.test('rechecks current revision, expiry, explicit revocation and membership before access', async () => {
            const publicLink = { ...upload('public'), kind: 'link' as const, memberId: null, passwordHash: 'locked', grantConfig: { actions: [] } };
            const { shareId } = await shares.createSnapshot(publicLink);
            const target = { ...owner, documentId: null, shareId, grantRevision: 1 };
            await assert.rejects(shares.updateGrant(target, { grantConfig: { role: 'viewer', actions: ['ask'] } }));
            assert.equal(await shares.readSnapshot(publicLink.tokenHash, false, 1), undefined);
            assert.equal(await shares.readSnapshot(publicLink.tokenHash, true, 1), publicLink.html);
            await shares.updateGrant(target, { tokenHash: 'renewed', encryptedToken: 'new-encrypted' });
            assert.equal(await shares.readSnapshot(publicLink.tokenHash, true, 1), undefined);
            assert.equal(await shares.readSnapshot('renewed', true, 1), undefined);
            assert.equal(await shares.readSnapshot('renewed', true, 2), publicLink.html);
            await shares.revokeSent({ ...owner, shareId });
            assert.equal(await shares.readSnapshot('renewed', true, 2), undefined);
            await shares.revokeOperation(publicLink);
            await assert.rejects(shares.createSnapshot(publicLink), /terminated/);
            const expiring = { ...upload('expired'), expiresAt: new Date(0) };
            const expired = await shares.createSnapshot(expiring);
            assert.equal(await shares.resolve(expiring.tokenHash), null);
            await shares.cleanupExpired();
            assert.equal((await shares.operation(expiring))?.state, 'expired');
            const [cleared] = await db.select().from(reportShares).where(eq(reportShares.id, expired.shareId));
            assert.equal(cleared.snapshot, null);
            assert.equal(cleared.html, '');
            const id = (await shares.operation(hosted))!.shareId!;
            assert.ok(await devices.authenticate('leaving-device'));
            await db.delete(organizationMembers).where(eq(organizationMembers.id, 'reader-membership'));
            assert.equal(await devices.authenticate('leaving-device'), null);
            assert.equal(await devices.request('leave'), null);
            assert.deepEqual((await shares.readerState(id, 'reader')).questions, []);
            assert.equal((await shares.operation(hosted))?.state, 'revoked');
            await assert.rejects(shares.createSnapshot(hosted), /terminated/);
        });
    });
}

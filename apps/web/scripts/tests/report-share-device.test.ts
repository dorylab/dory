import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { PostgresDBClient } from '@dory/shared';
import { PostgresReportSharesRepository } from '@dory/database/postgres/impl/report-shares';
import { PostgresOrganizationsRepository } from '@dory/database/postgres/impl/organization';

import { readConnection, updateConnection } from '../../lib/server/report-sharing/connection';
import { bearerHash, cloudShareOrigin, openShareCredential, shareOrigin, shareRequest, tokenHash } from '../../lib/server/report-sharing/device';
import { authorization, authorizeDevice, capabilities, challengeFor, deviceResponse, readSmallJson } from '../../lib/server/report-sharing/protocol';
import { retryShareRevocations } from '../../lib/server/report-sharing/worker';

const local = { userId: 'local', organizationId: 'local-workspace' };
const hosted = { userId: 'host', organizationId: 'org' };
const remote = 'https://share.example.test';
const token = 'dory_share_' + randomBytes(32).toString('base64url');

function desktop(t: TestContext) {
    const env = {
        DORY_RUNTIME: 'desktop',
        DORY_CLOUD_API_URL: 'https://cloud.example.test/api',
        DS_SECRET_KEY: randomBytes(32).toString('base64'),
        DORY_REPORT_AUTOMATION_DISABLED: '1',
        DORY_WORK_REPORT_DISABLED_STAGES: 'P4',
    };
    const prior = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
    Object.assign(process.env, env);
    t.after(() => {
        for (const [key, value] of prior) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
}

test('only HTTPS service origins and dedicated bearer credentials reach the sharing transport', async t => {
    desktop(t);
    assert.equal(cloudShareOrigin(), 'https://cloud.example.test');
    assert.equal(shareOrigin('https://SHARE.example.test:443/'), remote);
    for (const value of [
        'http://share.example.test',
        'https://account@share.example.test',
        'https://share.example.test/private',
        'https://share.example.test/?token=secret',
        'file:///tmp/secrets',
    ])
        assert.throws(() => shareOrigin(value), /INVALID_SERVICE/);
    for (const value of ['Bearer mcp-token', 'Bearer better-auth.session_token', 'Basic ' + token])
        assert.throws(() => bearerHash(new Request(remote, { headers: { Authorization: value } })), /RECONNECT/);
    await assert.rejects(shareRequest(remote, 'https://unrelated.test/api/report-sharing/auth', {}, token), /INVALID_SERVICE/);
    await assert.rejects(shareRequest(remote, '/api/auth/session', {}, token), /INVALID_SERVICE/);
    const response = await deviceResponse(new Request(remote, { method: 'POST', headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' } }), async () => {
        throw new Error('should never reach this');
    });
    assert.equal(response.status, 403);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    await assert.rejects(readSmallJson(Response.json({ data: 'X'.repeat(9000) })), /INVALID_REQUEST/);
    const probes: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
        probes.push(url.href);
        assert.equal(init.redirect, 'error');
        assert.equal(init.credentials, 'omit');
        assert.deepEqual([...new Headers(init.headers).keys()], ['accept']);
        throw new Error('network unavailable');
    });
    await assert.rejects(shareRequest(remote, '/api/report-sharing/capabilities'), /UNAVAILABLE/);
    assert.deepEqual(probes, [remote + '/api/report-sharing/capabilities']);
});

test('PKCE, explicit browser consent, credential isolation and durable revocation after reconnect', async t => {
    desktop(t);
    const client = await PGlite.create();
    t.after(() => client.close());
    const embedded = drizzle(client);
    await migrate(embedded, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    const db = embedded as unknown as PostgresDBClient;
    const reportShares = new PostgresReportSharesRepository(db);
    const organizations = new PostgresOrganizationsRepository();
    await organizations.init(db);
    const { devices } = reportShares;
    await db.execute(sql`INSERT INTO "user" (id,name,email,email_verified) VALUES ('host','Host','host@example.test',true),('local','Local','local@example.test',true)`);
    await db.execute(
        sql`INSERT INTO organizations (id,name,slug,owner_user_id) VALUES ('org','Reports','work','host'),('other','Reports','another','host'),('local-workspace','Reports','local','local')`,
    );
    await db.execute(
        sql`INSERT INTO members (id,organization_id,user_id,role) VALUES ('member','org','host','owner'),('second','other','host','owner'),('guest','local-workspace','local','owner')`,
    );
    await db.execute(sql`INSERT INTO work_documents (id,organization_id,user_id,creation_key,title,scope,content,status)
        VALUES ('doc','local-workspace','local','report','Orders','{}','{}','ready')`);
    await db.execute(sql`INSERT INTO work_document_versions (document_id,revision,title,content,scope,status,source) VALUES ('doc',1,'Orders','{}','{}','ready','user')`);

    const operationId = randomUUID();
    const browser = { userId: 'host', session: challengeFor('signed-in-browser') };
    const serve = async (req: Request, actor?: typeof browser) => {
        process.env.DORY_RUNTIME = 'web';
        try {
            return await deviceResponse(req, async () => {
                const input = authorization.parse(await readSmallJson(req));
                return authorizeDevice({ reportShares, organizations }, req, input, actor);
            });
        } finally {
            process.env.DORY_RUNTIME = 'desktop';
        }
    };
    let mode: 'offline' | 'missing' | 'mismatch' | 'unauthorized' | 'ok' = 'offline';
    let beforeAuthResponse: ((response: Response) => Promise<void>) | undefined;
    const deletes: string[] = [];
    const violations: string[] = [];
    t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
        const req = new Request(url, init);
        if (init.redirect !== 'error' || init.credentials !== 'omit' || req.headers.has('cookie') || req.headers.has('x-dory-runtime-secret')) violations.push('unsafe headers');
        if (url.pathname.endsWith('/capabilities')) return Response.json(capabilities);
        if (url.pathname.endsWith('/auth')) {
            const response = await serve(req);
            await beforeAuthResponse?.(response.clone());
            return response;
        }
        if (req.method !== 'DELETE' || url.pathname !== '/api/report-sharing/operations/' + operationId) violations.push('wrong operation');
        deletes.push(url.origin);
        if (mode === 'offline') throw new Error('disconnected');
        if (mode === 'missing') return new Response(null, { status: 404 });
        if (mode === 'mismatch') return Response.json({ operationId: 'another', status: 'revoked' });
        if (mode === 'unauthorized') return new Response(null, { status: 401 });
        const actor = await devices.authenticate(bearerHash(req));
        if (actor?.userId !== hosted.userId || actor.organizationId !== hosted.organizationId) return new Response(null, { status: 401 });
        await reportShares.revokeOperation({ ...actor, operationId, sourceKind: 'desktop_snapshot' });
        return Response.json({ operationId, status: 'revoked' });
    });
    const begin = async (origin?: string, bindingId?: string) => {
        const request = await updateConnection(devices, local, 'desktop-session', { action: 'start', origin, bindingId });
        assert.ok('id' in request);
        assert.match(request.code, /^[A-F0-9]{8}$/);
        assert.equal(new URL(request.url).searchParams.size, 1);
        return request;
    };
    const poll = (id: string) => updateConnection(devices, local, 'desktop-session', { action: 'poll', id });
    const decide = (request: { id: string; code: string }, organizationId = 'org', session = browser.session, approved = true) =>
        serve(
            new Request(remote, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'decide', id: request.id, code: request.code, approved, organizationId, session }),
            }),
            browser,
        );
    const cancelled = await begin(remote);
    await updateConnection(devices, local, 'desktop-session', { action: 'cancel', id: cancelled.id });
    await assert.rejects(poll(cancelled.id), /EXPIRED/);
    // The remote side has minted a grant but the local user cancels before the reply arrives.
    const late = await begin(remote);
    assert.equal((await decide(late)).status, 200);
    let lateToken = '';
    beforeAuthResponse = async response => {
        beforeAuthResponse = undefined;
        lateToken = (await response.json()).token;
        await updateConnection(devices, local, 'desktop-session', { action: 'cancel', id: late.id });
    };
    await assert.rejects(poll(late.id), /EXPIRED/);
    assert.ok(lateToken);
    assert.equal(await devices.authenticate(tokenHash(lateToken)), null);
    assert.equal(await devices.binding(local), null);
    const denied = await begin(remote);
    assert.equal((await decide(denied, 'org', browser.session, false)).status, 200);
    await assert.rejects(poll(denied.id), /DENIED/);
    const stale = await begin();
    const first = await begin(remote);
    await assert.rejects(poll(stale.id), /EXPIRED/);
    await assert.rejects(updateConnection(devices, local, 'other-session', { action: 'poll', id: first.id }), /EXPIRED/);
    await assert.rejects(updateConnection(devices, { ...local, userId: 'other' }, 'desktop-session', { action: 'poll', id: first.id }), /EXPIRED/);
    assert.deepEqual(await poll(first.id), { status: 'pending' });
    assert.equal((await decide({ ...first, code: 'wrong' })).status, 400);
    assert.equal((await decide(first, 'org', challengeFor('substituted'))).status, 403);
    assert.equal((await decide(first, 'not-a-member')).status, 403);
    assert.equal((await decide(first)).status, 200);
    assert.equal(
        (
            await serve(
                new Request(remote, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'exchange', id: first.id, verifier: challengeFor('other-device') }),
                }),
            )
        ).status,
        403,
    );
    assert.deepEqual(await poll(first.id), { status: 'connected' });
    await assert.rejects(poll(first.id), /EXPIRED/);
    const binding = await devices.binding(local);
    assert.ok(binding);
    const status = await readConnection(devices, local);
    assert.equal(status.target?.origin, remote);
    assert.doesNotMatch(JSON.stringify(status), /token|credential|verifier|dory_share_/i);
    const grant = await openShareCredential(binding);
    assert.equal((await devices.authenticate(tokenHash(grant.token)))?.userId, hosted.userId);
    await assert.rejects(openShareCredential({ ...binding, origin: cloudShareOrigin() }), /RECONNECT/);
    await assert.rejects(openShareCredential({ ...binding, remoteOrganizationId: 'other' }), /RECONNECT/);
    await assert.rejects(openShareCredential({ ...binding, userId: 'local2' }), /RECONNECT/);

    const key = { ...local, operationId };
    await devices.beginUpload({
        ...key,
        bindingId: binding.id,
        digest: 'orders',
        title: 'Orders',
        kind: 'link',
        documentId: 'doc',
        revision: 1,
        expiresAt: new Date(Date.now() + 86_400_000),
    });
    // Lost upload reply, then archive and switch to another service before retry.
    await db.execute(sql`UPDATE work_documents SET archived_at=now() WHERE id='doc'`);
    const cloud = await begin();
    assert.equal((await decide(cloud)).status, 200);
    await poll(cloud.id);
    assert.equal((await devices.binding(local))?.origin, cloudShareOrigin());
    for (const [scenario, reason] of [
        ['offline', 'UNAVAILABLE'],
        ['missing', 'UNCONFIRMED'],
        ['mismatch', 'UNCONFIRMED'],
        ['unauthorized', 'RECONNECT'],
    ] as const) {
        mode = scenario;
        await devices.wakeRevocations(local);
        await retryShareRevocations(new PostgresReportSharesRepository(db).devices);
        const task = await devices.task(key);
        assert.equal(task?.error, reason);
        assert.equal(task?.state, 'revoking');
        assert.ok(task.retryAt.getTime() > Date.now());
    }
    assert.equal((await readConnection(devices, local)).bindings.find(b => b.id === binding.id)?.needsAuth, true);
    const wrong = await begin(undefined, binding.id);
    assert.equal((await decide(wrong, 'other')).status, 200);
    await assert.rejects(poll(wrong.id), /WRONG_ACCOUNT/);
    assert.equal((await devices.task(key))?.state, 'revoking');
    const reconnect = await begin(undefined, binding.id);
    assert.equal((await decide(reconnect)).status, 200);
    await poll(reconnect.id);
    mode = 'ok';
    await retryShareRevocations(devices);
    assert.equal((await devices.task(key))?.state, 'revoked');
    assert.equal((await reportShares.operation({ ...hosted, operationId, sourceKind: 'desktop_snapshot' }))?.state, 'revoked');
    assert.equal(await devices.confirmUpload({ ...key, shareId: 'late', expiresAt: new Date() }), null);
    assert.deepEqual(deletes, Array(5).fill(remote));
    assert.deepEqual(violations, []);
    const current = await devices.binding(local);
    assert.ok(current);
    assert.equal(current.id, binding.id);
    assert.equal(await devices.authenticate(tokenHash(grant.token)), null);
    const renewed = await openShareCredential(current);
    await updateConnection(devices, local, 'desktop-session', { action: 'disconnect', bindingId: binding.id });
    assert.equal(await devices.authenticate(tokenHash(renewed.token)), null);
    assert.equal((await devices.binding({ ...local, id: binding.id }))?.credentialEncrypted, null);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { encrypt } from '@dory/web-utils/crypto';
import { DriveGrantRevoked, readDriveSnapshot } from '../../lib/server/google-drive';

test('Drive exports Docs as Markdown, pages through nested folders and rejects incomplete scans and revoked grants', async t => {
    process.env.GOOGLE_DRIVE_CLIENT_ID = 'test';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'test';
    process.env.GOOGLE_DRIVE_REDIRECT_URI = 'http://localhost/api/knowledge/connectors/drive/callback';
    process.env.DS_SECRET_KEY = randomBytes(32).toString('base64');
    const encrypted = await encrypt('test-refresh');
    let failure = '';
    const folder = { mimeType: 'application/vnd.google-apps.folder', id: 'start', name: 'Team' };
    t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
        const url = new URL(input);
        if (url.hostname === 'oauth2.googleapis.com') {
            assert.equal(new URLSearchParams(String(init.body)).get('refresh_token'), 'test-refresh');
            if (failure === 'revoked') return Response.json({ error: 'invalid_grant' }, { status: 400 });
            return Response.json({ access_token: 'test-access' });
        }
        assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-access');
        if (url.pathname.endsWith('/start')) return Response.json(folder);
        if (url.pathname.endsWith('/doc/export')) {
            assert.equal(url.searchParams.get('mimeType'), 'text/markdown');
            return new Response('# Title');
        }
        if (url.pathname.endsWith('/md')) return new Response('notes');
        if (url.searchParams.get('pageToken')) return Response.json({ files: [{ id: 'md', name: 'guide.md', mimeType: 'text/plain' }] });
        if (url.searchParams.get('q')?.includes("'sub'"))
            return Response.json({ incompleteSearch: failure === 'partial', files: [{ id: 'doc', name: 'Title', mimeType: 'application/vnd.google-apps.document' }] });
        return Response.json({ files: [{ ...folder, id: 'sub', name: 'Team notes' }], nextPageToken: 'next' });
    });
    const { files } = await readDriveSnapshot(encrypted, 'start');
    assert.equal(files.length, 2);
    assert.deepEqual(files.find(f => f.path === 'doc')?.folderTrail, [{ id: 'sub', name: 'Team notes' }]);
    assert.equal(files.find(f => f.path === 'doc')?.contentText, '# Title');
    assert.equal(files.find(f => f.path === 'doc')?.sourceUrl, 'https://docs.google.com/document/d/doc/edit');
    failure = 'partial';
    await assert.rejects(readDriveSnapshot(encrypted, 'start'), /incomplete/);
    failure = 'revoked';
    await assert.rejects(readDriveSnapshot(encrypted, 'start'), DriveGrantRevoked);
});

test('OAuth binds the grant to the user and model, verifies PKCE and queues a first and hourly scan', async t => {
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    const { eq } = await import('drizzle-orm');
    const { createHash } = await import('node:crypto');
    const { decrypt } = await import('@dory/web-utils/crypto');
    const { PostgresKnowledgeRepository } = await import('@dory/database/postgres/impl/knowledge');
    const { knowledgeModels, knowledgeConnectors } = await import('@dory/database/postgres/schemas');
    const { beginDriveAuthorization, finishDriveAuthorization, resumeDriveAuthorization, drivePickerAccess } = await import('../../lib/server/google-drive');
    const client = new PGlite();
    try {
        const database = drizzle(client);
        await migrate(database, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
        const owner = { organizationId: 'org', knowledgeModelId: 'model', userId: 'owner', browserId: 'browser' };
        const knowledge = new PostgresKnowledgeRepository();
        await knowledge.init(database as unknown as import('@dory/shared').PostgresDBClient);
        await database.insert(knowledgeModels).values({ id: 'model', name: 'Drive', organizationId: 'org' });
        process.env.GOOGLE_DRIVE_CLIENT_ID = 'test-client';
        process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'test-secret';
        process.env.GOOGLE_DRIVE_REDIRECT_URI = 'http://localhost/api/knowledge/connectors/drive/callback';
        process.env.DS_SECRET_KEY = Buffer.alloc(32, 1).toString('base64');
        assert.equal(await resumeDriveAuthorization({ knowledge }, owner), null);
        let refresh: 'ok' | 'offline' | 'revoked' = 'ok';
        const flow = await beginDriveAuthorization({ knowledge }, owner);
        let params = new URL(flow.url).searchParams;
        assert.equal(params.get('scope'), 'https://www.googleapis.com/auth/drive.readonly');
        const state = params.get('state')!;
        assert.notEqual(flow.id, state);
        t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
            assert.equal(url, 'https://oauth2.googleapis.com/token');
            const form = new URLSearchParams(String(init.body));
            assert.equal(form.get('client_id'), 'test-client');
            assert.equal(form.get('client_secret'), 'test-secret');
            if (form.get('grant_type') === 'refresh_token') {
                assert.equal(form.get('refresh_token'), 'sample-refresh');
                if (refresh === 'offline') throw new TypeError('offline');
                if (refresh === 'revoked') return Response.json({ error: 'invalid_grant' }, { status: 400 });
                return Response.json({ access_token: 'reused-access' });
            }
            assert.equal(form.get('redirect_uri'), params.get('redirect_uri'));
            assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), params.get('code_challenge'));
            return Response.json({ access_token: 'sample-access', refresh_token: 'sample-refresh' });
        });
        await finishDriveAuthorization({ knowledge }, state, 'sample-code');
        await assert.rejects(finishDriveAuthorization({ knowledge }, state, 'sample-code'));
        const session = await knowledge.getDriveAuthorization({ ...owner, id: flow.id });
        assert.equal(await decrypt(session.refreshTokenEncrypted!), 'sample-refresh');
        const connector = await knowledge.connectDriveFolder({ ...owner, id: flow.id, folderId: 'remote-root', name: 'Team' });
        const first = await knowledge.claimConnectorSyncJob();
        assert.equal(first?.connectorId, connector.id);
        await knowledge.applyConnectorSnapshot({ connectorId: connector.id, jobId: first!.id, leaseToken: first!.leaseToken!, files: [] });
        await knowledge.finishConnectorSyncJob({ connectorId: connector.id, jobId: first!.id, leaseToken: first!.leaseToken! });
        await knowledge.queueDueConnectors('drive');
        assert.equal(await knowledge.claimConnectorSyncJob(), null);
        await database
            .update(knowledgeConnectors)
            .set({ nextSyncAt: new Date(0) })
            .where(eq(knowledgeConnectors.id, connector.id));
        await knowledge.queueDueConnectors('drive');
        assert.equal((await knowledge.claimConnectorSyncJob())?.connectorId, connector.id);
        const cancelled = await beginDriveAuthorization({ knowledge }, owner);
        await assert.rejects(finishDriveAuthorization({ knowledge }, new URL(cancelled.url).searchParams.get('state')!, null));
        assert.equal((await knowledge.getDriveAuthorization({ ...owner, id: cancelled.id })).refreshTokenEncrypted, null);
        await database.insert(knowledgeModels).values([
            { id: 'other-model', name: 'Second', organizationId: 'org' },
            { id: 'elsewhere', name: 'Third', organizationId: 'other' },
        ]);
        assert.equal(await resumeDriveAuthorization({ knowledge }, { ...owner, organizationId: 'other', knowledgeModelId: 'elsewhere' }), null);
        assert.equal(await resumeDriveAuthorization({ knowledge }, { ...owner, userId: 'other' }), null);
        assert.equal(await resumeDriveAuthorization({ knowledge }, { ...owner, browserId: 'other-browser' }), null);
        const secondOwner = { ...owner, knowledgeModelId: 'other-model' };
        const resumed = await resumeDriveAuthorization({ knowledge }, secondOwner);
        assert.ok(resumed);
        const picker = { ...secondOwner, id: resumed };
        await assert.rejects(knowledge.getDriveAuthorization({ ...picker, knowledgeModelId: 'model' }));
        refresh = 'offline';
        await assert.rejects(drivePickerAccess({ knowledge }, picker), /offline/);
        refresh = 'ok';
        assert.equal(await drivePickerAccess({ knowledge }, picker), 'reused-access');
        const second = await knowledge.connectDriveFolder({ ...picker, folderId: 'second-folder', name: 'Reports' });
        assert.notEqual(second.id, connector.id);
        assert.equal((await knowledge.getConnectorById(connector.id)).driveFolderId, 'remote-root');
        await assert.rejects(knowledge.getDriveAuthorization(picker));
        const third = await resumeDriveAuthorization({ knowledge }, owner);
        assert.ok(third);
        refresh = 'revoked';
        await assert.rejects(drivePickerAccess({ knowledge }, { ...owner, id: third }), DriveGrantRevoked);
        assert.equal(await resumeDriveAuthorization({ knowledge }, owner), null);

        // A still-open picker from before the migration can remember its verified grant.
        const legacy = await beginDriveAuthorization({ knowledge }, { ...owner, browserId: undefined });
        params = new URL(legacy.url).searchParams;
        await finishDriveAuthorization({ knowledge }, params.get('state')!, 'legacy-code');
        refresh = 'ok';
        await drivePickerAccess({ knowledge }, { ...owner, id: legacy.id }, async () => owner.browserId);
        assert.ok(await resumeDriveAuthorization({ knowledge }, owner));
        await knowledge.forgetRevokedDriveGrant(await knowledge.getDriveAuthorization({ ...owner, id: third }));
        assert.ok(await resumeDriveAuthorization({ knowledge }, owner), 'A stale token failure must preserve the replacement grant');
    } finally {
        await client.close();
    }
});

test('Drive follows a selected document moved inside the root and never reads excluded content', async t => {
    process.env.GOOGLE_DRIVE_CLIENT_ID = 'test';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'test';
    process.env.GOOGLE_DRIVE_REDIRECT_URI = 'http://localhost/api/knowledge/connectors/drive/callback';
    process.env.DS_SECRET_KEY = randomBytes(32).toString('base64');
    const encrypted = await encrypt('test-refresh');
    const folder = (id: string, parent: string) => ({ id, name: id, mimeType: 'application/vnd.google-apps.folder', parents: [parent] });
    const root = folder('start', 'outside');
    const a = folder('a', 'start');
    const b = folder('b', 'start');
    const doc = { id: 'doc', name: 'notes.md', mimeType: 'text/markdown', parents: ['b'] };
    const unrelated = { ...doc, id: 'other' };
    const reads: string[] = [];
    t.mock.method(globalThis, 'fetch', async (input: string) => {
        const url = new URL(input);
        if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access' });
        const id = url.pathname.split('/').pop();
        if (url.searchParams.get('alt') === 'media') {
            reads.push(id!);
            return new Response('notes');
        }
        if (id === 'files') {
            const parent = url.searchParams.get('q')?.split("'")[1];
            if (parent === 'a') assert.fail('Excluded subtree was listed');
            return Response.json({ files: parent === 'start' ? [a, b] : [doc, unrelated] });
        }
        return Response.json([a, b, root, doc].find(item => item.id === id) ?? folder('outside', ''));
    });
    const selection = [{ id: 'doc', kind: 'file' as const, include: true, ancestors: ['', 'a'] }];
    const snapshot = await readDriveSnapshot(encrypted, 'start', selection);
    assert.deepEqual(reads, ['doc']);
    assert.deepEqual(snapshot.files[0].folderTrail, [{ id: 'b', name: 'b' }]);
    doc.parents = [];
    const movedOutside = await readDriveSnapshot(encrypted, 'start', selection);
    assert.deepEqual(movedOutside.files, []);
    assert.deepEqual(reads, ['doc']);
});

test('Drive checks the current deployment before opening a browser and keeps desktop credentials separate from Web', async t => {
    const { createHash } = await import('node:crypto');
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    const { PostgresKnowledgeRepository } = await import('@dory/database/postgres/impl/knowledge');
    const { knowledgeModels } = await import('@dory/database/postgres/schemas');
    const { beginDriveAuthorization, finishDriveAuthorization, resumeDriveAuthorization, drivePickerAccess } = await import('../../lib/server/google-drive');
    const callback = '/api/knowledge/connectors/drive/callback';
    const env = {
        DORY_RUNTIME: 'web',
        GOOGLE_DRIVE_CLIENT_ID: 'web-id',
        GOOGLE_DRIVE_CLIENT_SECRET: 'web-only',
        GOOGLE_DRIVE_REDIRECT_URI: 'https://docs.example.test' + callback,
        GOOGLE_DRIVE_DESKTOP_CLIENT_ID: '',
        GOOGLE_DRIVE_DESKTOP_CLIENT_SECRET: '',
        PORT: '46789',
        DS_SECRET_KEY: randomBytes(32).toString('base64'),
    };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    const client = new PGlite();
    t.after(async () => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await client.close();
    });
    Object.assign(process.env, env);
    const knowledge = new PostgresKnowledgeRepository();
    const owner = { organizationId: 'org', knowledgeModelId: 'model', userId: 'owner' };
    const check = () => resumeDriveAuthorization({ knowledge }, { ...owner, browserId: null });
    assert.equal(await check(), null);
    for (const invalid of ['invalid', 'http://docs.example.test' + callback, 'https://docs.example.test/wrong', 'https://user@docs.example.test' + callback]) {
        process.env.GOOGLE_DRIVE_REDIRECT_URI = invalid;
        await assert.rejects(check(), /callback URL is invalid/);
    }
    process.env.GOOGLE_DRIVE_REDIRECT_URI = env.GOOGLE_DRIVE_REDIRECT_URI;
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = '';
    await assert.rejects(check(), /web OAuth client/);
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = env.GOOGLE_DRIVE_CLIENT_SECRET;
    process.env.DORY_RUNTIME = 'desktop';
    await assert.rejects(check(), /desktop OAuth client/);
    await assert.rejects(beginDriveAuthorization({ knowledge }, owner), /desktop OAuth client/);
    process.env.GOOGLE_DRIVE_DESKTOP_CLIENT_ID = 'desktop-id';
    process.env.DS_SECRET_KEY = '';
    await assert.rejects(check(), /DS_SECRET_KEY/);
    process.env.DS_SECRET_KEY = env.DS_SECRET_KEY;

    const database = drizzle(client);
    await migrate(database, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    await knowledge.init(database as unknown as import('@dory/shared').PostgresDBClient);
    await database.insert(knowledgeModels).values({ id: 'model', name: 'Drive', organizationId: 'org' });
    const flow = await beginDriveAuthorization({ knowledge }, owner);
    const { origin, searchParams } = new URL(flow.url);
    assert.equal(origin, 'https://accounts.google.com');
    assert.equal(searchParams.get('client_id'), 'desktop-id');
    assert.equal(searchParams.get('redirect_uri'), 'http://127.0.0.1:46789' + callback);
    assert.equal(searchParams.get('code_challenge_method'), 'S256');
    assert.equal(searchParams.has('client_secret'), false);
    let installedAppParameter: string | null = null;
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
        assert.equal(url, 'https://oauth2.googleapis.com/token');
        const body = new URLSearchParams(String(init.body));
        assert.equal(body.get('client_id'), 'desktop-id');
        assert.equal(body.get('client_secret'), installedAppParameter);
        if (body.has('code')) {
            assert.equal(body.get('redirect_uri'), searchParams.get('redirect_uri'));
            assert.equal(createHash('sha256').update(body.get('code_verifier')!).digest('base64url'), searchParams.get('code_challenge'));
            return Response.json({ access_token: 'first', refresh_token: 'desktop-refresh' });
        }
        assert.equal(body.get('refresh_token'), 'desktop-refresh');
        return Response.json({ access_token: 'refreshed' });
    });
    await finishDriveAuthorization({ knowledge }, searchParams.get('state')!, 'once');
    const picker = { ...owner, id: flow.id };
    assert.equal(await drivePickerAccess({ knowledge }, picker), 'refreshed');
    installedAppParameter = 'desktop-only';
    process.env.GOOGLE_DRIVE_DESKTOP_CLIENT_SECRET = installedAppParameter;
    assert.equal(await drivePickerAccess({ knowledge }, picker), 'refreshed');
});

import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { PostgresDBClient } from '@dory/shared';
import { PostgresKnowledgeRepository } from '@dory/database/postgres/impl/knowledge';
import { connections, knowledgeModels, knowledgeGitHubGrants, knowledgeSources } from '@dory/database/postgres/schemas';
import { encrypt } from '@dory/web-utils/crypto';
import { parseDoryDeepLink } from '../../../electron/main/deep-link';
import { assertGitHubSession } from '../../lib/actions/server/domains/knowledge/github-session';
import { authorizeDesktopInstallation, desktopReturnLink, exchangeDesktopGitHub, pkceChallenge, startDesktopBrowser } from '../../lib/server/github-desktop-broker';
import { desktopBrokerStatus, desktopInstallationUrl, finishDesktopGitHub, pickerAccess, connectorAccess, reconnectDesktopGitHub } from '../../lib/server/github-desktop';
import { verifyGitHubConnectorState } from '../../lib/server/github-app';
import { listGitHubRepositories, readGitHubConnectorSnapshot } from '../../lib/server/github-connector';

test('desktop GitHub uses the configured cloud origin and never falls back on a failed or unconfigured service', async t => {
    const env = {
        DORY_RUNTIME: 'desktop',
        DORY_DISTRIBUTION: 'stable',
        DORY_PROTOCOL_SCHEME: '',
        DORY_GITHUB_BROKER_URL: '',
        DORY_CLOUD_API_URL: '',
        NEXT_PUBLIC_DORY_CLOUD_API_URL: '',
        DORY_AI_CLOUD_URL: '',
        BETTER_AUTH_SECRET: 'test-secret',
    };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    t.after(() => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    const scope = { userId: 'user', organizationId: 'org', knowledgeModelId: 'docs' };
    const install = () => new URL(desktopInstallationUrl(scope));
    assert.equal(install().origin, 'https://app.getdory.dev');
    assert.equal(install().searchParams.get('scheme'), 'dory');
    const probes: string[] = [];
    t.mock.method(globalThis, 'fetch', async (input: URL, init: RequestInit) => {
        probes.push(input.href);
        assert.equal(init.redirect, 'error');
        if (probes.length === 2) throw new Error('network unavailable');
        return Response.json({ configured: probes.length === 3 });
    });
    assert.equal(await desktopBrokerStatus(), 'not_configured');
    assert.equal(await desktopBrokerStatus(), 'unreachable');
    process.env.DORY_CLOUD_API_URL = 'https://beta-app.getdory.dev/api/';
    process.env.DORY_DISTRIBUTION = 'beta';
    assert.equal(install().searchParams.get('scheme'), 'dory-beta');
    assert.equal(install().origin, 'https://beta-app.getdory.dev');
    assert.equal(await desktopBrokerStatus(), 'available');
    assert.deepEqual(probes, [
        'https://app.getdory.dev/api/knowledge/connectors/github/desktop?capabilities=1',
        'https://app.getdory.dev/api/knowledge/connectors/github/desktop?capabilities=1',
        'https://beta-app.getdory.dev/api/knowledge/connectors/github/desktop?capabilities=1',
    ]);
    process.env.DORY_GITHUB_BROKER_URL = 'https://custom.example.org';
    assert.equal(install().origin, 'https://custom.example.org');
    process.env.DORY_GITHUB_BROKER_URL = 'http://insecure.example.org';
    assert.throws(install, /secure cloud/);
    assert.equal(await desktopBrokerStatus(), 'unreachable');
    assert.equal(probes.length, 3);
});

test('desktop GitHub handoff binds browser, PKCE, workspace and one-time picker, then syncs using the user grant', async t => {
    const local = new PGlite();
    const db = drizzle(local);
    const knowledge = new PostgresKnowledgeRepository();
    const services = { knowledge };
    const scope = { organizationId: 'acme', knowledgeModelId: 'docs', userId: 'reader' };
    const cloud = 'https://beta.example.test';
    const env = {
        DORY_RUNTIME: 'desktop',
        DORY_DISTRIBUTION: 'beta',
        DORY_GITHUB_BROKER_URL: cloud,
        BETTER_AUTH_SECRET: 'local-test-secret',
        DS_SECRET_KEY: randomBytes(32).toString('base64'),
        GITHUB_APP_CLIENT_ID: 'test-app',
        GITHUB_APP_CLIENT_SECRET: 'cloud-only',
        GITHUB_APP_SLUG: 'demo',
    };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    t.after(async () => {
        await local.close();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../../../packages/database/src/pglite/migrations/', import.meta.url)) });
    await knowledge.init(db as unknown as PostgresDBClient);
    await db.insert(knowledgeModels).values({ id: scope.knowledgeModelId, organizationId: scope.organizationId, name: 'Docs' });
    await db.insert(connections).values({ id: 'data', organizationId: scope.organizationId, type: 'sqlite', engine: 'sqlite', name: 'Local' });

    const start = new Request(desktopInstallationUrl(scope, 'http://127.0.0.1:5011/acme/knowledge/docs'));
    process.env.DS_SECRET_KEY = Buffer.from(env.DS_SECRET_KEY, 'base64').toString('base64url');
    process.env.DORY_RUNTIME = 'web';
    const install = await startDesktopBrowser(start);
    const cookie = install.headers.get('set-cookie')!.split(';')[0];
    const installState = new URL(install.headers.get('location')!).searchParams.get('state')!;
    const setup = new URL('/api/knowledge/connectors/github/setup', cloud);
    setup.search = new URLSearchParams({ state: installState, installation_id: '37' }).toString();
    await assert.rejects(authorizeDesktopInstallation(new Request(setup)), /original browser/);
    const github = new URL((await authorizeDesktopInstallation(new Request(setup, { headers: { cookie } }))).headers.get('location')!);
    assert.equal(github.origin, 'https://github.com');
    assert.equal(github.searchParams.get('code_challenge_method'), 'S256');
    const callback = new URL(github.searchParams.get('redirect_uri')!);
    callback.search = new URLSearchParams({ code: 'one-use-code', state: github.searchParams.get('state')! }).toString();
    const deepLink = await desktopReturnLink(new Request(callback, { headers: { cookie } }));
    const delivery = parseDoryDeepLink(deepLink, 'dory-beta');
    assert.ok(delivery?.type === 'open');
    const finish = new Request(new URL(delivery.path, 'http://127.0.0.1:5011'));
    const unauthorized = new Request(callback.origin + callback.pathname, {
        method: 'POST',
        body: JSON.stringify({ type: 'exchange', code: 'one-use-code', state: callback.searchParams.get('state'), verifier: randomBytes(32).toString('base64url') }),
    });
    await assert.rejects(exchangeDesktopGitHub(unauthorized), /proof of possession/);

    let exchanges = 0;
    let refreshes = 0;
    let canReadRepository = true;
    t.mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit = {}) => {
        const url = new URL(input);
        if (url.origin === cloud) {
            assert.equal(init.method, 'POST');
            process.env.DORY_RUNTIME = 'web';
            try {
                return Response.json(await exchangeDesktopGitHub(new Request(url, init)));
            } finally {
                process.env.DORY_RUNTIME = 'desktop';
            }
        }
        if (url.origin === 'https://github.com') {
            const body = init.body as URLSearchParams;
            assert.equal(body.get('client_secret'), 'cloud-only');
            if (body.has('refresh_token')) {
                assert.equal(body.get('refresh_token'), 'refresh-once');
                refreshes++;
                return Response.json({ access_token: 'new-user-token', expires_in: 28800, refresh_token: 'next-refresh' });
            }
            assert.equal(pkceChallenge(body.get('code_verifier')!), github.searchParams.get('code_challenge'));
            assert.equal(body.get('code'), 'one-use-code');
            assert.equal(++exchanges, 1);
            return Response.json({ access_token: 'user-token', expires_in: 90, refresh_token: 'refresh-once' });
        }
        assert.equal(url.origin, 'https://api.github.com');
        const auth = new Headers(init.headers).get('authorization');
        if (url.pathname === '/user/installations/37/repositories') {
            assert.ok(['Bearer user-token', 'Bearer new-user-token'].includes(auth!));
            return Response.json({ repositories: canReadRepository ? [{ id: 42, full_name: 'acme/docs', default_branch: 'main', private: true }] : [] });
        }
        assert.equal(auth, 'Bearer new-user-token');
        if (url.pathname.endsWith('/git/trees/main'))
            return Response.json({ sha: 'head', truncated: false, tree: [{ path: 'README.md', type: 'blob', mode: '100644', sha: 'abc' }] });
        assert.ok(url.pathname.endsWith('/git/blobs/abc'));
        return Response.json({ encoding: 'base64', content: Buffer.from('Example').toString('base64') });
    });

    process.env.DS_SECRET_KEY = env.DS_SECRET_KEY;
    process.env.DORY_RUNTIME = 'desktop';
    process.env.DORY_GITHUB_BROKER_URL = 'https://other.example.test';
    await assert.rejects(finishDesktopGitHub(services, finish, scope), /Invalid desktop/);
    process.env.DORY_GITHUB_BROKER_URL = cloud;
    await assert.rejects(finishDesktopGitHub(services, finish, { ...scope, userId: 'other' }), /Invalid desktop/);
    const back = await finishDesktopGitHub(services, finish, scope);
    assert.equal(back.pathname, '/acme/knowledge/docs');
    assert.equal(back.searchParams.get('tab'), 'sources');
    assert.equal(back.searchParams.get('githubInstallationId'), '37');
    const state = verifyGitHubConnectorState(back.searchParams.get('githubConnectionState')!);
    const access = await pickerAccess(services, state);
    assert.equal((await listGitHubRepositories('37', access))[0].fullName, 'acme/docs');
    const params = {
        ...scope,
        installationId: '37',
        desktopGrantId: state.desktopGrantId,
        repositoryId: '42',
        repositoryFullName: 'acme/docs',
        defaultBranch: 'main',
        rootPath: '',
        createdBy: scope.userId,
    };
    await assert.rejects(knowledge.createConnector({ ...params, createdBy: 'other' }), /authorization expired/);
    const connector = await knowledge.createConnector(params);
    await assert.rejects(pickerAccess(services, state), /authorization expired/);
    process.env.DORY_GITHUB_BROKER_URL = 'https://other.example.test';
    await assert.rejects(connectorAccess(services, connector), /Reconnect/);
    assert.equal(refreshes, 0);
    process.env.DORY_GITHUB_BROKER_URL = cloud;
    const options = await connectorAccess(services, connector);
    const snapshot = await readGitHubConnectorSnapshot(connector, options);
    assert.equal(snapshot.files[0].contentText, 'Example');
    await connectorAccess(services, connector);
    assert.equal(refreshes, 1);
    canReadRepository = false;
    await assert.rejects(connectorAccess(services, connector), /no longer available/);
    const rows = await db.select().from(knowledgeGitHubGrants);
    assert.doesNotMatch(JSON.stringify(rows), /user-token|refresh-once|next-refresh/);
    await knowledge.deleteConnector({ organizationId: scope.organizationId, connectorId: connector.id });
    assert.equal((await db.select().from(knowledgeGitHubGrants)).length, 0);
});

test('desktop reauthorization keeps the connector, selection and existing documents while replacing the grant atomically', async t => {
    const local = new PGlite();
    const db = drizzle(local);
    const knowledge = new PostgresKnowledgeRepository();
    const services = { knowledge };
    const scope = { organizationId: 'acme', knowledgeModelId: 'docs', userId: 'reader' };
    const cloud = 'https://prod.example.test';
    const env = { DORY_RUNTIME: 'desktop', DORY_GITHUB_BROKER_URL: cloud, BETTER_AUTH_SECRET: 'test-secret', DS_SECRET_KEY: randomBytes(32).toString('base64') };
    const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
    Object.assign(process.env, env);
    t.after(async () => {
        await local.close();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    await migrate(db, { migrationsFolder: fileURLToPath(new URL('../../../../packages/database/src/pglite/migrations/', import.meta.url)) });
    await knowledge.init(db as unknown as PostgresDBClient);
    await db.insert(knowledgeModels).values({ id: scope.knowledgeModelId, organizationId: scope.organizationId, name: 'Docs' });
    await knowledge.githubGrants.storePicker({
        id: 'legacy',
        knowledgeModelId: scope.knowledgeModelId,
        userId: scope.userId,
        installationId: '37',
        tokensEncrypted: await encrypt(JSON.stringify({ token: 'old', refresh: 'beta-refresh', expiresAt: 1 })),
        pickerExpiresAt: new Date(Date.now() + 60_000),
    });
    const connector = await knowledge.createConnector({
        ...scope,
        desktopGrantId: 'legacy',
        installationId: '37',
        repositoryId: '42',
        repositoryFullName: 'acme/docs',
        defaultBranch: 'main',
        rootPath: 'docs',
        syncSelection: [{ id: 'README.md', include: true, kind: 'file', ancestors: [''] }],
        createdBy: scope.userId,
    });
    const job = await knowledge.claimConnectorSyncJob();
    assert.ok(job);
    await knowledge.applyConnectorSnapshot({
        connectorId: connector.id,
        jobId: job.id,
        leaseToken: job.leaseToken!,
        configRevision: job.configRevision,
        commitSha: 'head',
        files: [{ path: 'docs/README.md', sha: 'abc', contentText: 'Previously synced text', sourceUrl: 'https://github.com/acme/docs/blob/main/docs/README.md' }],
    });
    const [before] = await db.select().from(knowledgeSources);
    assert.ok(before);
    let repositoryId = 99;
    let revoked = false;
    let exchanges = 0;
    t.mock.method(globalThis, 'fetch', async (input: URL | string, init: RequestInit = {}) => {
        const url = new URL(input);
        if (url.origin === cloud) {
            assert.equal(JSON.parse(String(init.body)).type, 'exchange');
            assert.equal(++exchanges, 1);
            return Response.json({ installationId: '38', tokens: { token: 'new', refresh: 'prod-refresh', expiresAt: Date.now() + 300_000 } });
        }
        assert.equal(url.origin, 'https://api.github.com');
        assert.equal(new Headers(init.headers).get('authorization'), 'Bearer new');
        if (url.pathname === '/user/installations/38/repositories')
            return Response.json({ repositories: [{ id: repositoryId, full_name: 'acme/docs', default_branch: 'main', private: true }] });
        assert.equal(url.pathname, '/repos/acme/docs/git/trees/main');
        return Response.json({ sha: 'head', truncated: false, tree: revoked ? [] : [{ path: 'docs', type: 'tree' }] });
    });
    await assert.rejects(connectorAccess(services, connector), /Reconnect/);
    assert.equal(exchanges, 0);
    const desktopReconnect = { connectorId: connector.id, revision: connector.configRevision };
    const start = new URL(desktopInstallationUrl({ ...scope, desktopReconnect }));
    const finish = new Request('http://127.0.0.1/finish?' + new URLSearchParams({ ticket: start.searchParams.get('ticket')!, code: 'code', state: 'state' }));
    const back = await finishDesktopGitHub(services, finish, scope);
    const state = verifyGitHubConnectorState(back.searchParams.get('githubConnectionState')!);
    assert.deepEqual(state.desktopReconnect, desktopReconnect);
    const input = { knowledgeModelId: scope.knowledgeModelId, installationId: '38', connectionState: back.searchParams.get('githubConnectionState')! };
    assert.deepEqual(assertGitHubSession(scope, input, 'reconnect'), state);
    assert.throws(() => assertGitHubSession(scope, input), /current workspace/);
    assert.throws(() => assertGitHubSession(scope, { ...input, installationId: '37' }, 'reconnect'), /current workspace/);
    assert.throws(() => assertGitHubSession({ ...scope, organizationId: 'other' }, input, 'reconnect'), /current workspace/);
    await assert.rejects(reconnectDesktopGitHub(services, { ...state, userId: 'other' }), /selection changed/);
    await assert.rejects(reconnectDesktopGitHub(services, state), /not available/);
    repositoryId = 42;
    revoked = true;
    await assert.rejects(reconnectDesktopGitHub(services, state), /directory is unavailable/);
    assert.equal((await knowledge.getConnectorById(connector.id)).installationId, '37');
    await assert.rejects(
        knowledge.githubGrants.reconnect({
            ...scope,
            ...desktopReconnect,
            grantId: 'missing',
            installationId: '38',
            repositoryId: '42',
            repositoryFullName: 'acme/docs',
            defaultBranch: 'main',
        }),
        /session expired/,
    );
    assert.equal((await knowledge.getConnectorById(connector.id)).installationId, '37');
    assert.equal((await db.select().from(knowledgeGitHubGrants)).find(grant => grant.connectorId === connector.id)?.id, 'legacy');
    revoked = false;
    const result = await reconnectDesktopGitHub(services, state);
    assert.equal(result.id, connector.id);
    const updated = await knowledge.getConnectorById(connector.id);
    assert.equal(updated.installationId, '38');
    assert.equal(updated.rootPath, 'docs');
    assert.deepEqual(updated.syncSelection, connector.syncSelection);
    assert.equal(updated.configRevision, connector.configRevision + 1);
    assert.deepEqual(await db.select().from(knowledgeSources), [before]);
    assert.equal((await knowledge.claimConnectorSyncJob())?.configRevision, updated.configRevision);
    await assert.rejects(reconnectDesktopGitHub(services, state), /selection changed/);
    await assert.rejects(pickerAccess(services, state), /authorization expired/);
    assert.ok(await connectorAccess(services, updated));
    const grants = await db.select().from(knowledgeGitHubGrants);
    assert.equal(grants.length, 1);
    assert.equal(grants[0].connectorId, connector.id);
    assert.doesNotMatch(JSON.stringify(grants), /prod-refresh/);
});

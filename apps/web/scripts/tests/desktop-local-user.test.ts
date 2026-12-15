import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { serializeSignedCookie } from 'better-call';
import { NextRequest } from 'next/server';

const require = createRequire(import.meta.url);
const serverOnly = require.resolve('server-only');
require.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {} } as NodeJS.Module;

const directory = await mkdtemp(join(tmpdir(), 'dory-local-user-'));
const origin = 'http://127.0.0.1:3232';
const cloud = 'https://example.test';
const secret = randomBytes(32).toString('base64');
Object.assign(process.env, {
    DORY_RUNTIME: 'desktop',
    DORY_DESKTOP_USER_DATA_PATH: directory,
    DORY_CLOUD_API_URL: cloud,
    DORY_ELECTRON_ORIGIN: origin,
    DB_TYPE: 'pglite',
    PGLITE_DB_PATH: join(directory, 'data'),
    POSTGRES_MIGRATIONS_DIR: fileURLToPath(new URL('../../../../packages/database/src/pglite/migrations/', import.meta.url)),
    BETTER_AUTH_SECRET: secret,
    DS_SECRET_KEY: randomBytes(32).toString('base64'),
    DORY_INIT_USER_EMAIL: '',
    BETTER_AUTH_API_KEY: '',
});

const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
after(async () => {
    await resetPgliteClient();
    await rm(directory, { recursive: true, force: true });
});
const { createAuthProxyHeaders, proxyAuthRequest } = await import('../../lib/auth/auth-proxy.desktop');
const { buildCloudForwardHeaders } = await import('../../lib/ai/execution/cloud-route-proxy');
const { hasDesktopAnonymousRecovery } = await import('../../lib/auth/anonymous-recovery');
const { hasDesktopDeviceSession } = await import('../../lib/auth/desktop-auth-cookies');
const { getDesktopGuestSession } = await import('../../lib/auth/desktop-guest-session');
const { handleDesktopAuthRequest } = await import('../../lib/auth/desktop-auth-handler');
const { getActiveOrganizationIdFromSession } = await import('../../lib/auth/current-organization');
const auth = await import('../../app/api/auth/[...all]/route');
const bootstrap = await import('../../app/api/auth/anonymous/bootstrap/route');
const recover = await import('../../app/api/auth/anonymous/recover/route');

function post(pathname: string, cookie = '') {
    return new NextRequest(origin + pathname, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}' });
}

function cookieFrom(response: Response, name: string) {
    const cookie = response.headers.getSetCookie().find(value => value.startsWith(name + '='));
    assert.ok(cookie, 'Missing ' + name);
    return cookie.split(';')[0]!;
}

test('new desktop workspace starts offline, survives sign-out and recovers the same owner and workspace', async t => {
    const { migrateDB } = await import('@dory/database/postgres/migrate');
    await migrateDB();
    const network = t.mock.method(globalThis, 'fetch', async () => {
        throw new Error('offline');
    });
    const request = post('/api/auth/sign-in/anonymous');
    request.headers.set('x-dory-offline', '1');
    const signedIn = await auth.POST(request);
    assert.equal(signedIn.status, 200);
    const sessionCookie = cookieFrom(signedIn, 'better-auth.session_token');
    const user = (await signedIn.json()).user;
    assert.equal(user.name, 'Local User');
    assert.equal(user.isAnonymous, true);
    assert.ok(hasDesktopDeviceSession(new Headers({ cookie: sessionCookie })));

    const started = await bootstrap.POST(post('/api/auth/anonymous/bootstrap', sessionCookie));
    assert.equal(started.status, 200);
    const organization = await started.json();
    assert.equal(organization.organizationName, 'Local workspace');
    const recovery = cookieFrom(started, 'dory.local_recovery');
    for (const cookie of [sessionCookie, recovery, 'dory.anonymous_recovery=old']) {
        const duplicate = await auth.POST(post('/api/auth/sign-in/anonymous', cookie));
        assert.equal(duplicate.status, 409);
        assert.equal(duplicate.headers.get('set-cookie'), null);
    }
    const { checkLocalWorkspace } = await import('./local-user-workspace.fixture');
    await checkLocalWorkspace(organization.organizationId, user.id, post('/api/actions/execute', sessionCookie));
    assert.match(started.headers.get('set-cookie')!, /HttpOnly/);
    assert.ok(hasDesktopAnonymousRecovery(new Headers({ cookie: recovery })));
    assert.ok(!started.headers.get('set-cookie')!.includes('dory.anonymous_recovery='));

    // Older installations can have a session but no independent recovery cookie yet.
    const signedOut = await auth.POST(post('/api/auth/sign-out', sessionCookie));
    assert.equal(signedOut.status, 200);
    assert.equal(cookieFrom(signedOut, 'dory.local_recovery'), recovery);
    assert.equal(await getDesktopGuestSession(new Headers({ cookie: sessionCookie })), null);
    const expired = await auth.GET(new Request(origin + '/api/auth/get-session', { headers: { cookie: sessionCookie } }));
    assert.equal(await expired.json(), null);

    for (const cookie of [recovery + '; dory.anonymous_recovery=legacy-cloud', recovery.replace('dory.local_recovery=', 'dory.anonymous_recovery=')]) {
        const resumed = await recover.POST(post('/api/auth/anonymous/recover', cookie));
        assert.equal(resumed.status, 200);
        assert.equal(cookieFrom(resumed, 'dory.local_recovery'), recovery);
        const active = cookieFrom(resumed, 'better-auth.session_token');
        const session = await getDesktopGuestSession(new Headers({ cookie: active }));
        assert.equal(session?.user.id, user.id);
        assert.equal(getActiveOrganizationIdFromSession(session), organization.organizationId);
        assert.deepEqual(await (await bootstrap.POST(post('/api/auth/anonymous/bootstrap', active))).json(), organization);
    }
    const invalid = await recover.POST(post('/api/auth/anonymous/recover', recovery + 'invalid'));
    assert.equal(invalid.status, 401);
    assert.equal(invalid.headers.get('set-cookie'), null);
    assert.equal(network.mock.callCount(), 0);

    // An account switch replaces the session, but a subsequent local recovery
    // must still open this workspace using only the on-device credential.
    const resumed = await recover.POST(post('/api/auth/anonymous/recover', recovery));
    const local = cookieFrom(resumed, 'better-auth.session_token');
    network.mock.restore();
    t.mock.method(globalThis, 'fetch', async (_input: string, options: RequestInit) => {
        const headers = new Headers(options.headers);
        assert.equal(headers.get('cookie'), null);
        assert.equal(headers.get('referer'), null);
        return Response.json({ success: true }, { headers: { 'set-cookie': '__Secure-better-auth.session_token=cloud-session; Path=/; HttpOnly; Secure' } });
    });
    const login = post('/api/electron/auth/sign-in/email', local);
    login.headers.set('referer', origin + '/' + organization.organizationSlug + '/connections');
    const switched = await proxyAuthRequest(login);
    assert.equal(cookieFrom(switched, 'dory.local_recovery'), recovery);
    assert.equal(cookieFrom(switched, 'better-auth.session_token'), 'better-auth.session_token=cloud-session');
    const restored = await recover.POST(post('/api/auth/anonymous/recover', recovery));
    const original = await getDesktopGuestSession(new Headers({ cookie: cookieFrom(restored, 'better-auth.session_token') }));
    assert.equal(original?.user.id, user.id);
    assert.equal(getActiveOrganizationIdFromSession(original), organization.organizationId);
});

test('an unreachable authority leaves the request readable for local sign-in, but an explicit denial is respected', async t => {
    const request = post('/api/auth/sign-in/anonymous');
    const unreachable = t.mock.method(globalThis, 'fetch', async () => {
        throw new DOMException('Timed out', 'TimeoutError');
    });
    assert.equal(await handleDesktopAuthRequest(request), null);
    assert.equal(unreachable.mock.callCount(), 1);
    assert.deepEqual(await request.json(), {});
    unreachable.mock.restore();

    t.mock.method(globalThis, 'fetch', async () => Response.json({ message: 'Denied' }, { status: 403 }));
    const denied = await handleDesktopAuthRequest(post('/api/auth/sign-in/anonymous'));
    assert.equal(denied?.status, 403);
});

test('cloud auth and AI forward the active cloud session only, including when local recovery is available', async () => {
    const local = (await serializeSignedCookie('better-auth.session_token', 'device-token', secret)).split(';')[0];
    const recovery = 'dory.local_recovery=local; dory.anonymous_recovery=legacy';
    const device = post('/api/auth/sign-up/email', local + '; better-auth.session_data.0=cache; ' + recovery);
    assert.equal(createAuthProxyHeaders(device.headers, cloud).get('cookie'), null);
    assert.equal(buildCloudForwardHeaders(device, cloud).get('cookie'), null);
    assert.ok(buildCloudForwardHeaders(device, new URL(device.url).origin).get('cookie')?.includes('device-token'));
    assert.ok(device.headers.get('cookie')?.includes('local_recovery'));

    const online = post('/api/auth/get-session', 'better-auth.session_token=online; ' + recovery);
    for (const headers of [createAuthProxyHeaders(online.headers, cloud), buildCloudForwardHeaders(online, cloud)]) {
        assert.equal(headers.get('cookie'), 'better-auth.session_token=online; __Secure-better-auth.session_token=online');
    }
    for (const pathname of ['/api/auth/sign-up/email', '/api/electron/auth/sign-in/email', '/api/electron/auth/consume']) {
        assert.equal(createAuthProxyHeaders(online.headers, cloud, pathname).get('cookie'), null);
    }
});

test('cloud account actions and rejected recovery cannot clear either desktop recovery credential', async t => {
    t.mock.method(globalThis, 'fetch', async (url: string) => {
        const headers = new Headers();
        headers.append('set-cookie', 'dory.local_recovery=; Path=/; Max-Age=0');
        headers.append('set-cookie', 'dory.anonymous_recovery=; Path=/; Max-Age=0');
        return Response.json({}, { status: url.endsWith('/anonymous/recover') ? 401 : 200, headers });
    });
    for (const pathname of ['/api/auth/sign-up/email', '/api/electron/auth/sign-in/email', '/api/electron/auth/consume', '/api/auth/sign-out', '/api/auth/anonymous/recover']) {
        const response = await proxyAuthRequest(post(pathname));
        assert.ok(!response.headers.getSetCookie().some(cookie => cookie.includes('recovery=')));
    }
});

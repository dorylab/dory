import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { NextRequest } from 'next/server';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import type { LanguageModelV4 } from '@ai-sdk/provider';

const require = createRequire(import.meta.url);
const stub = require.resolve('server-only');
require.cache[stub] = { id: stub, filename: stub, loaded: true, exports: {} } as NodeJS.Module;
const directory = await mkdtemp(join(tmpdir(), 'guest-desktop-'));
const origin = 'http://127.0.0.1:30550';
const cloud = 'https://cloud.invalid';
Object.assign(process.env, {
    DORY_RUNTIME: 'desktop',
    DORY_DESKTOP_USER_DATA_PATH: directory,
    DB_TYPE: 'pglite',
    PGLITE_DB_PATH: join(directory, 'db'),
    DS_SECRET_KEY: randomBytes(32).toString('base64'),
    BETTER_AUTH_SECRET: randomUUID(),
    BETTER_AUTH_URL: origin,
    DORY_CLOUD_API_URL: cloud + '/api',
});
// tsx does not apply the desktop session alias from next.config.ts.
const sessionAlias = registerHooks({
    resolve(specifier, context, nextResolve) {
        return nextResolve(specifier === '@/lib/auth/session' ? '@/lib/auth/session.desktop' : specifier, context);
    },
});
const { getClient } = await import('@dory/database/postgres/client');
const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
const { getAuth } = await import('@/lib/auth');
const { getSessionFromRequest } = await import('@/lib/auth/session');
const { getSessionFromRequest: desktopSession } = await import('@/lib/auth/session.desktop');
const { GET, POST } = await import('@/app/api/desktop/guest-ai/route');
const { resolveAiLanguageModel, resolveAiExecution } = await import('@/lib/ai/execution/resolver');
const { guestAuthorization, grantGuestConsent, hasGuestConsent, revokeGuestConsent } = await import('@/lib/ai/desktop-guest-store');
const { desktopSessionBinding, writeDesktopAuthSnapshot, getDesktopAuthSnapshotPath } = await import('@/lib/auth/desktop-auth-snapshot');
const snapshot = getDesktopAuthSnapshotPath()!;
const stateFile = join(directory, 'guest-ai.json');
let cookie: string;
let id: string;
const originalFetch = globalThis.fetch;
function request(consent?: boolean, extra: Record<string, string> = {}) {
    return new NextRequest(origin + '/api/desktop/guest-ai', {
        method: consent === undefined ? 'GET' : 'POST',
        headers: { cookie, host: new URL(origin).host, origin, 'content-type': 'application/json', 'x-dory-guest-id': id, 'x-connection-id': 'private-connection', ...extra },
        body: consent === undefined ? undefined : JSON.stringify({ consent }),
    });
}
before(async () => {
    const db = await getClient();
    await migrate(db as unknown as PgliteDatabase, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    const auth = await getAuth();
    const signed = await auth.handler(new Request(origin + '/api/auth/sign-in/anonymous', { method: 'POST' }));
    assert.equal(signed.status, 200);
    cookie = signed.headers
        .getSetCookie()
        .map(value => value.split(';')[0])
        .join('; ');
    id = (await signed.json()).user.id;
    assert.ok(id && cookie);
});
after(async () => {
    sessionAlias.deregister();
    globalThis.fetch = originalFetch;
    await resetPgliteClient();
    await rm(directory, { recursive: true, force: true });
});
test('a guest can use the managed Work model but cannot edit its cloud catalog', async t => {
    const { configureWorkModels } = await import('@/lib/server/work-model-selection');
    const { getDBService } = await import('@dory/database');
    const cloudRequest = t.mock.method(globalThis, 'fetch', async () => {
        throw new Error('Unexpected cloud request');
    });
    const db = await getDBService();
    await assert.rejects(configureWorkModels(db, 'guest-workspace', 'system/dory-guest', 'dory-guest', [{ id: 'other', label: 'Other' }]), { code: 403 });
    assert.equal(cloudRequest.mock.callCount(), 0);
});

test('local guest needs active same-origin consent before any hosted model call; local cookie and workspace stay local', async () => {
    const log: { path: string; headers: Headers; body: string; method?: string }[] = [];
    let issue = 0;
    const secret = randomBytes(31).toString('base64url');
    globalThis.fetch = async (url, init) => {
        const path = new URL(String(url)).pathname;
        const headers = new Headers(init?.headers);
        log.push({ path, headers, body: String(init?.body ?? ''), method: init?.method });
        if (path === '/api/ai/guest/session') {
            if (init?.method === 'DELETE') return new Response(null, { status: 204 });
            return Response.json({ token: secret + ++issue, expiresAt: new Date(Date.now() + 3600000).toISOString() });
        }
        return Response.json({ content: [{ type: 'text', text: 'ok' }] });
    };
    const req = request();
    const before = await desktopSession(req);
    assert.equal(before?.user.id, id);
    assert.equal((await getSessionFromRequest(req))?.user.id, id);
    assert.equal((await (await GET(req)).json()).consented, false);
    assert.equal((await POST(request(true, { origin: 'https://other.invalid' }))).status, 403);
    assert.equal((await POST(request(true, { 'x-dory-guest-id': 'wrong' }))).status, 403);
    assert.equal((await POST(request(true, { 'sec-fetch-site': 'cross-site' }))).status, 403);
    await assert.rejects(resolveAiExecution({ req, role: 'title' }), /AI_GUEST_CONSENT_REQUIRED/);
    assert.equal(log.length, 0);
    assert.equal((await POST(request(true))).status, 200);
    const work = await resolveAiExecution({
        req,
        role: 'chat',
        organizationId: randomUUID(),
        workModelConfigId: 'system/dory-guest',
        workModelId: 'default',
    });
    assert.equal(work.guest, true);
    assert.equal(work.transport, 'cloud');
    assert.equal(work.cloudWorkConfigId, 'system/dory-guest');
    const execution = await resolveAiLanguageModel({ req, role: 'chat' });
    assert.equal(execution.guest, true);
    assert.equal(log.length, 0);
    const model = execution.model as LanguageModelV4;
    const call = () => model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'user SQL' }] }], headers: { authorization: 'private-key' } });
    await Promise.all([call(), call()]);
    await call();
    assert.equal(issue, 1);
    assert.equal(log.length, 4);
    assert.ok(log.every(item => !item.headers.has('cookie') && !item.headers.has('authorization') && !item.headers.has('x-connection-id') && !item.body.includes('private-key')));
    assert.ok(log.slice(1).every(item => item.path === '/api/ai/model/generate' && item.headers.get('x-dory-guest-token') === secret + '1'));
    assert.equal(log[0].body, '');
    const results = [{ table: 'stories', description: 'x'.repeat(1024 * 1024) + 'never-upload-this-tail' }];
    await model.doGenerate({
        prompt: [
            {
                role: 'tool',
                content: [{ type: 'tool-result', toolName: 'exploreSchema', toolCallId: 'schema-search', output: { type: 'json', value: { results } } }],
            },
        ],
    });
    const payload = log.at(-1)!.body;
    assert.ok(Buffer.byteLength(payload) < 16 * 1024);
    assert.ok(!payload.includes('never-upload-this-tail'));
    assert.partialDeepStrictEqual(JSON.parse(payload).callOptions.prompt[0].content[0].output.value, { truncated: true, results: [{ table: 'stories' }] });
    assert.ok(results[0].description.endsWith('never-upload-this-tail'));
    assert.ok(!(await readFile(stateFile, 'utf8')).includes(secret));
    assert.equal((await stat(stateFile)).mode & 0o777, 0o600);
    assert.deepEqual((await desktopSession(req))?.session.id, before?.session.id);
    const auth = execution.guestAuth!;
    await assert.rejects(auth.post(new URL('/api/organization', cloud), '{}'), /AUTH_REQUIRED/);
    await assert.rejects(auth.post(new URL('https://other.invalid/api/ai/stream'), '{}'), /AUTH_REQUIRED/);
    assert.equal((await POST(request(false))).status, 200);
    assert.equal(auth.signal.aborted, true);
    await assert.rejects(async () => call());
    assert.equal(hasGuestConsent(snapshot, id, cloud), false);
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(log.at(-1)?.method, 'DELETE');
});

test('a rejected local credential renews once with the same installation; changing users cancels the previous call', async () => {
    grantGuestConsent(snapshot, id, cloud);
    const auth = guestAuthorization(snapshot, id, cloud);
    const installs = new Set<string>();
    let issue = 0;
    globalThis.fetch = async (url, init) => {
        installs.add(new Headers(init?.headers).get('x-dory-guest-installation')!);
        if (String(url).endsWith('session')) return Response.json({ token: String(++issue), expiresAt: new Date(Date.now() + 600000).toISOString() });
        if (issue === 1) return new Response(null, { status: 401, headers: { 'x-dory-model-error-code': 'AI_GUEST_AUTH_REQUIRED' } });
        return Response.json({});
    };
    const url = new URL('/api/ai/model/generate', cloud);
    assert.equal((await auth.post(url, '{}')).status, 200);
    assert.equal(issue, 2);
    assert.equal(installs.size, 1);
    assert.throws(() => guestAuthorization(snapshot, 'other', cloud), /CONSENT_REQUIRED/);
    assert.throws(() => guestAuthorization(snapshot, id, 'https://new.invalid'), /CONSENT_REQUIRED/);
    const user = { id: 'other', email: null, emailVerified: false, image: null, name: null };
    writeDesktopAuthSnapshot({ user, activeOrganizationId: null, organization: null });
    assert.ok(auth.signal.aborted);
    assert.equal(hasGuestConsent(snapshot, id, cloud), false);
});
test('cloud guests only forward the bound session cookie and never switch to a token after account rejection', async () => {
    // A device-signed session must never serve as a cloud credential.
    const cloudToken = randomUUID();
    const req = request(undefined, { cookie: `better-auth.session_token=${cloudToken}; unrelated=private; dory.local_recovery=private` });
    const user = { id, email: null, emailVerified: false, image: null, name: null, isAnonymous: true };
    writeDesktopAuthSnapshot({
        sessionBinding: desktopSessionBinding(req.headers),
        localWorkspace: { id: 'workspace', name: 'Guest', slug: 'guest' },
        user,
        activeOrganizationId: null,
        organization: null,
    });
    grantGuestConsent(snapshot, id, cloud);
    const execution = await resolveAiLanguageModel({ role: 'chat', req });
    let calls = 0;
    globalThis.fetch = async (url, init) => {
        calls++;
        const headers = new Headers(init?.headers);
        assert.ok(String(url).endsWith('/api/ai/model/generate'));
        assert.equal(headers.get('cookie'), `better-auth.session_token=${cloudToken}; __Secure-better-auth.session_token=${cloudToken}`);
        assert.ok(!headers.get('cookie')?.includes('unrelated') && !headers.has('x-dory-guest-token'));
        return new Response(null, { status: 401, headers: { 'x-dory-model-error-code': 'AI_GUEST_AUTH_REQUIRED' } });
    };
    await assert.rejects(async () => (execution.model as LanguageModelV4).doGenerate({ prompt: [] }), /AI_GUEST_AUTH_REQUIRED/);
    assert.equal(calls, 1);
    revokeGuestConsent(snapshot);
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { migrate as migratePostgres } from 'drizzle-orm/node-postgres/migrator';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { NextRequest } from 'next/server';
import type { Pool } from 'pg';

const require = createRequire(import.meta.url);
const serverOnly = require.resolve('server-only');
require.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {} } as NodeJS.Module;
const directory = await mkdtemp(join(tmpdir(), 'dory-guest-ai-'));
const postgres = process.env.DORY_GUEST_AI_TEST_DATABASE_URL;
process.env.DB_TYPE = postgres ? 'postgres' : 'pglite';
if (postgres) process.env.DATABASE_URL = postgres;
process.env.PGLITE_DB_PATH = join(directory, 'db');
process.env.DORY_RUNTIME = 'web';
process.env.BETTER_AUTH_SECRET = randomUUID();
process.env.BETTER_AUTH_URL = 'http://localhost:3000';
process.env.DORY_GUEST_AI_ENABLED = 'true';
// Keep the quota edge cases below on a small, explicitly configured budget.
process.env.DORY_GUEST_AI_DAILY_TOKENS = '50000';
process.env.DORY_GUEST_AI_TRUSTED_IP_HEADER = 'x-verified-ip';
process.env.DORY_AI_PROVIDER = 'openai-compatible';
process.env.DORY_AI_MODEL = 'guest-fixture';
process.env.DORY_AI_API_KEY = 'fixture-secret';
process.env.DORY_AI_URL = 'https://guest-ai.invalid/v1';
const { getClient } = await import('@dory/database/postgres/client');
const { getDBService } = await import('@dory/database');
const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
const { guestAiCredentials, guestAiRequests, user } = await import('@dory/database/postgres/schemas');
const { POST, DELETE } = await import('@/app/api/ai/guest/session/route');
const { resolveGuestTrial, guestTrialErrorResponse } = await import('@/lib/ai/guest-trial');
const { createGuestTrial, guestLimits, hashIdentifier, networkHash } = await import('@/lib/ai/guest-trial/policy');
const client = await getClient();

before(async () => {
    const migrationsFolder = new URL('../../../../packages/database/src/' + process.env.DB_TYPE + '/migrations', import.meta.url).pathname;
    if (postgres) await migratePostgres(client as unknown as NodePgDatabase, { migrationsFolder });
    else await migrate(client as unknown as PgliteDatabase, { migrationsFolder });
});

after(async () => {
    if (postgres) await (client as unknown as { $client: Pool }).$client.end();
    else await resetPgliteClient();
    await rm(directory, { recursive: true, force: true });
});

function request(installation?: string, token?: string, method = 'POST') {
    const headers = new Headers({ 'x-verified-ip': '192.0.2.1' });
    if (installation) headers.set('x-dory-guest-installation', installation);
    if (token) headers.set('x-dory-guest-token', token);
    return new NextRequest('http://localhost:3000/api/ai/guest/session', { method, headers });
}

test('the default guest budget accommodates multi-step Work and retains rate and concurrency limits', () => {
    assert.deepEqual(guestLimits({ NODE_ENV: 'test' }), {
        dailyTokens: 500_000,
        requestsPerMinute: 10,
        concurrency: 2,
        networkDailyTokens: 1_000_000,
        networkRequestsPerMinute: 100,
    });
    assert.equal(guestLimits().dailyTokens, 50_000);
});

test('guest credentials cannot activate trials on desktop, headless, docker or self-hosted default', async () => {
    const req = request(randomUUID(), 'a'.repeat(43));
    for (const runtime of ['desktop', 'headless', 'docker', 'web']) {
        process.env.DORY_RUNTIME = runtime;
        if (runtime === 'web') delete process.env.DORY_GUEST_AI_ENABLED;
        assert.equal((await POST(req)).status, 404);
        await assert.rejects(resolveGuestTrial(req), { code: 'AI_GUEST_AUTH_REQUIRED' });
        await assert.rejects(resolveGuestTrial(request(randomUUID())), { code: 'AI_GUEST_AUTH_REQUIRED' });
        assert.equal(await resolveGuestTrial(request()), null);
    }
    process.env.DORY_GUEST_AI_ENABLED = 'true';
    assert.equal((await POST(request())).status, 401);
    assert.equal((await POST(request('invalid'))).status, 401);
    assert.equal(networkHash(new Headers({ 'x-forwarded-for': '192.0.2.88' })), networkHash(new Headers()));
    assert.notEqual(networkHash(req.headers), networkHash(new Headers()));
});

test('AI-only credentials require installation binding, renew atomically, and cannot create cloud users or reveal prompts in quota rows', async () => {
    const installation = randomUUID();
    const issued = await POST(request(installation));
    assert.equal(issued.status, 200);
    assert.equal(issued.headers.get('cache-control'), 'no-store');
    const { token, expiresAt } = await issued.json();
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(Date.parse(expiresAt) > Date.now());
    assert.equal((await client.select().from(user)).length, 0);
    await assert.rejects(resolveGuestTrial(request(randomUUID(), token)), { code: 'AI_GUEST_AUTH_REQUIRED' });
    await assert.rejects(resolveGuestTrial(request(installation, 'not-a-token')), { code: 'AI_GUEST_AUTH_REQUIRED' });
    const prev = await resolveGuestTrial(request(installation, token));
    assert.equal(prev?.kind, 'credential');
    assert.equal(prev.userId, undefined);
    const first = await prev.reserve({ input: 'private sql', requestId: 'private request id' });
    await first.settle({ inputTokens: 32, outputTokens: 68 });
    await first.settle({ totalTokens: 0 });
    const rows = await client.select().from(guestAiRequests).where(eq(guestAiRequests.subject, prev.subject));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].inputTokens + rows[0].outputTokens, 100);
    const stored = JSON.stringify({ rows, credentials: await client.select().from(guestAiCredentials) });
    for (const raw of ['private sql', 'private request id', token, installation, '192.0.2.1']) assert.ok(!stored.includes(raw));

    const renewed = await POST(request(installation, token));
    const next = await renewed.json();
    assert.notEqual(next.token, token);
    await assert.rejects(prev.reserve({ input: 'after renewal' }), { code: 'AI_GUEST_AUTH_REQUIRED' });
    const current = await resolveGuestTrial(request(installation, next.token));
    assert.equal(current?.subject, prev.subject);
    await assert.rejects(current.reserve({ input: 'retry', requestId: 'private request id' }), { code: 'AI_GUEST_DUPLICATE_REQUEST' });
    assert.equal((await DELETE(request(installation, next.token, 'DELETE'))).status, 204);
    await assert.rejects(resolveGuestTrial(request(installation, next.token)), { code: 'AI_GUEST_AUTH_REQUIRED' });
    assert.equal((await POST(request(installation))).status, 200);
    const blocked = await POST(request(installation));
    assert.equal(blocked.status, 429);
    assert.equal(blocked.headers.get('retry-after'), '60');
});

async function anonymousCookie() {
    const { getAuth } = await import('@/lib/auth');
    const auth = await getAuth();
    const result = await auth.handler(new Request('http://localhost:3000/api/auth/sign-in/anonymous', { method: 'POST' }));
    assert.equal(result.status, 200);
    const cookie = result.headers
        .getSetCookie()
        .map(value => value.split(';')[0])
        .join('; ');
    assert.ok(cookie);
    return cookie;
}

test('anonymous Better Auth sessions remain metered without an installation header', async () => {
    const req = request();
    req.headers.set('cookie', await anonymousCookie());
    const trial = await resolveGuestTrial(req);
    assert.equal(trial?.kind, 'session');
    assert.ok(trial.userId);
    const { resolvedRequestIdentity } = await import('@/lib/auth/session');
    const identity = resolvedRequestIdentity(req);
    assert.equal(identity?.userId, trial.userId);
    assert.ok(identity?.sessionId);
    assert.deepEqual(Object.keys(identity).sort(), ['sessionId', 'userId']);
    assert.equal(resolvedRequestIdentity(request()), undefined);
    const first = await trial.reserve({ input: 'work prompt', requestId: 'work' });
    await first.settle({ totalTokens: 50_000 });
    req.headers.set('x-dory-guest-installation', randomUUID());
    const second = await resolveGuestTrial(req);
    assert.equal(second?.subject, trial.subject);
    await assert.rejects(second.reserve({ input: 'more' }), error => {
        const response = guestTrialErrorResponse(error);
        return response?.status === 429 && response.headers.get('x-dory-model-error-code') === 'AI_GUEST_QUOTA_EXCEEDED' && Number(response.headers.get('retry-after')) > 0;
    });
});

test('cloud trial caps output and retains conservative reservations for failures with unknown usage', async () => {
    const { guestAi } = await getDBService();
    const trial = createGuestTrial(guestAi, { kind: 'session', userId: randomUUID() }, randomUUID(), randomUUID());
    const work = { prompt: 'work', tools: 'z'.repeat(65_000) };
    const first = await trial.reserve({ input: work, maxOutputTokens: 100_000 });
    assert.equal(first.maxOutputTokens, 8192);
    await first.settle();
    const [row] = await client.select().from(guestAiRequests).where(eq(guestAiRequests.subject, trial.subject));
    assert.equal(row.outputTokens, 8192);
    assert.ok(row.inputTokens > 20_000 && row.inputTokens < 23_000);
    await assert.rejects(trial.reserve({ input: '中文'.repeat(20_000) }), { code: 'AI_GUEST_INPUT_TOO_LARGE' });
});

test('concurrent reservations, deduplication, daily reset and expiry are atomic across DB connections', async () => {
    const { guestAi } = await getDBService();
    const limits = guestLimits();
    const now = new Date();
    now.setUTCHours(23, 59, 59, 0);
    const scope = { subject: randomUUID(), installation: randomUUID(), network: randomUUID() };
    const reserve = (id: string, createdAt = now) => guestAi.reserve({ ...scope, requestHash: id, createdAt, inputTokens: 200, outputTokens: 800 }, limits);
    const results = await Promise.all(['a', 'b', 'c'].map(id => reserve(id)));
    assert.deepEqual(results.map(r => r.status).sort(), ['busy', 'ok', 'ok']);
    const first = ['a', 'b', 'c'][results.findIndex(r => r.status === 'ok')];
    assert.equal((await reserve(first)).status, 'duplicate');
    await guestAi.settle(first, { inputTokens: 48000, outputTokens: 500 });
    assert.deepEqual(await reserve('partial'), { status: 'ok', outputTokens: 300 });
    await guestAi.settle('partial', { inputTokens: 200, outputTokens: 300 });
    assert.equal((await reserve('exhausted')).status, 'quota');
    assert.equal((await reserve('midnight', new Date(now.getTime() + 1000))).status, 'ok');
    assert.equal((await reserve('lease', new Date(now.getTime() + 11 * 60_000))).status, 'ok');
    await guestAi.prune(new Date(now.getTime() + 3 * 86_400_000));
    assert.equal((await client.select().from(guestAiRequests).where(eq(guestAiRequests.subject, scope.subject))).length, 0);
});

test('rate ceilings cover identity, installation, network and issuance, and expired credentials cannot refresh', async () => {
    const { guestAi } = await getDBService();
    const limits = guestLimits();
    const now = new Date();
    const installation = randomUUID();
    const network = randomUUID();
    const subject = randomUUID();
    const reserve = (id: string, device: string, source: string, createdAt = now) =>
        guestAi.reserve(
            { subject: id, installation: device, network: source, createdAt, requestHash: randomUUID(), inputTokens: 100, outputTokens: 500 },
            { ...limits, concurrency: 20, networkRequestsPerMinute: 10 },
        );
    for (let i = 0; i < 10; i++) assert.equal((await reserve(subject, installation, network)).status, 'ok');
    assert.equal((await reserve(subject, randomUUID(), randomUUID())).status, 'rate');
    assert.equal((await reserve(randomUUID(), installation, randomUUID())).status, 'rate');
    assert.equal((await reserve(randomUUID(), randomUUID(), network)).status, 'rate');
    assert.equal((await reserve(subject, installation, network, new Date(now.getTime() + 61_000))).status, 'ok');
    const tokenHash = hashIdentifier('token', randomUUID());
    const expiresAt = new Date(now.getTime() + 1000);
    assert.equal(await guestAi.issue({ tokenHash, installation, network, createdAt: now, expiresAt }), 'ok');
    assert.equal(await guestAi.valid(installation, tokenHash, expiresAt), false);
    assert.equal(await guestAi.issue({ tokenHash: randomUUID(), installation, network, createdAt: expiresAt, expiresAt }, tokenHash), 'invalid');
    for (let i = 0; i < 19; i++) {
        assert.equal(await guestAi.issue({ tokenHash: randomUUID(), installation: randomUUID(), network, createdAt: now, expiresAt }), 'ok');
    }
    assert.equal(await guestAi.issue({ tokenHash: randomUUID(), installation: randomUUID(), network, createdAt: now, expiresAt }), 'rate');
});

for (const identity of ['session', 'credential'] as const) {
    test('four hosted AI routes share one budget for ' + identity + ' guests, with no provider or cloud credentials forwarded', async t => {
        const install = randomUUID();
        const headers = new Headers({ 'content-type': 'application/json', 'x-dory-guest-installation': install });
        if (identity === 'session') headers.set('cookie', await anonymousCookie());
        else headers.set('x-dory-guest-token', (await (await POST(request(install))).json()).token);

        const usage = { prompt_tokens: 12000, completion_tokens: 500, total_tokens: 12500 };
        const fetch = t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init: RequestInit) => {
            assert.equal(String(input), 'https://guest-ai.invalid/v1/chat/completions');
            const upstream = new Headers(init.headers);
            assert.equal(upstream.get('authorization'), 'Bearer fixture-secret');
            assert.equal(upstream.has('x-dory-guest-token'), false);
            assert.equal(upstream.has('x-dory-guest-installation'), false);
            assert.equal(upstream.has('cookie'), false);
            const body = JSON.parse(String(init.body));
            assert.equal(body.model, 'guest-fixture');
            assert.ok(body.max_tokens <= 8192);
            assert.ok(!String(init.body).includes('private-tool-option'));
            if (!body.stream) {
                return Response.json({ choices: [{ index: 0, message: { role: 'assistant', content: 'sample response' }, finish_reason: 'stop' }], usage });
            }
            const events = [{ choices: [{ index: 0, delta: { content: 'sample response' } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }];
            return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
        });
        const routes = {
            'model/generate': (await import('@/app/api/ai/model/generate/route')).POST,
            'model/stream': (await import('@/app/api/ai/model/stream/route')).POST,
            stream: (await import('@/app/api/ai/stream/route')).POST,
            'workspace-analysis': (await import('@/app/api/ai/workspace-analysis/route')).POST,
        };
        const prompt = [{ role: 'user', content: [{ type: 'text', text: 'sample question' }] }];
        const modelBody = {
            role: 'chat',
            model: 'client-selected-model',
            callOptions: {
                prompt,
                maxOutputTokens: 1_000_000,
                headers: { authorization: 'override' },
                providerOptions: { vendor: { extra: 'private-tool-option' } },
            },
        };
        const makeRequest = (path: keyof typeof routes, body: unknown) =>
            new NextRequest('http://localhost:3000/api/ai/' + path, { method: 'POST', headers, body: JSON.stringify(body) });
        const trial = await resolveGuestTrial(makeRequest('model/generate', modelBody));
        assert.equal(trial?.kind, identity);
        process.env.DORY_GUEST_AI_ENABLED = 'false';
        try {
            assert.equal((await routes['model/generate'](makeRequest('model/generate', modelBody))).status, 401);
        } finally {
            process.env.DORY_GUEST_AI_ENABLED = 'true';
        }
        const largeBody = await routes['model/generate'](makeRequest('model/generate', { other: 'a'.repeat(1024 * 1024) }));
        assert.equal(largeBody.status, 413);
        assert.equal(largeBody.headers.get('x-dory-model-error-code'), 'AI_GUEST_INPUT_TOO_LARGE');
        const oversized = await routes['workspace-analysis'](makeRequest('workspace-analysis', { feature: 'table_summary', prompt: 'z'.repeat(150000) }));
        assert.equal(oversized.status, 413);
        assert.equal(oversized.headers.get('x-dory-model-error-code'), 'AI_GUEST_INPUT_TOO_LARGE');
        const remoteImage = { role: 'user', content: [{ type: 'image', image: 'https://image.invalid/example.png' }] };
        const unsupported = await routes.stream(makeRequest('stream', { messages: [remoteImage] }));
        assert.match(await unsupported.text(), /AI_GUEST_UNAVAILABLE/);
        assert.equal(fetch.mock.callCount(), 0);

        for (const [path, body] of [
            ['model/generate', modelBody],
            ['model/stream', modelBody],
            ['workspace-analysis', { feature: 'result_insights', prompt: 'sample question' }],
            ['stream', { messages: prompt }],
        ] as const) {
            const response = await routes[path](makeRequest(path, body));
            const result = await response.text();
            assert.equal(response.status, 200, path + ': ' + result);
            assert.match(result, /sample response/, path + ': ' + result);
            assert.doesNotMatch(result, /fixture-secret|private-tool-option|sample question/);
        }
        const rows = await client.select().from(guestAiRequests).where(eq(guestAiRequests.subject, trial.subject));
        assert.equal(rows.length, 4);
        for (const row of rows) {
            assert.ok(row.settledAt);
            assert.equal(row.inputTokens, usage.prompt_tokens);
            assert.equal(row.outputTokens, usage.completion_tokens);
        }
        const blocked = await routes['model/generate'](makeRequest('model/generate', modelBody));
        assert.equal(blocked.status, 429);
        assert.equal(blocked.headers.get('x-dory-model-error-code'), 'AI_GUEST_QUOTA_EXCEEDED');
        const { resetAt } = await blocked.json();
        assert.match(resetAt, /T00:00:00.000Z$/);
        const overBudget = await routes.stream(makeRequest('stream', { messages: prompt }));
        assert.match(await overBudget.text(), /AI_GUEST_QUOTA_EXCEEDED/);

        // Going from offline-only to a cloud session (or the reverse) on
        // the same installation must not restart an exhausted trial.
        headers.delete('cookie');
        headers.delete('x-dory-guest-token');
        if (identity === 'session') headers.set('x-dory-guest-token', (await (await POST(request(install))).json()).token);
        else headers.set('cookie', await anonymousCookie());
        const switched = await routes['model/stream'](makeRequest('model/stream', modelBody));
        assert.equal(switched.status, 429);
        assert.equal(switched.headers.get('x-dory-model-error-code'), 'AI_GUEST_QUOTA_EXCEEDED');

        headers.set('x-dory-guest-token', 'bad-token');
        for (const path of Object.keys(routes) as (keyof typeof routes)[]) {
            assert.equal((await routes[path](makeRequest(path, modelBody))).status, 401);
        }
        assert.equal(fetch.mock.callCount(), 4);
    });
}

import { test, expect, type APIRequestContext } from '@playwright/test';

// Skip the browser-based auth setup — we authenticate via API directly.
test.use({ storageState: { cookies: [], origins: [] } });

let sessionCookie: string;
let organizationId: string;
let connectionId: string;

function execute(request: APIRequestContext, actionId: string, input: Record<string, unknown> = {}, organization = organizationId) {
    return request.post('/api/actions/execute', {
        headers: { Cookie: sessionCookie },
        data: { actionId, organizationId: organization, input },
    });
}

test.describe.serial('Automation API', () => {
    test('authenticate demo user via API', async ({ request }) => {
        const demoRes = await request.post('/api/auth/demo', {
            headers: { 'Content-Type': 'application/json' },
        });
        expect(demoRes.ok()).toBeTruthy();

        const setCookie = demoRes.headers()['set-cookie'] ?? '';
        const match = setCookie.match(/better-auth\.session_token=([^;]+)/);
        expect(match, 'should receive session cookie').toBeTruthy();
        sessionCookie = `better-auth.session_token=${match![1]}`;

        // Resolve organization ID from session
        const sessionRes = await request.get('/api/auth/get-session', {
            headers: { Cookie: sessionCookie },
        });
        expect(sessionRes.ok()).toBeTruthy();
        const session = await sessionRes.json();
        organizationId = session?.session?.activeOrganizationId;
        expect(organizationId, 'should have an active organization').toBeTruthy();
    });

    test('rejects an explicitly empty organization context', async ({ request }) => {
        const res = await execute(request, 'connection.list', {}, '');
        expect(res.status()).toBe(401);
        expect(await res.json()).toMatchObject({ ok: false, code: 'MISSING_ORGANIZATION_CONTEXT' });
    });

    test('returns 403 for another organization', async ({ request }) => {
        const res = await execute(request, 'connection.list', {}, 'nonexistent-org-id');
        expect(res.status()).toBe(403);
    });

    test('connection.list includes the bundled DuckDB demo', async ({ request }) => {
        const res = await execute(request, 'connection.list');
        expect(res.status()).toBe(200);
        const body = await res.json();
        expect(body.ok).toBe(true);
        const demo = body.data.connections.find(({ connection }: { connection: { type: string } }) => connection.type === 'duckdb');
        expect(demo?.connection.id).toBeTruthy();
        connectionId = demo.connection.id;
    });

    for (const action of ['schema.get', 'query.execute']) {
        test(action + ' returns 400 without a connection', async ({ request }) => {
            const res = await execute(request, action, action === 'query.execute' ? { sql: 'SELECT 1' } : {});
            expect(res.status()).toBe(400);
            expect(await res.json()).toMatchObject({ ok: false, code: 'ACTION_INPUT_INVALID', message: expect.stringContaining('connectionId') });
        });
    }

    test('query.execute returns 400 without SQL', async ({ request }) => {
        const res = await execute(request, 'query.execute', { connectionId });
        expect(res.status()).toBe(400);
        expect(await res.json()).toMatchObject({ ok: false, code: 'ACTION_INPUT_INVALID', details: [{ path: ['sql'] }] });
    });

    async function query(request: APIRequestContext, sql: string, stopOnError = false) {
        const res = await execute(request, 'query.execute', { connectionId, sql, stopOnError });
        expect(res.status()).toBe(200);
        const body = await res.json();
        expect(body.ok).toBe(true);
        return body.data;
    }

    test('query.execute runs SQL', async ({ request }) => {
        const data = await query(request, 'SELECT 1 AS value');
        expect(data.session).toMatchObject({ status: 'success', resultSetCount: 1 });
        expect(data.queryResultSets).toMatchObject([{ status: 'success', rowCount: 1 }]);
        expect(data.results).toEqual([[{ value: '1' }]]);
    });

    test('query.execute handles multi-statement SQL', async ({ request }) => {
        const data = await query(request, 'SELECT 1 AS a; SELECT 2 AS b');
        expect(data.session).toMatchObject({ status: 'success', resultSetCount: 2 });
        expect(data.queryResultSets).toMatchObject([{ status: 'success' }, { status: 'success' }]);
        expect(data.results).toEqual([[{ a: '1' }], [{ b: '2' }]]);
    });

    test('query.execute stopOnError stops at the first failure', async ({ request }) => {
        const data = await query(request, 'SELECT * FROM nonexistent_table_xyz; SELECT 1 AS value', true);
        expect(data.session).toMatchObject({ status: 'error', resultSetCount: 1 });
        expect(data.queryResultSets).toMatchObject([{ status: 'error', errorMessage: expect.stringContaining('nonexistent_table_xyz') }]);
        expect(data.results).toHaveLength(1);
    });
});

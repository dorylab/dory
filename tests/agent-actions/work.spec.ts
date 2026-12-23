import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, expect } from '@playwright/test';
import { dismissFirstVisitAlbum } from '../e2e/helpers/navigation';

test('a new Work discovers SQLite, waits for approval and verifies ten real rows', async ({ page, baseURL }) => {
    const name = 'Work ' + randomUUID().slice(0, 8);
    const calls: string[] = [];
    const observed: string[] = [];
    let nextName = name;
    const model = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        const names = (body.tools ?? []).map((t: { function: { name: string } }) => t.function.name);
        const last = body.messages.map((m: { role: string }) => m.role).lastIndexOf('user');
        const history = body.messages.slice(last + 1).filter((m: { role: string }) => m.role === 'tool');
        if (names.includes('dory_write') && history.length) observed.push(JSON.stringify(history.at(-1).content));
        const operation = ['catalog', 'describe', 'run'][history.length];
        const actionId = 'connection.createLocalSample';
        const args = operation === 'catalog' ? { operation, search: 'sqlite' } : { operation, actionId, ...(operation === 'run' ? { input: { name: nextName, count: 10 } } : {}) };
        const tool = names.includes('dory_write') && names.includes('dory_read') && operation;
        if (tool) calls.push(operation);
        const message = tool
            ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_' + calls.length, type: 'function', function: { name: 'dory_write', arguments: JSON.stringify(args) } }] }
            : { role: 'assistant', content: 'SQLite request' };
        const envelope = { id: 'fixture', created: 1, model: 'fixture' };
        const finish_reason = tool ? 'tool_calls' : 'stop';
        if (!body.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...envelope, choices: [{ index: 0, message, finish_reason }] }));
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const choice of [
            { delta: message, finish_reason: null },
            { delta: {}, finish_reason },
        ])
            res.write('data: ' + JSON.stringify({ ...envelope, object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] }) + '\n\n');
        res.end('data: [DONE]\n\n');
    });
    model.listen(3472, '127.0.0.1');
    await once(model, 'listening');
    try {
        await page.context().setExtraHTTPHeaders({ origin: baseURL! });
        const signup = await page.request.post('/api/auth/sign-up/email', { data: { name: 'Owner', email: randomUUID() + '@example.test', password: 'Example-password-12345' } });
        expect(signup.status(), await signup.text()).toBe(200);
        const [org] = await (await page.request.get('/api/auth/organization/list')).json();
        const active = await page.request.post('/api/auth/organization/set-active', { data: { organizationId: org.id } });
        expect(active.ok(), await active.text()).toBeTruthy();
        const access = await page.request.patch('/api/organization/ai-providers/write-policy', { data: { organizationId: org.id, writable: true, allowFull: false } });
        expect(access.ok(), await access.text()).toBeTruthy();
        const list = async () => (await (await page.request.get('/api/data-agent')).json()).connections as { id: string; name: string }[];
        // New workspaces may have a built-in DuckDB example. Start without any source.
        for (const { id, name } of await list()) {
            expect(name).toBe('Hacker News Demo');
            const removed = await page.request.post('/api/actions/execute', { data: { actionId: 'connection.delete', input: { id }, confirmationToken: 'test-fixture' } });
            expect(removed.ok(), await removed.text()).toBeTruthy();
        }
        expect(await list()).toHaveLength(0);
        await page.goto('/' + org.slug + '/work');
        await dismissFirstVisitAlbum(page);
        const composer = page.getByTestId('agent-composer');
        await composer.getByRole('button', { name: /Why\?.*No supported writable/ }).click();
        await expect(page.getByText('This control applies to SQL on existing databases.', { exact: false })).toBeVisible();
        await page.keyboard.press('Escape');
        await composer.getByRole('textbox').fill('帮我创建一个新的sqlite连接，然后往里面写10条样例数据');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        const card = page.getByTestId('work-action-approval');
        await expect(card).toContainText(name, { timeout: 65000 });
        await expect(page.getByTestId('work-response-pending')).toHaveCount(0);
        expect(calls).toEqual(['catalog', 'describe', 'run']);
        expect(observed[0]).toContain('connection.createLocalSample');
        expect(observed[1]).toContain('inputSchema');
        expect(observed[2]).toContain('pending');
        expect(await list()).toHaveLength(0);
        await page.getByTestId('approve-work-action').click();
        await expect(card).toContainText('Verified rows · 10');
        await expect.poll(async () => (await list()).length).toBe(1);
        const [connection] = await list();
        expect(connection.name).toBe(name);
        const check = await page.request.post('/api/actions/execute', {
            data: { actionId: 'query.readOnlyExecute', input: { connectionId: connection.id, database: 'main', sql: 'SELECT count(*) AS total FROM samples' } },
        });
        expect(await check.json()).toMatchObject({ ok: true, data: { results: [[{ total: 10 }]] } });
        await page.reload();
        await expect(card).toContainText('Verified rows · 10');
        await expect(card.getByRole('link')).toHaveAttribute('href', new RegExp('/' + connection.id + '/explorer'));
        await expect(page.getByTestId('approve-work-action')).toHaveCount(0);
        nextName = 'Decline ' + randomUUID().slice(0, 8);
        await composer.getByRole('textbox').fill('再创建一个新的 SQLite 连接，写入10条样例数据');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(card.filter({ hasText: nextName })).toBeVisible();
        await page.getByTestId('reject-work-action').click();
        await expect(card.filter({ hasText: 'Rejected' })).toBeVisible();
        expect(await list()).toHaveLength(1);

        // Use independent HTTP clients without browser cookies. Work and MCP must see the same data.
        const token = async (scopes: string[]) => {
            const issue = await page.request.post('/api/mcp/tokens', { data: { name: 'E2E', scopes } });
            expect(issue.status()).toBe(201);
            const { token, record } = (await issue.json()).data as { token: string; record: { id: string } };
            const post = (name: string, args: Record<string, unknown>) =>
                fetch(baseURL + '/api/mcp', {
                    method: 'POST',
                    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
                    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
                });
            const invoke = async (name: string, args: Record<string, unknown>) => {
                const call = await post(name, args);
                expect(call.status).toBe(200);
                const reply = await call.json();
                expect(reply.error).toBeUndefined();
                return reply.result.structuredContent;
            };
            const revoke = async () => {
                const removed = await page.request.delete('/api/mcp/tokens/' + record.id);
                expect(removed.ok()).toBeTruthy();
                expect((await post('dory_read', { operation: 'catalog' })).status).toBe(401);
            };
            return { invoke, revoke };
        };
        const reader = await token(['read']);
        const writer = await token(['read', 'write']);
        try {
            const target = { connectionId: connection.id, database: 'main' };
            const insert = {
                operation: 'run',
                actionId: 'query.change',
                input: { ...target, operations: [{ kind: 'insert', table: 'samples', columns: ['id', 'name', 'email'], rows: [[11, 'User', 'user@example.test']] }] },
            };
            const total = () =>
                reader.invoke('dory_read', { operation: 'run', actionId: 'query.readOnlyExecute', input: { ...target, sql: 'SELECT count(*) AS total FROM samples' } });
            expect(await reader.invoke('dory_write', insert)).toMatchObject({ error: { code: 'ACTION_SCOPE_MISSING' } });
            expect(await total()).toMatchObject({ data: { results: [[{ total: 10 }]] } });
            expect(await writer.invoke('dory_write', insert)).toMatchObject({ data: { status: 'success' } });
            expect(await total()).toMatchObject({ data: { results: [[{ total: 11 }]] } });
            const restrict = await page.request.patch('/api/organization/ai-providers/write-policy', { data: { organizationId: org.id, writable: false, allowFull: false } });
            expect(restrict.ok()).toBeTruthy();
            expect(await writer.invoke('dory_write', insert)).toMatchObject({ error: { code: 'ACTION_RESOURCE_FORBIDDEN' } });
            expect(await total()).toMatchObject({ data: { results: [[{ total: 11 }]] } });
        } finally {
            await Promise.all([reader.revoke(), writer.revoke()]);
        }
    } finally {
        model.closeAllConnections();
        model.close();
    }
});

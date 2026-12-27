import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, expect } from '@playwright/test';
import { dismissFirstVisitAlbum } from '../e2e/helpers/navigation';

test('Work saves reports in Read only and gates database and project changes by mode', async ({ page, baseURL }) => {
    const name = 'Work ' + randomUUID().slice(0, 8);
    const calls: string[] = [];
    const observed: string[] = [];
    const efforts: unknown[] = [];
    let readOnlyTools: string[] = [];
    const report = { title: name + ' report', markdown: 'The project was not created.', visuals: [], status: 'ready' };
    let savedReport: { id: string; revision: number } | undefined;
    let reportTools: string[] = [];
    let nextName = name;
    let projectInput: { name: string; connectionIds: string[] } | undefined;
    const model = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        const names = (body.tools ?? []).map((t: { function: { name: string } }) => t.function.name);
        const last = body.messages.map((m: { role: string }) => m.role).lastIndexOf('user');
        const history = body.messages.slice(last + 1).filter((m: { role: string }) => m.role === 'tool');
        if (names.includes('dory_read') && !names.includes('dory_write')) readOnlyTools = names;
        if (history.length) observed.push(JSON.stringify(history.at(-1).content));
        // The first run gets a field type wrong. Only correct it if the server sends a usable diagnostic.
        const correcting = history.length === 3 && observed.at(-1)?.includes('count (invalid_type)');
        const operation = correcting ? 'run' : ['catalog', 'describe', 'run'][history.length];
        const actionId = projectInput ? 'work.project.create' : 'connection.createLocalSample';
        const args =
            operation === 'catalog'
                ? { operation, search: actionId }
                : { operation, actionId, ...(operation === 'run' ? { input: projectInput ?? { name: nextName, count: calls.length === 2 ? '10' : 10 } } : {}) };
        const reportTool = savedReport ? 'updateWorkReport' : 'createWorkReport';
        const saveReport = names.includes(reportTool) && history.length === 0 && JSON.stringify(body.messages[last]).includes('保存这个报告');
        const write = names.includes('dory_write') && (names.includes('dory_read') || correcting) && operation;
        if (names.includes('dory_write')) efforts.push(body.reasoning_effort);
        if (write) calls.push(operation);
        if (saveReport) reportTools = names;
        const reportArgs = savedReport
            ? { documentId: savedReport.id, expectedRevision: savedReport.revision, patch: { edits: [], appendText: 'Reviewed.', status: 'ready' } }
            : report;
        const tool = saveReport || write;
        const message = tool
            ? {
                  role: 'assistant',
                  tool_calls: [
                      {
                          index: 0,
                          id: saveReport ? 'call_' + reportTool : 'call_' + calls.length,
                          type: 'function',
                          function: { name: saveReport ? reportTool : 'dory_write', arguments: JSON.stringify(saveReport ? reportArgs : args) },
                      },
                  ],
              }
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
        const picker = composer.getByRole('button', { name: 'AI model', exact: true });
        await expect(picker).toContainText('GPT-5.2');
        await picker.click();
        const slider = page.getByRole('slider', { name: 'Reasoning effort' });
        await expect(slider).toHaveAttribute('aria-valuetext', 'Default');
        await slider.press('End');
        await expect(slider).toHaveAttribute('aria-valuetext', 'Extra high');
        await slider.press('ArrowLeft');
        await expect(picker).toContainText('High');
        await page.keyboard.press('Escape');
        const permissions = composer.getByRole('combobox', { name: /AI permissions/ });
        await expect(permissions).toBeEnabled();
        await permissions.click();
        await expect(page.getByRole('option', { name: /Full access/ })).toBeEnabled();
        await page.getByRole('option', { name: /Read only/ }).click();
        await expect(permissions).toContainText('Read only');
        await composer.getByRole('button', { name: /Why\?.*No supported writable/ }).click();
        await expect(page.getByRole('dialog')).toContainText('You can still save reports');
        await expect(page.getByText('Full access skips approval for permitted workspace actions.', { exact: false })).toBeVisible();
        await page.keyboard.press('Escape');
        await composer.getByRole('textbox').fill('帮我创建一个新的sqlite连接，然后往里面写10条样例数据');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        const card = page.getByRole('log').getByTestId('work-action-approval');
        await expect.poll(() => readOnlyTools, { timeout: 65000 }).toContain('dory_read');
        await expect(permissions).toBeEnabled();
        expect(readOnlyTools.filter(name => ['workWrite', 'workImport', 'finishAnalysis', 'createWorkReport', 'updateWorkReport'].includes(name))).toEqual([]);
        await expect(card).toHaveCount(0);
        expect(calls).toEqual([]);
        expect(await list()).toHaveLength(0);
        await permissions.click();
        await page.getByRole('option', { name: /Ask before writing/ }).click();
        await expect(permissions).toContainText('Ask before writing');
        await expect(permissions).toBeEnabled();
        await composer.getByRole('textbox').fill('帮我创建一个新的sqlite连接，然后往里面写10条样例数据');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(card).toContainText(name, { timeout: 65000 });
        await expect(card).toContainText('10 sample rows');
        await expect(card).toContainText('If the name is taken');
        await expect(card.getByRole('button', { name: 'Approve and create' })).toBeVisible();
        await expect(composer.getByTestId('work-action-approval')).toHaveCount(0);
        await expect(page.getByTestId('work-response-pending')).toHaveCount(0);
        expect(calls).toEqual(['catalog', 'describe', 'run', 'run']);
        expect(efforts.length).toBeGreaterThanOrEqual(3);
        expect(efforts.every(value => value === 'high')).toBeTruthy();
        expect(observed[0]).toContain('connection.createLocalSample');
        expect(observed[1]).toContain('inputSchema');
        expect(observed[2]).toContain('count (invalid_type)');
        expect(observed[3]).toContain('pending');
        expect(await list()).toHaveLength(0);
        const chatId = new URL(page.url()).searchParams.get('chat');
        expect(chatId).toBeTruthy();
        const headerStatus = page.getByTestId('work-header').getByRole('status');
        const completion = page.getByRole('log').getByTestId('chat-completion');
        const pending = completion.filter({ hasText: 'This turn requested approval.' });
        // The corrected input supersedes the failed preflight, but the write still needs an actual receipt.
        await expect(pending).toHaveCount(0);
        const earlierCompletions = await completion.count();
        const expectDecision = async (status: 'completed' | 'aborted') => {
            const approved = status === 'completed';
            await expect(headerStatus).toHaveText(approved ? /^Completed\b/ : /^Stopped\b/);
            await expect(pending).toHaveCount(0);
            await expect(completion).toHaveCount(earlierCompletions);
            await expect(completion.filter({ hasText: 'Turn stopped' })).toHaveCount(0);
            await expect(completion.getByRole('button', { name: 'Continue unfinished steps' })).toHaveCount(0);
            const { data } = await (await page.request.get('/api/chat/session/' + chatId)).json();
            expect(data.messages.at(-1)).toMatchObject({
                role: 'assistant',
                metadata: { responseStatus: status, completion: { status, canContinue: false, unfinished: expect.not.arrayContaining(['APPROVAL_PENDING']) } },
            });
            const { works } = await (await page.request.get('/api/data-agent')).json();
            expect(works).toContainEqual(expect.objectContaining({ id: chatId, status: approved ? 'completed' : 'stopped' }));
        };
        await page.getByTestId('approve-work-action').click();
        await expect(card).toContainText('Verified rows · 10');
        await expectDecision('completed');
        await expect.poll(async () => (await list()).length).toBe(1);
        const [connection] = await list();
        expect(connection.name).toBe(name);
        const check = await page.request.post('/api/actions/execute', {
            data: { actionId: 'query.readOnlyExecute', input: { connectionId: connection.id, database: 'main', sql: 'SELECT count(*) AS total FROM samples' } },
        });
        expect(await check.json()).toMatchObject({ ok: true, data: { results: [[{ total: 10 }]] } });
        await page.reload();
        await expect(card).toContainText('Verified rows · 10');
        await expectDecision('completed');
        await expect(card.getByRole('link')).toHaveAttribute('href', new RegExp('/' + connection.id + '/explorer'));
        await expect(page.getByTestId('approve-work-action')).toHaveCount(0);
        await expect(picker).toContainText('High');
        await picker.click();
        await page.getByRole('button', { name: 'Reset to model default' }).click();
        await expect(picker).toContainText('Default');
        await page.keyboard.press('Escape');
        const releaseStatus = Promise.withResolvers<void>();
        await page.route('**/api/chat/work-writes', async route => {
            if (route.request().postDataJSON().action === 'status') await releaseStatus.promise;
            await route.continue();
        });
        try {
            await page.reload();
            await expect(picker).toContainText('Default');
            efforts.length = 0;
            nextName = 'Decline ' + randomUUID().slice(0, 8);
            await composer.getByRole('textbox').fill('再创建一个新的 SQLite 连接，写入10条样例数据');
            await expect(composer.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
        } finally {
            releaseStatus.resolve();
        }
        await expect(permissions).toContainText('Ask before writing');
        await page.unroute('**/api/chat/work-writes');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect(card.filter({ hasText: nextName })).toBeVisible();
        await expect(card.first()).toContainText('Verified rows · 10');
        await expect(card.last()).toContainText(nextName);
        expect(efforts.length).toBeGreaterThan(0);
        expect(efforts.every(value => value === undefined)).toBeTruthy();
        await expect(pending).toHaveCount(0);
        const callsBeforeRejection = calls.length;
        await page.getByTestId('reject-work-action').click();
        await expect(card.filter({ hasText: 'Rejected' })).toBeVisible();
        await expectDecision('aborted');
        await page.reload();
        await expect(card.first()).toContainText('Verified rows · 10');
        await expect(card.last()).toContainText('Rejected');
        await expectDecision('aborted');
        expect(calls).toHaveLength(callsBeforeRejection);
        expect(await list()).toHaveLength(1);

        await permissions.click();
        await page.getByRole('option', { name: /Full access/ }).click();
        await expect(permissions).toContainText('Full access');
        await expect(composer.getByRole('textbox')).toHaveAttribute('contenteditable', 'true');
        nextName = name;
        observed.length = 0;
        await composer.getByRole('textbox').fill('再创建一个新的 SQLite 连接，写入10条样例数据');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        const renamed = card.filter({ hasText: name + ' (2)' });
        await expect(renamed).toContainText('Verified rows · 10');
        await expect(renamed).toContainText('Dory added a suffix');
        await expect(page.getByTestId('approve-work-action')).toHaveCount(0);
        await expect.poll(() => observed.at(-1)).toContain('success');
        expect(JSON.parse(observed[1])).toContain('"requiresConfirmation":false');
        expect(observed[2]).toContain(name + ' (2)');
        expect(await list()).toHaveLength(2);

        // The new connection must not reset Full access or trigger a second approval for project management.
        await expect(permissions).toContainText('Full access');
        await expect(composer.getByRole('textbox')).toHaveAttribute('contenteditable', 'true');
        projectInput = { name: 'Project ' + randomUUID().slice(0, 8), connectionIds: [connection.id] };
        observed.length = 0;
        await composer.getByRole('textbox').fill('Create a Work project called ' + projectInput.name + ' using ' + name);
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => observed.at(-1)).toContain('success');
        expect(JSON.parse(observed[1])).toContain('"requiresConfirmation":false');
        expect(observed[2]).toContain('work.project.create');
        await expect(card.filter({ hasText: 'Create project' })).toContainText('Completed');
        await expect(page.getByTestId('approve-work-action')).toHaveCount(0);
        const { projects } = await (await page.request.get('/api/data-agent')).json();
        expect(projects).toContainEqual(expect.objectContaining(projectInput));

        await expect(permissions).toBeEnabled();
        await permissions.click();
        await page.getByRole('option', { name: /Read only/ }).click();
        await expect(permissions).toContainText('Read only');
        await expect(permissions).toBeEnabled();
        await page.reload();
        await expect(permissions).toContainText('Read only');
        await expect(permissions).toBeEnabled();
        projectInput = { ...projectInput, name: 'Blocked ' + randomUUID().slice(0, 8) };
        readOnlyTools = [];
        observed.length = 0;
        await composer.getByRole('textbox').fill('Create a Work project called ' + projectInput.name + ' using ' + name);
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => readOnlyTools).toContain('dory_read');
        await expect(permissions).toBeEnabled();
        expect(readOnlyTools).not.toContain('workWrite');
        expect(observed).toEqual([]);
        await expect(page.getByTestId('approve-work-action')).toHaveCount(0);
        expect((await (await page.request.get('/api/data-agent')).json()).projects).not.toContainEqual(expect.objectContaining(projectInput));

        await composer.getByRole('textbox').fill('保存这个报告');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => reportTools).toContain('createWorkReport');
        expect(reportTools.filter(name => ['dory_write', 'workWrite', 'workImport', 'pluginWrite', 'finishAnalysis'].includes(name))).toEqual([]);
        const reports = async () => (await (await page.request.get('/api/work-documents')).json()).documents;
        await expect.poll(reports).toEqual([expect.objectContaining({ title: report.title, status: 'ready' })]);
        const [created] = await reports();
        savedReport = created;
        await expect(permissions).toBeEnabled();
        reportTools = [];
        await composer.getByRole('textbox').fill('补充审核说明并保存这个报告');
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        await expect.poll(() => reportTools).toContain('updateWorkReport');
        expect(reportTools).not.toContain('createWorkReport');
        await page.getByTestId('work-review-report').last().click();
        await page.getByTestId('report-review-open').first().click();
        await expect(page.getByRole('dialog')).toContainText('Reviewed.');
        expect((await reports())[0].revision).toBe(created.revision);
        await page.getByTestId('report-review-confirm').click();
        await expect.poll(reports).toEqual([expect.objectContaining({ id: created.id, status: 'ready', revision: created.revision + 1 })]);
        await expect(permissions).toContainText('Read only');
        await expect(page.getByTestId('approve-work-action')).toHaveCount(0);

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
            expect(await writer.invoke('dory_write', insert)).toMatchObject({ error: { code: 'ACTION_RESOURCE_FORBIDDEN' } });
            const access = await page.request.patch('/api/organization/ai-providers/write-policy', { data: { organizationId: org.id, writable: true, allowFull: false } });
            expect(access.ok(), await access.text()).toBeTruthy();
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

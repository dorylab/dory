import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';
import { dismissFirstVisitAlbum } from '../e2e/helpers/navigation';

test('DuckDB copies can share the source or become independent writable Work targets', async ({ page, baseURL }) => {
    await page.context().setExtraHTTPHeaders({ origin: baseURL! });
    const signup = await page.request.post('/api/auth/sign-up/email', { data: { name: 'Owner', email: randomUUID() + '@example.test', password: 'Example-password-12345' } });
    expect(signup.ok()).toBeTruthy();
    const [org] = await (await page.request.get('/api/auth/organization/list')).json();
    await page.request.post('/api/auth/organization/set-active', { data: { organizationId: org.id } });
    const list = async () => {
        const response = await page.request.post('/api/actions/execute', { data: { actionId: 'connection.list', input: {} } });
        return (await response.json()).data.connections.map((item: { connection: unknown }) => item.connection) as { id: string; name: string; path: string; database: string }[];
    };
    const [source] = await list();
    expect(source?.name).toBe('Hacker News Demo');
    await page.goto('/' + org.slug + '/connections');
    await dismissFirstVisitAlbum(page);
    const duplicate = async (file: boolean) => {
        await page.locator(`[data-connection-id="${source.id}"]`).first().click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByRole('combobox')).toHaveText('Connection settings only');
        if (file) {
            await dialog.getByRole('combobox').click();
            await page.getByRole('option', { name: 'Connection and database file' }).click();
        }
        await dialog.getByRole('button', { name: 'Duplicate' }).click();
        await expect(dialog).toBeHidden();
    };
    await duplicate(false);
    expect((await list()).find(item => item.id !== source.id)?.path).toBe(source.path);
    await duplicate(true);
    const independent = (await list()).find(item => item.path !== source.path);
    expect(independent?.database).toBe('workspace');

    let target = '';
    const model = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        const base = { id: 'copy', created: 1, model: 'fixture' };
        const message = { role: 'assistant', content: 'DuckDB copy' };
        if (!body.stream)
            return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...base, choices: [{ index: 0, message, finish_reason: 'stop' }] }));
        const run = body.messages.at(-1).role === 'user';
        const args = target
            ? {
                  connectionId: target,
                  database: 'workspace',
                  operations: [
                      { kind: 'createTable', schema: 'hacker_news', table: 'sample_stories', columns: [{ name: 'id', type: 'integer' }] },
                      { kind: 'insert', schema: 'hacker_news', table: 'sample_stories', columns: ['id'], rows: [[1], [2], [3]] },
                  ],
              }
            : { operation: 'run', actionId: 'connection.duplicate', input: { id: source.id, copyDatabase: true } };
        const call = { index: 0, id: 'call_' + randomUUID(), type: 'function', function: { name: target ? 'workWrite' : 'dory_write', arguments: JSON.stringify(args) } };
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const choice of [
            { index: 0, delta: run ? { role: 'assistant', tool_calls: [call] } : message, finish_reason: null },
            { index: 0, delta: {}, finish_reason: run ? 'tool_calls' : 'stop' },
        ])
            res.write('data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [choice] }) + '\n\n');
        res.end('data: [DONE]\n\n');
    });
    model.listen(3472, '127.0.0.1');
    await once(model, 'listening');
    try {
        await page.goto('/' + org.slug + '/work?knowledgeMode=none');
        const composer = page.getByTestId('agent-composer');
        await expect(composer.getByRole('button', { name: 'AI model', exact: true })).toBeEnabled();
        await expect(composer.getByRole('combobox', { name: /AI permissions/ })).toHaveText('Ask before writing');
        const send = async (prompt: string) => {
            await expect(composer.getByRole('textbox')).toHaveAttribute('contenteditable', 'true');
            await composer.getByRole('textbox').fill(prompt);
            const submit = composer.getByRole('button', { name: 'Send', exact: true });
            await expect(submit).toBeEnabled();
            await submit.click();
        };
        await send('Create an independent writable DuckDB copy of Hacker News Demo');
        const card = page.getByTestId('work-action-approval');
        await expect(card).toContainText('Create a writable DuckDB copy');
        expect(await list()).toHaveLength(3);
        await card.getByTestId('approve-work-action').click();
        await expect(card).toContainText('Completed');
        const copy = (await list()).find(item => item.path !== source.path && item.id !== independent?.id)!;
        expect(copy.path).not.toBe(independent?.path);
        await expect(card).toContainText(copy.name);
        target = copy.id;
        await send('In the new writable copy create hacker_news.sample_stories with integer id and insert 1, 2, 3.');
        const batch = page.getByTestId('work-write-batch');
        await expect(batch).toContainText('sample_stories');
        await batch.getByRole('button', { name: /Approve/ }).click();
        await expect(batch).toHaveAttribute('data-state', 'success');
        const verify = async (connectionId: string, sql: string, total: number) => {
            const response = await page.request.post('/api/actions/execute', {
                data: { actionId: 'query.readOnlyExecute', input: { connectionId, sql } },
            });
            expect(await response.json()).toMatchObject({ ok: true, data: { results: [[{ total }]] } });
        };
        await verify(copy.id, 'SELECT count(*)::INTEGER AS total FROM hacker_news.sample_stories', 3);
        await verify(copy.id, 'SELECT count(*)::INTEGER AS total FROM hacker_news.top_rankings', 360000);
        const checkTable = "SELECT count(*)::INTEGER AS total FROM information_schema.tables WHERE table_schema = 'hacker_news' AND table_name = 'sample_stories'";
        await verify(source.id, checkTable, 0);
        await verify(independent!.id, checkTable, 0);
    } finally {
        model.close();
    }
});

import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { expect, test } from '@playwright/test';

import { dismissFirstVisitAlbum } from '../e2e/helpers/navigation';

test('a model that promises approval in prose cannot invent a Work card or complete a write', async ({ page, baseURL }, testInfo) => {
    const prompt = "请向当前 SQLite 数据源 main 库的 REVINFO 表插入一条测试记录，id 为 222，note 为 'approval-demo'。请使用写入工具提交审批，等我审批再执行。请用中文简短回复。";
    const claim = '已为您准备向 main 库 REVINFO 表插入测试记录的写入请求，将提交审批流程。请在 Work 卡片中查看并审批后执行。';
    const choices: unknown[] = [];
    const model = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        const base = { id: 'approval', created: 1, model: 'fixture' };
        if (!body.stream) {
            const message = { role: 'assistant', content: 'Approval test (Pending approval)' };
            return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...base, choices: [{ index: 0, message, finish_reason: 'stop' }] }));
        }
        choices.push(body.tool_choice);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        // This provider ignores tool_choice. Even a split claim must never reach the browser.
        for (const content of [claim.slice(0, 16), claim.slice(16), '']) {
            const choice = { index: 0, delta: { role: 'assistant', content }, finish_reason: content ? null : 'stop' };
            res.write('data: ' + JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [choice] }) + '\n\n');
        }
        res.end('data: [DONE]\n\n');
    });
    model.listen(3472, '127.0.0.1');
    await once(model, 'listening');
    try {
        await page.context().setExtraHTTPHeaders({ origin: baseURL! });
        const signup = await page.request.post('/api/auth/sign-up/email', {
            data: { name: 'Approval', email: randomUUID() + '@example.test', password: 'Example-password-12345' },
        });
        expect(signup.ok()).toBeTruthy();
        const [org] = await (await page.request.get('/api/auth/organization/list')).json();
        await page.request.post('/api/auth/organization/set-active', { data: { organizationId: org.id } });
        const path = testInfo.outputPath('approval.sqlite');
        const sqlite = new DatabaseSync(path);
        sqlite.exec('CREATE TABLE REVINFO(id integer primary key, note text not null)');
        sqlite.close();
        const connection = {
            type: 'sqlite',
            engine: 'sqlite',
            name: 'Approval test',
            path,
            database: 'main',
            host: null,
            port: null,
            status: 'Connected',
            environment: 'test',
            tags: 'blue',
        };
        const created = await page.request.post('/api/actions/execute', {
            data: { actionId: 'connection.create', input: { payload: { connection, identities: [], ssh: null } } },
        });
        const { id: source } = (await created.json()).data.connection;
        await page.goto('/' + org.slug + '/work?sources=' + source + '&connectionMode=manual&knowledgeMode=none');
        await dismissFirstVisitAlbum(page);
        const composer = page.getByTestId('agent-composer');
        await expect(composer.getByRole('combobox', { name: /AI permissions/ })).toHaveText('Ask before writing');
        await composer.getByRole('textbox').fill(prompt);
        // Capture the server stream before Chromium can discard the completed SSE body.
        let stream = '';
        await page.route('**/api/chat', async route => {
            const response = await route.fetch();
            stream = await response.text();
            await route.fulfill({ response });
        });
        await composer.getByRole('button', { name: 'Send', exact: true }).click();
        const log = page.getByRole('log');
        const check = async () => {
            await expect(log).toContainText('未查到这次请求的审批记录');
            await expect(log).not.toContainText('请在 Work 卡片中查看并审批');
            await expect(log.getByTestId('work-write-batch').or(log.getByTestId('work-action-approval'))).toHaveCount(0);
            await expect(log.getByRole('button', { name: 'Continue unfinished steps' })).toHaveCount(0);
            await expect(page.getByTestId('work-header').getByRole('heading')).toHaveText('Approval test');
            await expect(page.getByTestId('work-header').getByRole('status')).not.toHaveText(/^Completed\b/);
        };
        await check();
        expect(choices).toEqual(['required']);
        expect(stream).not.toContain(claim.slice(0, 16));
        expect(stream).toContain('APPROVAL_NOT_SUBMITTED');
        const id = new URL(page.url()).searchParams.get('chat');
        const { data } = await (await page.request.get('/api/chat/session/' + id)).json();
        expect(data.messages.at(-1).metadata.completion).toMatchObject({ unfinished: expect.arrayContaining(['APPROVAL_NOT_SUBMITTED']), canContinue: false });
        expect(JSON.stringify(data.messages.at(-1))).not.toContain(claim.slice(0, 16));
        await page.reload();
        await check();
        expect(choices).toHaveLength(1);
        const actual = new DatabaseSync(path, { readOnly: true });
        expect(actual.prepare('SELECT * FROM REVINFO').all()).toEqual([]);
        actual.close();
    } finally {
        model.closeAllConnections();
        model.close();
    }
});

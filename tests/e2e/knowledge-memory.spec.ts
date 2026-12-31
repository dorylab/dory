import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';
import Database from 'better-sqlite3';

async function action<T>(page: Page, actionId: string, input: Record<string, unknown>, confirmationToken?: string) {
    const response = await page.request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
    const body = await response.json();
    expect(body.ok, actionId + ' ' + body.message).toBe(true);
    return body.data as T;
}

type Document = { contentText: string; revision: number };
const test = base.extend<{ orders: { connectionId: string; name: string; read: (model?: string) => Promise<Document | null> } }>({
    orders: async ({ page }, use) => {
        const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-memory-'));
        const file = path.join(directory, 'orders.sqlite');
        const name = 'Orders ' + randomUUID();
        let connectionId: string | undefined;

        try {
            const sqlite = new Database(file);
            sqlite.exec("CREATE TABLE orders(status text); INSERT INTO orders VALUES ('paid'),('pending')");
            sqlite.close();
            const created = await action<{ connection: { id: string } }>(page, 'connection.create', {
                payload: { connection: { name, type: 'sqlite', engine: 'sqlite', database: 'main', path: file } },
            });
            connectionId = created.connection.id;
            const read = (knowledgeModelId?: string) => action<Document | null>(page, 'knowledge.readMemory', { connectionId, knowledgeModelId });
            expect(await read()).toBeNull();

            await use({ connectionId, name, read });
        } finally {
            try {
                if (connectionId) await action(page, 'connection.delete', { id: connectionId }, 'connection.delete');
            } finally {
                await rm(directory, { recursive: true, force: true });
            }
        }
    },
});
test.describe.configure({ timeout: 240_000 });

test('historical connection entries restore privately and preserve scoped team editions', async ({ page, orders }) => {
    const { connectionId, name, read } = orders;
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/\/[^/]+\/connections$/);
    const open = async () => {
        await page.getByTestId('connection-card').filter({ hasText: name }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Historical memories' }).click();
    };
    const dialog = page.getByRole('dialog', { name: 'Historical memories' });
    const editor = dialog.getByRole('textbox', { name: 'Personal memory' });
    const original = 'Use paid_at for revenue.\n\nPrivate detail only.';
    await action(page, 'knowledge.saveMemory', { connectionId, contentText: original, origin: 'manual', expectedRevision: null, requestId: randomUUID() });
    await open();
    await expect(editor).toHaveValue(original);
    await expect(dialog.getByRole('button', { name: 'Learn from SQL history' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: /Version history · v1/ })).toBeVisible();
    await editor.fill('Second draft');
    await dialog.getByRole('button', { name: 'Save to personal memory' }).click();
    await dialog.getByRole('button', { name: /Version history · v2/ }).click();
    await dialog.getByRole('combobox', { name: 'Version history' }).click();
    await page.getByRole('option', { name: /^v1/ }).click();
    await dialog.getByRole('button', { name: 'Restore as a new version' }).click();
    await expect(editor).toHaveValue(original);
    await expect(dialog.getByRole('button', { name: /Version history · v3/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();

    const model = await action<{ id: string }>(page, 'knowledge.create', { name, connectionIds: [connectionId] });
    const knowledgeModelId = model.id;
    try {
        await action(page, 'knowledge.publishMemory', {
            connectionId,
            knowledgeModelId,
            selection: 'Use paid_at for revenue.',
            personalRevision: 3,
            expectedRevision: null,
            requestId: randomUUID(),
        });
        await open();
        await dialog.getByRole('button', { name: 'Team memory' }).click();
        await expect(dialog.getByRole('button', { name: 'Publish to team' })).toHaveCount(0);
        await expect(dialog.getByRole('button', { name: /Version history · v1/ })).toBeVisible();
        expect(await read(knowledgeModelId)).toMatchObject({ revision: 1, contentText: 'Use paid_at for revenue.' });
        await page.keyboard.press('Escape');
    } finally {
        await action(page, 'knowledge.delete', { knowledgeModelId }, 'knowledge.delete');
    }
});

test('SQL Console does not learn from manually entered repeated SQL', async ({ page, orders }) => {
    const { connectionId, read } = orders;
    const original = 'Use paid_at for revenue.';
    await action(page, 'knowledge.saveMemory', { connectionId, contentText: original, origin: 'manual', expectedRevision: null, requestId: randomUUID() });
    const active = (await (await page.request.get('/api/auth/get-session')).json()).session.activeOrganizationId;
    const organizations: { id: string; slug: string }[] = await (await page.request.get('/api/auth/organization/list')).json();
    const org = organizations.find(item => item.id === active)?.slug;
    expect(org).toBeTruthy();
    const content = "SELECT count(*) AS paid_orders FROM orders WHERE status = 'paid'";
    const tab = await action<{ tabId: string }>(page, 'tab.create', { connectionId, content });
    await page.addInitScript(({ id, tabId }) => localStorage.setItem('sqlconsole:activeTabId:' + id, tabId), { id: connectionId, tabId: tab.tabId });
    await page.goto('/' + org + '/' + connectionId + '/sql-console', { waitUntil: 'domcontentloaded', timeout: 150_000 });
    await expect(page.getByTestId('run-query')).toBeEnabled({ timeout: 60000 });
    const events: string[] = [];
    page.on('request', r => {
        if (r.url().endsWith('/api/actions/execute')) events.push(r.postDataJSON()?.actionId);
    });
    for (let execution = 0; execution < 3; execution++) {
        const response = page.waitForResponse(r => r.url().endsWith('/api/sql-console/query/stream'));
        await page.getByTestId('run-query').click();
        const stream = await response;
        expect(stream.ok()).toBeTruthy();
        await stream.finished();
        await expect(page.getByTestId('run-query')).toBeEnabled();
    }
    await expect(page.getByTestId('candidate')).toHaveCount(0);
    expect(events).not.toContain('knowledge.suggestMemory');
    expect(await read()).toMatchObject({ revision: 1, contentText: original });
});

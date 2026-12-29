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

async function runConsoleQuery(page: Page) {
    const suggestion = page.waitForResponse(
        response => response.url().endsWith('/api/actions/execute') && response.request().postDataJSON()?.actionId === 'knowledge.suggestMemory',
        { timeout: 60000 },
    );
    await page.getByTestId('run-query').click();
    const body = await (await suggestion).json();
    expect(body.ok, body.message).toBe(true);
    return body.data as { text: string } | null;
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

test('connection memory works without a knowledge base, restores privately and publishes only a selection', async ({ page, orders }) => {
    const { connectionId, name, read } = orders;
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/\/[^/]+\/connections$/);
    const open = async () => {
        await page.getByTestId('connection-card').filter({ hasText: name }).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Connection memory' }).click();
    };
    const dialog = page.getByRole('dialog', { name: 'Memory.md' });
    const editor = dialog.getByRole('textbox', { name: 'Personal memory' });
    const original = 'Use paid_at for revenue.\n\nPrivate detail only.';
    await open();
    await expect(editor).toHaveValue('');
    await expect(dialog.getByRole('button', { name: 'Team memory' })).toHaveCount(0);
    await editor.fill(original);
    await dialog.getByRole('button', { name: 'Save to personal memory' }).click();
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
        await open();
        await dialog.getByRole('button', { name: 'Team memory' }).click();
        const selection = dialog.getByRole('textbox');
        await selection.focus();
        await selection.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(0, field.value.indexOf('\n') - 1));
        await selection.press('Shift+ArrowRight');
        await expect(selection).toHaveJSProperty('selectionEnd', original.indexOf('\n'));
        const publish = dialog.getByRole('button', { name: 'Publish to team' });
        await expect(publish).toBeEnabled();
        const diff = dialog.locator('[data-dory-code-block]');
        await expect(diff).toContainText('Use paid_at for revenue.');
        await expect(diff).not.toContainText('Private detail only.');
        expect(await read(knowledgeModelId)).toBeNull();
        await publish.click();
        await expect(dialog.getByRole('button', { name: /Version history · v1/ })).toBeVisible();
        expect(await read(knowledgeModelId)).toMatchObject({ revision: 1, contentText: 'Use paid_at for revenue.' });
        await page.keyboard.press('Escape');
    } finally {
        await action(page, 'knowledge.delete', { knowledgeModelId }, 'knowledge.delete');
    }
});

test('SQL Console offers a repeated condition once and saves only after review', async ({ page, orders }) => {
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
    const notice = page.getByTestId('memory-suggestion');
    for (let execution = 1; execution <= 2; execution++) {
        expect(await runConsoleQuery(page)).toBeNull();
        await expect(notice).toHaveCount(0);
    }
    const condition = "orders.status = 'paid'";
    expect((await runConsoleQuery(page))?.text).toContain(condition);
    await expect(notice).toContainText(condition);
    expect(await read()).toMatchObject({ revision: 1, contentText: original });
    await notice.getByRole('button', { name: 'View details' }).click();
    const review = page.getByRole('dialog', { name: 'Save to personal memory' });
    await review.getByRole('textbox').fill('Check ' + condition + ' when calculating paid orders.');
    await review.getByRole('button', { name: 'Save to personal memory' }).click();
    await expect(notice).toHaveCount(0);
    expect(await read()).toMatchObject({ revision: 2, contentText: original + '\n\nCheck ' + condition + ' when calculating paid orders.' });
    expect(await runConsoleQuery(page)).toBeNull();
});

test('history learning shows samples before generation and commits only the selected edit', async ({ page, orders }) => {
    const { connectionId, name, read } = orders;
    let calls = 0;
    await page.route('**/api/ai/availability**', route => route.fulfill({ json: { status: 'ready', canManage: true } }));
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId === 'knowledge.previewMemoryLearning') {
            expect(input).toEqual({ connectionId, days: 30 });
            return route.fulfill({
                json: {
                    ok: true,
                    data: {
                        token: 'preview',
                        model: 'Offline fixture',
                        queries: [{ database: 'main', sql: 'select count(*) from orders', occurrences: 10 }],
                        memory: '',
                        total: 10,
                        inputTokens: 350,
                        outputTokens: 1500,
                    },
                },
            });
        }
        if (actionId === 'knowledge.generateMemoryLearning') {
            calls++;
            expect(input).toEqual({ connectionId, token: 'preview' });
            return route.fulfill({
                json: {
                    ok: true,
                    data: {
                        revision: null,
                        contentText: '',
                        updates: [
                            { oldText: '', newText: 'Revenue uses payment date.', reason: 'Payment timestamp' },
                            { oldText: '', newText: 'Exclude test orders.', reason: 'Test filter' },
                        ],
                    },
                },
            });
        }
        return route.fallback();
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/\/[^/]+\/connections$/);
    await page.getByTestId('connection-card').filter({ hasText: name }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Connection memory' }).click();
    const dialog = page.getByRole('dialog', { name: 'Memory.md' });
    await dialog.getByRole('button', { name: 'Learn from SQL history' }).click();
    await dialog.getByRole('button', { name: 'Preview samples' }).click();
    await expect(dialog).toContainText('select count(*) from orders');
    expect(calls).toBe(0);
    await dialog.getByRole('button', { name: 'Confirm and generate' }).click();
    await dialog.getByRole('checkbox').first().click();
    await dialog.getByRole('textbox', { name: 'Payment timestamp' }).fill('Use paid_at for revenue.');
    expect(calls).toBe(1);
    expect(await read()).toBeNull();
    await dialog.getByRole('button', { name: 'Save selected (1)' }).click();
    await expect(dialog.getByRole('textbox', { name: 'Personal memory' })).toHaveValue('Use paid_at for revenue.');
    expect(await read()).toMatchObject({ revision: 1, contentText: 'Use paid_at for revenue.' });
    expect(calls).toBe(1);
});

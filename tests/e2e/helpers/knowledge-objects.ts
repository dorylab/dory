import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import Database from 'better-sqlite3';

export async function verifyObjectKnowledge(page: Page) {
    page.setDefaultTimeout(30_000);
    page.setDefaultNavigationTimeout(120_000);
    async function action<T>(actionId: string, input: Record<string, unknown>, confirmationToken?: string): Promise<T> {
        const response = await page.request.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        expect(body.ok, actionId + ' ' + body.message).toBe(true);
        return body.data;
    }

    const panel = page.getByTestId('knowledge-objects-panel');
    const object = page.getByTestId('object-knowledge');
    const document = page.getByTestId('object-document');
    const tree = page.getByRole('navigation', { name: 'Directory' });
    const dialog = page.getByRole('dialog');
    const history = page.getByRole('dialog', { name: 'Historical memories' });
    const openHistory = async () => {
        await object.getByRole('button', { name: 'More', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Historical memories' }).click();
        await expect(history).toBeVisible();
    };
    const closeHistory = async () => {
        await page.keyboard.press('Escape');
        await expect(history).toBeHidden();
    };
    const writeDoc = async (title: string, shortcut = false) => {
        await document.getByRole('textbox').fill('# ' + title);
        if (shortcut) await document.getByRole('textbox').press('Control+s');
        else await document.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(document.getByRole('heading', { name: title, exact: true })).toBeVisible();
    };
    const chooseModel = async (name: string) => {
        const picker = page.getByRole('combobox', { name: 'Choose a knowledge base' });
        await picker.click();
        await page.getByRole('option', { name, exact: true }).click();
        await expect(picker).toContainText(name, { timeout: 30_000 });
        await expect(object).toBeVisible({ timeout: 30_000 });
    };

    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-objects-'));
    const file = path.join(directory, 'sales.sqlite');
    const suffix = randomUUID().slice(0, 8);
    const sales = 'Sales ' + suffix;
    const finance = 'Finance ' + suffix;
    const modelIds: string[] = [];
    let connectionId: string | undefined;
    try {
        const db = new Database(file);
        db.exec('CREATE TABLE orders(status text, amount integer); CREATE TABLE returns(order_id integer); CREATE TABLE customers(id integer)');
        db.close();
        const created = await action<{ connection: { id: string } }>('connection.create', {
            payload: { connection: { name: 'Orders ' + suffix, type: 'sqlite', engine: 'sqlite', database: 'main', path: file } },
        });
        connectionId = created.connection.id;
        await page.waitForURL(/\/[^/]+\/(?:connections|work)$/);
        const organization = new URL(page.url()).pathname.split('/')[1];
        const table = '/' + organization + '/' + connectionId + '/explorer/database/main/table/orders';
        const openTable = async () => {
            await page.goto(table, { waitUntil: 'domcontentloaded' });
            // The server renders the tab bar before the explorer has hydrated and fetched its first page.
            await expect(page.getByRole('tabpanel', { name: 'Data', exact: true }).getByText('No data', { exact: true })).toBeVisible({ timeout: 60_000 });
            const tab = page.getByTestId('table-subtabs-footer').getByRole('tab', { name: 'Knowledge', exact: true });
            await tab.click();
            await expect(tab).toHaveAttribute('aria-selected', 'true');
        };
        await openTable();
        await expect(page.getByRole('button', { name: 'Add to knowledge base' })).toBeVisible();
        await expect(object.getByText('No memories apply here yet.')).toHaveCount(0);
        await expect(page.getByTestId('learned-experience')).toHaveCount(0);
        await expect(object.getByRole('button', { name: 'Add documentation' })).toHaveCount(0);
        await expect(object.locator('summary')).toHaveCount(0);
        for (const name of [sales, finance]) {
            const model = await action<{ id: string }>('knowledge.create', { name, connectionIds: [connectionId] });
            modelIds.push(model.id);
        }
        const salesUrl = '/' + organization + '/knowledge/' + modelIds[0];
        const dictionary = tree.getByRole('button', { name: 'Data dictionary', exact: true });
        const ordersNode = tree.getByRole('button', { name: 'orders', exact: true });
        const scope = { connectionId, knowledgeModelId: modelIds[0] };
        const index = () =>
            action<{ target: { table: string | null; database: string }; shared: boolean; personal: boolean; memoryCount: number; hasDocument: boolean }[]>(
                'knowledge.listObjects',
                scope,
            );
        const addObjects = async (...names: string[]) => {
            await panel.getByRole('button', { name: 'Add databases and tables' }).click();
            for (const name of names) await dialog.getByRole('checkbox', { name, exact: true }).check();
            await dialog.getByRole('button', { name: 'Add', exact: true }).click();
            await expect(dialog).toBeHidden({ timeout: 30000 });
        };
        const requests: string[] = [];
        page.on('request', request => {
            if (request.method() === 'POST' && request.url().endsWith('/api/actions/execute')) requests.push(request.postDataJSON().actionId);
        });
        await page.goto(salesUrl, { waitUntil: 'domcontentloaded' });
        await dictionary.click({ timeout: 60_000 });
        await expect(tree.getByRole('button', { name: 'Memory', exact: true })).toHaveCount(0);
        await addObjects('main');
        await expect(object.getByRole('heading', { name: 'main', exact: true })).toBeVisible();
        expect((await index()).filter(item => item.target.table)).toHaveLength(0);
        await dictionary.click();
        await addObjects('orders');
        await expect(object.getByRole('heading', { name: 'orders', exact: true })).toBeVisible();
        await page.reload();
        await expect(ordersNode).toHaveAttribute('aria-current', 'page');
        await expect(document.getByRole('button', { name: 'Add documentation' })).toBeVisible();
        expect((await index()).find(item => item.target.table === 'orders')).toMatchObject({ hasDocument: false, memoryCount: 0, shared: true });
        expect(requests).not.toContain('knowledge.describeObject');
        expect(requests).not.toContain('knowledge.suggestMemory');
        await object.locator('summary').filter({ hasText: 'Columns' }).click();
        await expect(object.getByRole('cell', { name: 'amount' })).toBeVisible();
        await document.getByRole('button', { name: 'Add documentation' }).click();
        await writeDoc('Sales order definition', true);
        await expect(object.getByRole('button', { name: 'Add memory' })).toHaveCount(0);
        await expect(object.getByRole('button', { name: 'Team', exact: true })).toHaveCount(0);
        const personal = 'Exclude test orders from my totals.';
        const target = { connectionId, database: 'main', schema: null, table: 'orders' };
        await action('knowledge.saveObjectMemory', {
            target,
            knowledgeModelId: modelIds[0],
            text: personal,
            visibility: 'personal',
            origin: 'manual',
            requestId: randomUUID(),
            expectedRevision: null,
        });
        await openTable();
        await expect(document.getByRole('heading', { name: 'Sales order definition' })).toBeVisible();
        await expect(object.locator('summary')).toHaveCount(0);
        const operations = 'Operations ' + suffix;
        await page.getByRole('button', { name: 'Add to knowledge base' }).click();
        await dialog.getByRole('combobox', { name: 'Choose a knowledge base' }).click();
        await page.getByRole('option', { name: 'New knowledge base', exact: true }).click();
        await dialog.getByRole('textbox', { name: 'Knowledge base name' }).fill(operations);
        const beforeCreate = requests.length;
        const [response] = await Promise.all([
            page.waitForResponse(r => r.url().endsWith('/api/actions/execute') && r.request().postDataJSON()?.actionId === 'knowledge.create'),
            dialog.getByRole('button', { name: 'Add', exact: true }).click(),
        ]);
        const model = await response.json();
        expect(model.ok, model.message).toBe(true);
        modelIds.push(model.data.id);
        expect(response.request().postDataJSON().input).toMatchObject({
            name: operations,
            connectionIds: [connectionId],
            target: { connectionId, database: 'main', table: 'orders' },
        });
        await expect(dialog).toBeHidden({ timeout: 30_000 });
        await expect(page.getByRole('combobox', { name: 'Choose a knowledge base' })).toContainText(operations);
        await writeDoc('Operations order definition');
        expect(requests.slice(beforeCreate)).not.toContain('knowledge.addObjects');
        await expect(object.getByText(personal)).toHaveCount(0);
        await page.getByRole('button', { name: 'Add to knowledge base' }).click();
        await dialog.getByRole('combobox', { name: 'Choose a knowledge base' }).click();
        await page.getByRole('option', { name: finance, exact: true }).click();
        await dialog.getByRole('button', { name: 'Add', exact: true }).click();
        await writeDoc('Finance order definition');
        await expect(object.getByText(personal)).toHaveCount(0);
        await chooseModel(sales);
        await expect(document.getByRole('heading', { name: 'Sales order definition' })).toBeVisible();
        await document.getByRole('button', { name: 'Edit documentation' }).click();
        await writeDoc('Updated sales definition');
        await openHistory();
        await history.getByRole('listitem').filter({ hasText: personal }).getByRole('button', { name: 'Edit' }).click();
        await dialog.getByRole('combobox', { name: 'Applies to' }).click();
        await page.getByRole('option', { name: /Across knowledge bases/ }).click();
        const editor = page.getByRole('dialog', { name: 'Edit memory' });
        await editor.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(editor).toBeHidden();
        await closeHistory();
        await chooseModel(finance);
        await expect(document.getByRole('heading', { name: 'Finance order definition' })).toBeVisible();
        await openHistory();
        await expect(history.getByText(personal)).toBeVisible();
        await closeHistory();
        await chooseModel(sales);
        await page.getByRole('link', { name: 'Open in knowledge base' }).click();
        await expect(ordersNode).toHaveAttribute('aria-current', 'page');
        await expect(document.getByRole('heading', { name: 'Updated sales definition' })).toBeVisible();
        await openHistory();
        await history.getByRole('listitem').filter({ hasText: personal }).getByRole('button', { name: 'Delete' }).click();
        await page.getByRole('dialog', { name: 'Delete this memory?' }).getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(history).toBeHidden();
        await expect(object.getByText('No memories apply here yet.')).toHaveCount(0);
        await expect(ordersNode).toBeVisible();
        await dictionary.click();
        await addObjects('returns', 'customers');
        await expect(panel.getByRole('table')).toBeVisible();
        await expect(tree.getByRole('button', { name: 'returns', exact: true })).toBeVisible();
        await tree.getByRole('button', { name: 'Orders ' + suffix, exact: true }).click();
        await expect(object.getByRole('columnheader', { name: 'Linked tables' })).toBeVisible();
        await expect(object.getByRole('cell', { name: '3', exact: true })).toBeVisible();
        await expect(object.getByRole('button', { name: 'Connection memory' })).toHaveCount(0);
        await tree.getByRole('button', { name: 'main', exact: true }).click();
        await document.getByRole('button', { name: 'Add documentation' }).click();
        await writeDoc('Sales database overview');
        await page.getByRole('searchbox', { name: 'Search knowledge bases, files, tables or queries' }).fill('orders');
        await tree
            .getByRole('button')
            .filter({ hasText: sales + ' / Orders ' + suffix + ' / main / orders' })
            .click();
        await expect(document.getByRole('heading', { name: 'Updated sales definition' })).toBeVisible();
        const legacy = new URL(page.url());
        legacy.searchParams.set('tab', 'memory');
        await page.goto(legacy.toString());
        await expect(page).toHaveURL(/tab=dictionary/);
        await expect(ordersNode).toHaveAttribute('aria-current', 'page');
        await ordersNode.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Edit documentation' }).click();
        await document.getByRole('textbox').fill('# Unsaved draft');
        await ordersNode.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Remove from shared dictionary' }).click();
        const removeShared = page.getByRole('alertdialog').getByRole('button', { name: 'Remove from shared dictionary' });
        await Promise.all([page.waitForEvent('dialog').then(prompt => prompt.dismiss()), removeShared.click()]);
        await expect(removeShared).toBeEnabled();
        expect((await index()).find(item => item.target.table === 'orders')).toMatchObject({ shared: true, hasDocument: true });
        await Promise.all([page.waitForEvent('dialog').then(prompt => prompt.accept()), removeShared.click()]);
        await expect(page.getByRole('alertdialog')).toBeHidden();
        expect((await index()).find(item => item.target.table === 'orders')).toMatchObject({ personal: true, shared: false, hasDocument: false });
        await expect(ordersNode).toBeVisible();
        await ordersNode.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Add to shared dictionary' }).click();
        await expect(dialog.getByRole('checkbox', { name: 'orders', exact: true })).toBeChecked();
        await dialog.getByRole('button', { name: 'Add', exact: true }).click();
        await expect(dialog).toBeHidden({ timeout: 30_000 });
        await expect(document.getByRole('heading', { name: 'Updated sales definition' })).toBeVisible();
        await document.getByRole('button', { name: 'Relink original document' }).click();
        await expect(document.getByRole('button', { name: 'Edit documentation' })).toBeVisible();
        await expect(ordersNode).toHaveCount(1);
        expect((await index()).find(item => item.target.table === 'orders')).toMatchObject({ personal: true, shared: true, hasDocument: true });
        await ordersNode.click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Remove from my dictionary' }).click();
        await page.getByRole('alertdialog').getByRole('button', { name: 'Remove from my dictionary' }).click();
        await expect(page.getByRole('alertdialog')).toBeHidden();
        await expect(ordersNode).toHaveCount(1);
        expect((await index()).find(item => item.target.table === 'orders')).toMatchObject({ personal: false, shared: true, hasDocument: true });

        // Block the actual SQLite source, leaving Dory's own knowledge store available.
        const busy = new Database(file, { fileMustExist: true });
        try {
            busy.exec('BEGIN EXCLUSIVE');
            await ordersNode.click();
            await object.locator('summary').filter({ hasText: 'Columns' }).click();
            await expect(object.getByText(/Fields unavailable/)).toBeVisible({ timeout: 30_000 });
            await expect(document.getByRole('heading', { name: 'Updated sales definition' })).toBeVisible();
            await document.getByRole('button', { name: 'Edit documentation' }).click();
            await writeDoc('Editable while the source is unavailable');
            await page.reload();
            await expect(document.getByRole('heading', { name: 'Editable while the source is unavailable' })).toBeVisible({ timeout: 30_000 });
        } finally {
            busy.close();
        }
        await object.locator('summary').filter({ hasText: 'Columns' }).click();
        await expect(object.getByRole('cell', { name: 'amount' })).toBeVisible();
    } finally {
        try {
            for (const knowledgeModelId of modelIds) await action('knowledge.delete', { knowledgeModelId }, 'knowledge.delete');
            if (connectionId) await action('connection.delete', { id: connectionId }, 'connection.delete');
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }
}

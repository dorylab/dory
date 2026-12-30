import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { expectAppHealthy, test } from './fixtures';
import { dismissFirstVisitAlbum } from './helpers/navigation';

test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-US' });

async function openFiles(page: Page, format = 'csv') {
    await expect(page.getByRole('button', { name: 'Open Files', exact: true })).toHaveCount(0);
    await page.getByTestId('add-connection').click();
    const picker = page.getByTestId('database-picker');
    for (const id of ['csv', 'tsv', 'excel', 'parquet', 'json']) await expect(picker.getByTestId('database-file-' + id)).toBeVisible();
    await expect(picker.getByTestId('database-file-jsonl')).toHaveCount(0);
    const files = picker.getByTestId('database-file-' + format);
    await picker.getByRole('searchbox').fill(format);
    await expect(picker.getByTestId('database-duckdb')).toHaveCount(0);
    await expect(picker.getByTestId('database-file-parquet')).toHaveCount(0);
    await files.click();
}

async function openRegisteredWorkspace(page: Page, baseURL: string) {
    const headers = { origin: new URL(baseURL).origin };
    const signup = await page.request.post('/api/auth/sign-up/email', {
        headers,
        data: { name: 'File owner', email: 'upload-' + randomUUID() + '@example.test', password: 'Upload-test-12345' },
    });
    expect(signup.status(), await signup.text()).toBe(200);
    const [team] = await (await page.request.get('/api/auth/organization/list')).json();
    const active = await page.request.post('/api/auth/organization/set-active', { headers, data: { organizationId: team.id } });
    expect(active.ok(), await active.text()).toBeTruthy();
    await page.goto('/' + team.slug + '/connections');
    await dismissFirstVisitAlbum(page);
}

for (const login of ['demo', 'sign-in/anonymous']) {
    test(login + ' cannot upload from the browser or the API', async ({ page, baseURL }) => {
        const headers = { origin: new URL(baseURL!).origin };
        const response = await page.request.post('/api/auth/' + login, { headers, data: {} });
        expect(response.ok(), await response.text()).toBeTruthy();
        if (login === 'sign-in/anonymous') {
            const bootstrap = await page.request.post('/api/auth/anonymous/bootstrap', { headers, data: {} });
            expect(bootstrap.ok(), await bootstrap.text()).toBeTruthy();
        }
        const rejected = await page.request.post('/api/local-files/uploads', {
            headers: { ...headers, 'x-dory-upload': '1', 'x-file-name': 'orders.csv' },
            data: 'item,amount\nbook,2\n',
        });
        expect(rejected.status(), await rejected.text()).toBe(403);
        const [team] = await (await page.request.get('/api/auth/organization/list')).json();
        await page.goto('/' + team.slug + '/connections');
        await dismissFirstVisitAlbum(page);
        await openFiles(page);
        const dialog = page.getByRole('dialog');
        await expect(dialog.getByLabel('File Path')).toBeVisible();
        await expect(dialog.locator('input[type="file"]')).toHaveCount(0);
    });
}

test('keeps file cards available after returning from database configuration', async ({ page, baseURL }) => {
    await openRegisteredWorkspace(page, baseURL!);
    await page.getByTestId('add-connection').click();
    const dialog = page.getByTestId('connection-dialog');
    const back = dialog.getByRole('button', { name: 'Back', exact: true });
    await dialog.getByTestId('database-duckdb').click();
    await back.click();
    await expect(dialog.locator('[data-testid^="database-file-"]')).toHaveCount(5);
    await dialog.getByTestId('database-file-csv').click();
    await expect(dialog.locator('input[type="file"]')).toHaveAttribute('accept', '.csv,.parquet,.xlsx,.xlsm,.json,.jsonl,.ndjson,.tsv');
    await back.click();
    await expect(dialog.getByTestId('database-file-parquet')).toBeVisible();
});

test('keeps the dialog mounted when switching file formats and opens JSON and JSON Lines', async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    await openRegisteredWorkspace(page, baseURL!);
    const url = page.url();
    for (const ext of ['json', 'jsonl', 'ndjson']) {
        await page.getByTestId('add-connection').click();
        const dialog = page.getByTestId('connection-dialog');
        await dialog.evaluate(element => element.setAttribute('data-mounted', 'yes'));
        await dialog.getByTestId('database-file-csv').click();
        await expect(dialog.locator('input[type="file"]')).toHaveAttribute('accept', '.csv,.parquet,.xlsx,.xlsm,.json,.jsonl,.ndjson,.tsv');
        await dialog.getByRole('button', { name: 'Back', exact: true }).click();
        await dialog.getByRole('searchbox').fill(ext === 'jsonl' ? 'JSON Lines' : ext);
        await dialog.getByTestId('database-file-json').click();
        await expect(dialog).toHaveAttribute('data-mounted', 'yes');
        const input = dialog.locator('input[type="file"]');
        await expect(input).toHaveAttribute('accept', '.csv,.parquet,.xlsx,.xlsm,.json,.jsonl,.ndjson,.tsv');
        const rows = [{ product: 'kiwi' }, { product: 'melon' }];
        const data = ext === 'json' ? JSON.stringify(rows) : rows.map(row => JSON.stringify(row)).join('\n');
        await input.setInputFiles({ name: 'sales-' + ext + '.' + ext, mimeType: 'application/json', buffer: Buffer.from(data) });
        await expect(dialog.getByLabel('SQL table name')).toHaveValue('data');
        await dialog.getByRole('button', { name: 'Open with DuckDB' }).click();
        await expect(page.locator('[data-cell="1@@product"]')).toContainText('melon', { timeout: 30_000 });
        await page.goto(url);
    }
});

test('groups mixed files into a single DuckDB source by default', async ({ page, baseURL }) => {
    test.setTimeout(90_000);
    await openRegisteredWorkspace(page, baseURL!);
    const url = page.url();
    await openFiles(page);
    const dialog = page.getByRole('dialog');
    await dialog.locator('input[type="file"]').setInputFiles([
        { name: 'orders.csv', mimeType: 'text/csv', buffer: Buffer.from('item,amount\nkiwi,3\n') },
        { name: 'orders.json', mimeType: 'application/json', buffer: Buffer.from('[{"item":"kiwi","colour":"green"}]') },
    ]);
    await expect(dialog.getByRole('checkbox', { name: 'Create a separate data source for each file' })).not.toBeChecked();
    await dialog.getByLabel('Data source name', { exact: true }).fill('Market basket');
    const second = dialog.getByLabel('SQL table name · orders.json');
    await expect(second).toHaveValue('orders_2');
    await second.fill('Orders');
    const save = dialog.getByRole('button', { name: 'Open with DuckDB' });
    await expect(save).toBeDisabled();
    await second.fill('items');
    await save.click();
    await expect(page.locator('[data-cell="0@@item"]')).toContainText('kiwi', { timeout: 45_000 });
    await expect(page.getByText('items', { exact: true }).first()).toBeVisible();
    await page.goto(url);
    const card = page.getByTestId('connection-card').filter({ hasText: 'Market basket' });
    await expect(card).toHaveCount(1);
    await expect(card).toContainText('2 files');
    await expect(card.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
});

test('creates independent sources for multiple files and preserves successful imports on partial failure', async ({ page, baseURL }) => {
    test.setTimeout(120_000);
    await openRegisteredWorkspace(page, baseURL!);
    const url = page.url();
    const dialog = page.getByRole('dialog');
    const input = dialog.locator('input[type="file"]');
    const csv = (name: string) => ({ name: name + '.csv', mimeType: 'text/csv', buffer: Buffer.from('product,amount\n' + name + ',1\n') });
    const card = (name: string) => page.getByTestId('connection-card').filter({ hasText: name });
    await openFiles(page);
    await input.setInputFiles([csv('apples'), csv('pears')]);
    await dialog.getByRole('checkbox', { name: 'Create a separate data source for each file' }).check();
    await dialog.getByLabel('Data source name · pears.csv').fill('winter fruit');
    await dialog.getByRole('button', { name: 'Open with DuckDB' }).click();
    await expect(page.locator('[data-cell="0@@product"]')).toContainText('apples', { timeout: 45_000 });
    const first = page.url();
    await page.goto(url);
    await expect(card('apples')).toHaveCount(1);
    await card('winter fruit').click();
    await expect(page).toHaveURL(/\/sql-console/);
    await page.getByText('data', { exact: true }).first().dblclick();
    await expect(page.locator('[data-cell="0@@product"]')).toContainText('pears', { timeout: 30_000 });
    expect(page.url()).not.toBe(first);
    await page.goto(url);
    await card('apples').getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(input).toHaveJSProperty('multiple', false);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await openFiles(page);
    await input.setInputFiles([csv('grapes'), { ...csv('wrong'), name: 'wrong.txt' }, csv('plums')]);
    await dialog.getByRole('checkbox', { name: 'Create a separate data source for each file' }).check();
    await dialog.getByRole('button', { name: 'Open with DuckDB' }).click();
    await expect(dialog.getByRole('alert')).toContainText('.csv');
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(card('grapes')).toHaveCount(1);
    await expect(card('plums')).toHaveCount(1);
    await expect(card('wrong')).toHaveCount(0);
});

test('opens browser uploads as a table and preserves the current snapshot on incompatible updates', async ({ page, baseURL, appErrors }) => {
    test.setTimeout(120_000);
    await openRegisteredWorkspace(page, baseURL!);
    const url = page.url();
    const name = 'sales-' + Date.now();
    await openFiles(page);
    const dialog = page.getByRole('dialog');
    async function choose(contents: string, compatible = true) {
        await dialog.locator('input[type="file"]').setInputFiles({ name: name + '.csv', mimeType: 'text/csv', buffer: Buffer.from(contents) });
        if (compatible) await expect(dialog.getByLabel('SQL table name')).toHaveValue('data');
    }
    await expect(dialog.locator('input[type="file"]')).toHaveAttribute('accept', '.csv,.parquet,.xlsx,.xlsm,.json,.jsonl,.ndjson,.tsv');
    await dialog.locator('input[type="file"]').setInputFiles({ name: 'wrong.tsv', mimeType: 'text/plain', buffer: Buffer.from('product') });
    await expect(dialog.getByRole('alert')).toContainText('.csv');
    await choose('product,amount\nkiwi,25\n');
    await dialog.getByRole('button', { name: 'Open with DuckDB' }).click();
    await expect(page).toHaveURL(/\/sql-console/, { timeout: 45_000 });
    await expect(page.getByTestId('data-preview-pagination')).toBeVisible({ timeout: 30_000 });
    const consoleUrl = page.url();
    await expect(page.locator('[data-cell="0@@product"]')).toContainText('kiwi');
    await page.goto(url);
    const card = page.locator('[data-testid="connection-card"]').filter({ hasText: name });
    await expect(card).toHaveCount(1);
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
    await choose('product\nmelon\n', false);
    await expect(dialog.getByRole('button', { name: 'Upload new version' })).toBeDisabled();
    await expect(dialog.getByRole('alert')).toContainText('amount');
    await choose('product,amount,price\nmelon,4,33\n');
    await expect(dialog.getByRole('status')).toContainText('data.price');
    await dialog.getByRole('button', { name: 'Upload new version' }).click();
    await expect(dialog).not.toBeVisible();
    await expect(card).toHaveCount(1);
    await card.click();
    await expect(page).toHaveURL(consoleUrl);
    await expect(page.locator('[data-cell="0@@product"]')).toContainText('melon');
    await expectAppHealthy(appErrors);
});

test('opens the first selected Excel sheet and keeps additional sheets opt-in on replacement', async ({ page, baseURL, appErrors }) => {
    test.setTimeout(120_000);
    await openRegisteredWorkspace(page, baseURL!);
    const url = page.url();
    const name = 'book-' + Date.now();
    await openFiles(page, 'excel');
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('input[type="file"]')).toHaveAttribute('accept', '.csv,.parquet,.xlsx,.xlsm,.json,.jsonl,.ndjson,.tsv');
    const upload = () => dialog.locator('input[type="file"]').setInputFiles(path.join(__dirname, '../../test-fixtures/open-files/dory-open-files-test.xlsx'));
    const sheet = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
    await upload();
    await dialog.getByLabel('Data source name').fill(name);
    for (const tab of ['Orders', 'Customers', 'Inventory', 'EdgeCases', 'README']) await sheet(tab).uncheck();
    await sheet('Customers').check();
    await sheet('Orders').check();
    await dialog.getByRole('button', { name: 'Open with DuckDB' }).click();
    await expect(page.locator('[data-cell="0@@company"]')).toContainText('Northwind Research', { timeout: 30_000 });
    await page.goto(url);
    await page.getByTestId('connection-card').filter({ hasText: name }).getByRole('button', { name: 'Edit', exact: true }).click();
    await upload();
    await expect(sheet('Customers')).toBeChecked();
    await expect(sheet('Orders')).toBeDisabled();
    await expect(sheet('Inventory')).not.toBeChecked();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expectAppHealthy(appErrors);
});

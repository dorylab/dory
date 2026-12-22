import { openDataSources } from './helpers/navigation';
import { expect } from '@playwright/test';

import zh from '../../packages/i18n/src/locales/zh.json';
import { expectAppHealthy, test } from './fixtures';

test('shows create-new fields for SQLite and DuckDB without creating a file during testing', async ({ page, appErrors }) => {
    await page.goto('/');
    await openDataSources(page);

    await page.getByRole('button', { name: /add (connection|data source)/i }).click();
    const dialog = page.getByTestId('connection-dialog');
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: 'SQLite', exact: true }).click();
    await expect(dialog.getByText('Existing database file', { exact: true })).toBeVisible();
    await expect(dialog.getByTestId('test-connection')).toBeEnabled();

    await dialog.getByText('Create new database', { exact: true }).click();
    await expect(dialog.getByLabel('File name')).toHaveValue('demo.sqlite');
    await expect(dialog.getByLabel('Location')).toHaveValue('~/Dory/databases');
    await expect(dialog.getByTestId('test-connection')).toBeDisabled();
    await expect(dialog.getByText('The database will be created when you create this data source.', { exact: true })).toBeVisible();

    await dialog.getByTestId('change-database').click();
    await dialog.getByRole('button', { name: 'DuckDB', exact: true }).click();
    await dialog.getByText('Create new database', { exact: true }).click();
    await expect(dialog.getByLabel('File name')).toHaveValue('demo.duckdb');
    await expect(dialog.getByLabel('Location')).toHaveValue('~/Dory/databases');
    await expect(dialog.getByTestId('test-connection')).toBeDisabled();
    await expectAppHealthy(appErrors);
});

test('searches by database and only keeps the connection draft for the same driver', async ({ page, appErrors }) => {
    await page.goto('/');
    await openDataSources(page);
    await page.getByTestId('add-connection').click();
    const dialog = page.getByTestId('connection-dialog');
    const search = dialog.getByRole('searchbox');
    await expect(search).toBeFocused();
    await search.fill('unknown-database');
    await expect(dialog.getByTestId('database-picker').getByRole('status')).toBeVisible();
    await search.fill('  CLICKHoUSE ');
    await expect(dialog.getByRole('button', { name: 'SQLite', exact: true })).toHaveCount(0);
    const clickHouse = dialog.getByRole('button', { name: 'ClickHouse', exact: true });
    await clickHouse.press('Enter');
    const name = dialog.getByLabel(/Data source name/i);
    const password = dialog.locator('input[type="password"]');
    await expect(name).toBeFocused();
    await name.fill('My draft');
    await dialog.getByLabel(/Host/i).fill('example.org');
    await password.fill('private');
    const change = dialog.getByTestId('change-database');
    await change.click();
    await expect(search).toHaveValue('  CLICKHoUSE ');
    await expect(clickHouse).toHaveAttribute('aria-pressed', 'true');
    await clickHouse.click();
    await expect(password).toHaveValue('private');
    await change.click();
    await search.fill('mysql');
    await dialog.getByRole('button', { name: 'MySQL', exact: true }).click();
    await expect(name).toHaveValue('My draft');
    await expect(password).toHaveValue('');
    await expect(dialog.getByLabel(/Host/i)).not.toHaveValue('example.org');
    await expect(dialog.getByLabel(/Port/i)).toHaveValue('3306');
    await expectAppHealthy(appErrors);
});

test('keeps the picker and search usable in a narrow Chinese dark theme dialog', async ({ page, context, baseURL, appErrors }) => {
    await context.addCookies([{ name: 'locale', value: 'zh', url: baseURL! }]);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await openDataSources(page);
    await page.getByTestId('add-connection').click();
    const dialog = page.getByTestId('connection-dialog');
    const search = dialog.getByRole('searchbox', { name: zh.Connections.ConnectionContent['Search Databases'] });
    await expect(search).toBeVisible();
    await page.setViewportSize({ width: 390, height: 690 });
    await expect(dialog.getByRole('button', { name: zh.Connections.Cancel, exact: true })).toBeInViewport();
    await expect.poll(() => dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await search.fill('postgres');
    await dialog.getByRole('button', { name: 'PostgreSQL', exact: true }).click();
    await expect(dialog.getByTestId('change-database')).toContainText('PostgreSQL');
    await expectAppHealthy(appErrors);
});

test('opens the database picker and searches built-in drivers offline after loading Data Sources', async ({ page, context }) => {
    await page.goto('/');
    await openDataSources(page);
    const add = page.getByTestId('add-connection');
    await expect(add).toBeEnabled();
    await context.setOffline(true);
    try {
        await add.click();
        const dialog = page.getByTestId('connection-dialog');
        await expect(dialog.getByTestId('database-picker')).toBeVisible();
        await expect(dialog.locator('[data-slot="skeleton"]')).toHaveCount(0);
        await dialog.getByRole('searchbox').fill('sqlite');
        await expect(dialog.getByRole('button', { name: 'SQLite', exact: true })).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'DuckDB', exact: true })).toHaveCount(0);
    } finally {
        await context.setOffline(false);
    }
});

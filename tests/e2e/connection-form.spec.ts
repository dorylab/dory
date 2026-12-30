import { expect } from '@playwright/test';

import { expectAppHealthy, test } from './fixtures';
import { openDataSources } from './helpers/navigation';

test('switches DuckDB modes by keyboard and pointer without losing the data source draft', async ({ page, appErrors }) => {
    await page.goto('/');
    await openDataSources(page);
    await page.getByTestId('add-connection').click();
    const dialog = page.getByTestId('connection-dialog');
    await dialog.getByRole('button', { name: 'DuckDB', exact: true }).click();
    const name = dialog.getByLabel(/Data source name/i);
    await name.fill('Draft database');

    const mode = dialog.getByRole('combobox', { name: /Mode/ });
    await expect(mode).toHaveText('Local file');
    await mode.press('Enter');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(mode).toHaveText('MotherDuck');
    await dialog.getByLabel(/MotherDuck Database/).fill('analytics');

    await mode.click();
    await page.keyboard.press('Escape');
    await expect(mode).toBeFocused();
    await expect(dialog.getByLabel(/MotherDuck Database/)).toHaveValue('analytics');

    await mode.click();
    await page.getByRole('option', { name: 'Local file' }).click();
    await expect(mode).toHaveText('Local file');
    await expect(dialog.getByLabel(/MotherDuck Database/)).toHaveCount(0);
    await dialog.getByText('Create new database', { exact: true }).click();
    await expect(dialog.getByRole('radio', { name: /Create new database/ })).toBeChecked();
    const fileName = dialog.getByLabel('File name');
    await expect(fileName).toHaveValue('demo.duckdb');
    await expect(name).toHaveValue('Draft database');

    await fileName.clear();
    await dialog.getByTestId('save-connection').click();
    await expect(fileName).toHaveAttribute('aria-invalid', 'true');
    await expect(fileName).toHaveAccessibleDescription('Please provide a database file name');
    await fileName.fill('draft.duckdb');
    await expect(fileName).toHaveAttribute('aria-invalid', 'false');
    await expectAppHealthy(appErrors);
});

test('offers file and URL imports without native app or project access on web', async ({ page, appErrors }) => {
    await page.goto('/');
    await openDataSources(page);
    await page.getByTestId('connection-import-menu').click();
    await expect(page.getByRole('menuitem')).toHaveText(['Import connections', 'Import from URL']);
    await page.getByRole('menuitem', { name: 'Import from URL' }).click();
    const input = page.getByRole('dialog').getByLabel('Connection URL', { exact: true });
    await input.fill('mysql://reader@db.example:3307/analytics');
    await input.press('Enter');
    const dialog = page.getByTestId('connection-dialog');
    await expect(dialog.getByTestId('change-database')).toContainText('MySQL');
    await expect(dialog.getByLabel(/Host/i)).toHaveValue('db.example');
    await expect(dialog.getByLabel(/Port/i)).toHaveValue('3307');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expectAppHealthy(appErrors);
});

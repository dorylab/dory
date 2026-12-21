import { expect } from '@playwright/test';
import { test } from './fixtures';
import en from '../../packages/i18n/src/locales/en.json';

test('self-hosted workspaces keep native apps disabled by default', async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'locale', value: 'en', url: baseURL! }]);
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/connections$/);
    await expect(page.getByRole('heading', { level: 1, name: en.Connections.title })).toBeVisible();
    const organization = new URL(page.url()).pathname.split('/')[1];
    const url = '/' + organization;
    await expect(page.getByRole('link', { name: en.DoryUI.Settings.Title, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: en.DoryUI.ModeToggle.ToggleTheme, exact: true })).toHaveCount(0);
    await expect(page.locator('a[href="' + url + '/apps"]')).toHaveCount(0);
    expect(await page.evaluate(() => 'doryApps' in window)).toBe(false);
    await page.getByTestId('add-connection').click();
    const dialog = page.getByTestId('connection-dialog');
    await expect(dialog.getByTestId('database-picker')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'SQLite', exact: true })).toBeVisible();
    await expect(dialog.getByRole('tab')).toHaveCount(0);
    await expect(dialog.getByTestId('test-connection')).toBeHidden();
    await expect(dialog.getByTestId('save-connection')).toBeHidden();
    await dialog.getByRole('button', { name: en.Connections.Cancel, exact: true }).click();
    await expect(dialog).toBeHidden();
    const contextResponse = await page.request.get('/api/desktop/app-context', { headers: { 'x-dory-runtime-secret': 'untrusted' } });
    expect(contextResponse.status()).toBe(404);
    expect((await page.request.post('/api/apps', { data: { action: 'list' } })).status()).toBe(404);
    expect((await page.request.post('/api/apps/extensions', { data: { action: 'open', appId: 'test.inspector', connectionId: 'x', viewId: 'events' } })).status()).toBe(404);
    expect((await page.request.get('/dory-app/test.memory/1.0.0/notes')).status()).toBe(404);
    for (const path of ['/app_untrusted/sql-console', '/app_untrusted/explorer']) {
        await page.goto(url + path);
        await expect(page.getByText(en.OrganizationSettings.Management.Features.Unavailable, { exact: true })).toBeVisible();
        await expect(page.locator('iframe[src^="dory-app:"], .monaco-editor, [data-testid="plugin-explorer"]')).toHaveCount(0);
    }
});

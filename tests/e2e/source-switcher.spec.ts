import { expect } from '@playwright/test';
import { test, expectAppHealthy } from './fixtures';
import { openDataSources } from './helpers/navigation';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';

test('Teams opens a source in one click and reuses recent connections', async ({ page, appErrors }) => {
    const first = createWorkbenchConnection();
    const second = createWorkbenchConnection({ id: 'conn-2', name: 'Second database' });
    second.identities[0].id = 'identity-2';
    await mockWorkbenchApis(page, { initialConnections: [first, second], mockSqlConsole: true });
    const checks: string[] = [];
    page.on('request', request => {
        if (!request.url().endsWith('/api/actions/execute')) return;
        const { actionId, input } = request.postDataJSON();
        if (actionId === 'connection.connect') checks.push(input.connectionId);
    });
    await page.goto('/');
    await openDataSources(page);
    await page.getByTestId('connection-card').filter({ hasText: first.connection.name }).click();
    await expect(page).toHaveURL(/\/conn-1\/sql-console$/, { timeout: 30_000 });
    await expect(page.getByRole('button', { name: /New Console/i })).toBeEnabled();
    const errors = await page.evaluateHandle(() => {
        const messages = new Set<string>();
        new MutationObserver(() => {
            for (const toast of document.querySelectorAll('[data-sonner-toast][data-type=error]')) messages.add(toast.textContent ?? '');
        }).observe(document.body, { childList: true, subtree: true });
        return messages;
    });
    const trigger = page.getByRole('button', { name: 'Teams', exact: true });
    const openMenu = async () => {
        await trigger.click();
        await page.getByRole('option').first().hover();
    };
    for (const { connection } of [second, first, second]) {
        await openMenu();
        const source = page.getByRole('button', { name: connection.name, exact: true });
        await expect(source).toContainText('http://localhost:8123');
        await expect(source.getByRole('img', { name: 'Connected' })).toBeVisible();
        await source.click();
        await expect(page).toHaveURL(new RegExp('/' + connection.id + '/sql-console'));
        await expect(trigger).toContainText(connection.name);
        await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('currentConnection') ?? 'null')?.connection.id)).toBe(connection.id);
    }
    expect(await errors.evaluate(messages => Array.from(messages))).toEqual([]);
    expect(checks).toEqual([first.connection.id, second.connection.id]);
    await openMenu();
    await page.getByRole('button', { name: 'All data sources' }).click();
    await expect(page).toHaveURL(/\/connections$/);
    await expectAppHealthy(appErrors);
});

test('A failed source check leaves the current page open and allows retry', async ({ page }) => {
    const source = createWorkbenchConnection();
    await mockWorkbenchApis(page, { initialConnections: [source], mockSqlConsole: true });
    let attempts = 0;
    await page.route('**/api/actions/execute', async route => {
        const { actionId } = route.request().postDataJSON();
        if (actionId === 'connection.connect' && ++attempts === 1) {
            return route.fulfill({ json: { ok: false, message: 'Source temporarily offline' } });
        }
        return route.fallback();
    });
    await page.goto('/');
    await openDataSources(page);
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await page.getByRole('option').first().hover();
    const button = page.getByRole('button', { name: source.connection.name, exact: true });
    await button.click();
    await expect(page.getByText('Source temporarily offline')).toBeVisible();
    await expect(page).toHaveURL(/\/connections$/);
    await button.click();
    await expect(page).toHaveURL(/\/conn-1\/sql-console/, { timeout: 30_000 });
    expect(attempts).toBe(2);
});

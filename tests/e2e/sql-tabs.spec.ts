import { expect } from '@playwright/test';

import { expectAppHealthy, test } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis, openMockConnectionConsole } from './helpers/workbench';

test('a narrow SQL editor scrolls to the new tab and restores it after reload', async ({ page, appErrors }) => {
    await page.setViewportSize({ width: 920, height: 760 });
    const connection = createWorkbenchConnection();
    await mockWorkbenchApis(page, { initialConnections: [connection], mockSqlConsole: true });
    const saved = Array.from({ length: 8 }, (_, orderIndex) => ({
        tabId: `query-${orderIndex}`,
        tabName: `Sales by month ${orderIndex + 1}`,
        tabType: 'sql',
        content: 'SELECT 1',
        connectionId: connection.connection.id,
        orderIndex,
    }));
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId === 'tab.list') return route.fulfill({ json: { ok: true, data: saved } });
        if (actionId === 'tab.create') {
            const created = { ...input, tabName: input.tabName ?? 'New Query' };
            saved.push(created);
            return route.fulfill({ json: { ok: true, data: created } });
        }
        await route.fallback();
    });
    await openMockConnectionConsole(page, connection, { requireInteractiveReady: false });
    const first = page.getByRole('tab', { name: /Sales by month 1/ });
    await expect(first).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: /Sales by month 8/ })).not.toBeInViewport();
    await page.getByRole('button', { name: 'Add tab', exact: true }).click();

    const added = page.getByRole('tab', { name: /New Query/ });
    const expectLastTab = async () => {
        await expect(added).toHaveAttribute('aria-selected', 'true');
        await expect(added).toBeInViewport({ ratio: 0.99 });
        await expect(first).not.toBeInViewport();
    };
    await expectLastTab();
    await expect.poll(() => saved.length).toBe(9);
    await page.reload();
    await expectLastTab();
    await expectAppHealthy(appErrors);
});

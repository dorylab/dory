import { test } from '@playwright/test';
import { exerciseWorkWritePermissions } from './helpers/work-write-permissions';

test('Work permissions bind to one session and are revoked by workspace settings', async ({ page }) => {
    test.setTimeout(150000);
    test.skip(!!process.env.PLAYWRIGHT_BASE_URL, 'Only run against disposable Playwright workspaces');
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    await exerciseWorkWritePermissions(page);
});

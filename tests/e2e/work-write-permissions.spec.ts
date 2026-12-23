import { test } from '@playwright/test';
import { exerciseWorkWritePermissions } from './helpers/work-write-permissions';

test('Work permissions can be changed directly in each conversation', async ({ page }) => {
    test.setTimeout(150000);
    test.skip(!!process.env.PLAYWRIGHT_BASE_URL, 'Only run against disposable Playwright workspaces');
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    await exerciseWorkWritePermissions(page);
});

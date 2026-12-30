import { test } from './fixtures';
import { exercisePersonalDraft } from './helpers/personal-draft';

test('personal draft survives a reload, protects concurrent changes and creates just one version', async ({ page }) => {
    test.setTimeout(180_000);
    await page.goto('/');
    await page.waitForURL(/\/[^/]+\/(work|connections)$/);
    await exercisePersonalDraft(page);
});

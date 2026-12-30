import { expect, test } from '@playwright/test';

import { exercisePersonalDraft } from '../e2e/helpers/personal-draft';

test('local Desktop workspace keeps report edits private until one explicit save', async ({ page, context }) => {
    test.setTimeout(210_000);
    await context.route(/^https?:\/\/(?!127\.0\.0\.1:3217\/)/, route => route.abort());
    await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
    await page.goto('/');
    await Promise.all([page.waitForResponse('**/api/organization/access', { timeout: 90000 }), page.getByTestId('start-local-workspace').click()]);
    await expect(page).toHaveURL(/\/[^/]+\/connections$/);
    await exercisePersonalDraft(page);
});

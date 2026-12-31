import { expect, test } from '@playwright/test';
import { verifyObjectKnowledge } from '../e2e/helpers/knowledge-objects';

test('offline desktop shares table documents, preserves memory scopes and opens personal preferences', async ({ page, context, baseURL }) => {
    test.setTimeout(420_000);
    await context.route('**/*', route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
    await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
    await page.goto('/');
    await Promise.all([page.waitForResponse('**/api/organization/access', { timeout: 180_000 }), page.getByTestId('start-local-workspace').click()]);
    await expect(page).toHaveURL(/\/[^/]+\/(?:connections|work)$/);
    const organization = new URL(page.url()).pathname.split('/')[1];
    await verifyObjectKnowledge(page);
    await page.goto('/' + organization + '/settings/agent-preferences', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Agent preferences' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Saved preferences' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add memory' })).toHaveCount(0);
});

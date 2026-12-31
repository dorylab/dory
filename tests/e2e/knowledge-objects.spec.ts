import { test } from '@playwright/test';
import { verifyObjectKnowledge } from './helpers/knowledge-objects';

test('table knowledge shares edits with its dictionary, isolates documentation and applies the selected personal memory scope', async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await verifyObjectKnowledge(page);
});

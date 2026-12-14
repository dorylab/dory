import { expect, test } from '@playwright/test';

for (const runtime of ['web', 'desktop']) {
    test(`AI settings preserve the saved model and offer current models in ${runtime}`, async ({ page }) => {
        await page.goto('/');
        await page.waitForURL(/\/[^/]+\/(work|connections)$/);
        const organization = new URL(page.url()).pathname.split('/')[1];
        const row = {
            id: 'legacy-meta',
            source: 'organization',
            provider: 'meta',
            providerLabel: 'Meta',
            model: 'llama-3.1-70b-instruct',
            modelLabel: 'Llama 3.1',
            displayName: 'Meta · Llama 3.1',
            baseUrl: 'https://api.llama.com/compat/v1',
            enabled: true,
            configured: true,
            isDefault: true,
            status: 'active',
        };
        const payload = {
            code: 0,
            data: {
                providers: [row],
                canManage: true,
                organizationProviderCapability: { enabled: true },
                providerResolution: { managementMode: 'organization_editable' },
                runtime,
            },
        };
        await page.route('**/api/organization/ai-providers', route => route.fulfill({ json: payload }));
        await page.route('**/api/organization/ai-providers/legacy-meta', route => route.fulfill({ json: payload }));
        await page.goto(`/${organization}/settings/ai`);
        const dialog = page.getByRole('dialog');
        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(dialog.getByRole('combobox').nth(1)).toContainText(row.model);
        await expect(dialog.getByRole('combobox').nth(1)).toContainText('No longer recommended');
        await dialog.locator('input[type="password"]').fill('replacement-fixture-key');
        const update = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith('/legacy-meta'));
        await dialog.getByRole('button', { name: 'Save changes' }).click();
        expect((await update).postDataJSON()).toMatchObject({ model: row.model, baseUrl: row.baseUrl, apiKey: 'replacement-fixture-key' });
        await expect(dialog).toBeHidden();

        await page.getByRole('button', { name: 'Edit', exact: true }).click();
        await dialog.getByRole('combobox').nth(1).click();
        await page.getByRole('option').filter({ hasText: 'Muse Spark 1.3' }).click();
        const upgrade = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith('/legacy-meta'));
        await dialog.getByRole('button', { name: 'Save changes' }).click();
        expect((await upgrade).postDataJSON()).toMatchObject({ model: 'muse-spark-1.3', baseUrl: 'https://api.meta.ai/v1' });
        await expect(dialog).toBeHidden();

        const addProvider = page.getByRole('button', { name: 'Add custom AI' });
        await addProvider.click();
        const modelSelect = dialog.getByRole('combobox').nth(1);
        await expect(modelSelect).toContainText('GPT-6.2 Sol');
        await modelSelect.click();
        await page.getByRole('option').filter({ hasText: 'GPT-6.3 Astra' }).click();
        await dialog.locator('input[type="password"]').fill('fixture-key');
        const create = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/ai-providers'));
        await dialog.getByRole('button', { name: 'Add custom AI' }).click();
        expect((await create).postDataJSON()).toMatchObject({ provider: 'openai', model: 'gpt-6.3-astra' });
        await expect(dialog).toBeHidden();

        await addProvider.click();
        for (const [provider, model] of [
            ['Kimi', 'Kimi K3.1 Pro'],
            ['GLM', 'GLM-5.4'],
            ['MiniMax', 'MiniMax M4'],
            ['Meta', 'Muse Spark 1.3'],
        ]) {
            await dialog.getByRole('combobox').first().click();
            await page
                .getByRole('option')
                .filter({ hasText: new RegExp(`^${provider}$`) })
                .click();
            await expect(dialog.getByRole('combobox').nth(1)).toContainText(model);
        }
        await dialog.getByRole('combobox').nth(1).click();
        await expect(page.getByRole('option', { name: /llama-3.1/i })).toHaveCount(0);
    });
}

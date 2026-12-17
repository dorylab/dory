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
        await page.route('**/api/organization/ai-providers/work-models', route =>
            route.fulfill({
                json: {
                    providers: [
                        { configId: row.id, provider: row.provider, label: row.providerLabel, baseModel: row.model, models: [{ id: row.model, label: 'Custom default' }] },
                        {
                            configId: 'system/openai',
                            provider: 'openai',
                            label: 'OpenAI',
                            baseModel: 'first',
                            models: [
                                { id: 'first', label: 'Hosted first' },
                                { id: 'second', label: 'Hosted second' },
                            ],
                        },
                    ],
                },
            }),
        );
        await page.goto(`/${organization}/settings/ai`);
        const catalog = runtime === 'desktop' ? page.locator('section').filter({ has: page.getByRole('heading', { name: 'Dory AI', exact: true }) }) : page;
        await expect(catalog.getByText('Hosted second', { exact: true })).toBeVisible();
        const local = page.getByRole('button', { name: 'Local AI', exact: true });
        await expect(local).toHaveAttribute('aria-expanded', 'false');
        await expect(page.getByText('Ollama', { exact: true })).toBeHidden();
        await local.click();
        await expect(page.getByText('Ollama', { exact: true })).toBeVisible();
        await local.click();
        await expect(page.getByText('Ollama', { exact: true })).toBeHidden();
        const dialog = page.getByRole('dialog');
        const custom = page.getByRole('region', { name: 'Custom AI', exact: true });
        await expect(custom.getByText('Custom default')).toBeVisible();
        await page.screenshot({ path: test.info().outputPath('ai-settings.png') });
        await custom.getByRole('button', { name: 'Manage models · Meta' }).click();
        await expect(dialog.getByRole('radio')).toBeChecked();
        await dialog.getByRole('button', { name: 'Add model' }).click();
        await expect(dialog.getByRole('radio')).toHaveCount(2);
        await dialog.getByLabel('Display name').last().fill('Another model');
        await dialog.getByLabel('Model ID').last().fill('another');
        await dialog.getByRole('radio').last().click();
        await dialog.screenshot({ path: test.info().outputPath('work-models.png') });
        const saveModels = page.waitForRequest(request => request.method() === 'PATCH' && request.url().endsWith('/work-models'));
        await dialog.getByRole('button', { name: 'Save', exact: true }).click();
        expect((await saveModels).postDataJSON()).toMatchObject({ configId: row.id, models: [{ id: 'another' }, { id: row.model }] });
        await expect(dialog).toBeHidden();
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

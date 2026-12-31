import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron, expect, test, type Page, type TestInfo } from '@playwright/test';
import { exerciseWorkReasoning } from '../e2e/helpers/work-reasoning';
import en from '../../packages/i18n/src/locales/en.json';

async function checkProvider(page: Page, baseURL: string, testInfo: TestInfo) {
    const calls: string[] = [];
    const provider = createServer(async (req, res) => {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        calls.push(body.stream ? 'stream' : body.tools ? 'tool' : body.response_format ? 'structured' : 'text');
        res.setHeader('content-type', 'application/json');
        if (body.stream) return res.writeHead(400).end('{"error":{"message":"Streaming unsupported"}}');
        const content = body.tools ? '<tool_call><function=readProbe>' : body.response_format ? '{}' : 'OK';
        res.end(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }));
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const address = provider.address();
    if (!address || typeof address === 'string') throw new Error('Missing provider fixture port');
    const endpoint = 'http://127.0.0.1:' + address.port + '/v1';
    const ai = en.OrganizationSettings.Ai;

    try {
        page.setDefaultTimeout(30000);
        // The first Work navigation compiles the route on the isolated Next development server.
        page.setDefaultNavigationTimeout(90000);
        await page.context().route(/^https?:/, route => (new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort()));
        await page.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }));
        await page.goto(baseURL);
        await Promise.all([page.waitForResponse('**/api/organization/access', { timeout: 90000 }), page.getByTestId('start-local-workspace').click()]);
        await expect(page).toHaveURL(/\/connections$/);
        await page.goto(page.url().replace(/connections$/, 'settings/ai'));
        await page.getByRole('button', { name: ai.Actions.AddProvider, exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('combobox').first().click();
        await page.getByRole('option', { name: /OpenAI Compatible/ }).click();
        const inputs = dialog.getByRole('textbox');
        const model = inputs.first();
        await model.fill('synthetic-text');
        await inputs.nth(1).fill(endpoint);
        await expect(dialog.getByText(ai.Capabilities.Notice)).toBeVisible();
        await dialog.getByRole('button', { name: ai.Retrieval.TestChat, exact: true }).click();
        await expect(dialog.getByText(ai.Capabilities.Passed, { exact: true })).toHaveCount(2);
        await expect(dialog.getByText(ai.Capabilities.Failed, { exact: true })).toHaveCount(3);
        expect(calls).toEqual(['text', 'stream', 'tool', 'structured']);
        await expect(dialog.getByRole('button', { name: ai.Actions.AddProvider, exact: true })).toBeEnabled();
        await expect(model).toHaveValue('synthetic-text');
        await dialog.screenshot({ path: testInfo.outputPath('provider-capabilities.png'), animations: 'disabled' });
        await model.fill('another-model');
        await expect(dialog.getByText(ai.Capabilities.Passed, { exact: true })).toHaveCount(0);
        await expect(inputs.nth(1)).toHaveValue(endpoint);
        await dialog.getByRole('button', { name: ai.Actions.Cancel }).click();
        await expect(dialog).toBeHidden();

        const providers = new URL('/api/organization/ai-providers', baseURL).href;
        const created = await page.request.post(providers, { data: { provider: 'openai-compatible', model: 'synthetic-text', baseUrl: endpoint } });
        const providerId = (await created.json()).data.providers.find((row: { baseUrl?: string }) => row.baseUrl === endpoint)?.id;
        expect(providerId).toBeTruthy();
        const providerUrl = providers + '/' + encodeURIComponent(providerId);
        try {
            const selected = await page.request.patch(providerUrl, { data: { action: 'set_default' } });
            expect(selected.ok()).toBe(true);
            const sql = "SELECT 'kept, [quoted]' AS original";
            const response = await page.request.post(new URL('/api/copilot/action', baseURL).href, {
                data: { intent: 'rewrite-sql', input: { surface: 'sql', lastExecution: { sql } } },
            });
            expect(response.ok()).toBe(true);
            const result = await response.json();
            expect(result).toMatchObject({ fixedSql: sql, failed: true, risk: 'high' });
            expect(result.explanation).toBeTruthy();
            expect(calls.slice(4)).toEqual(['structured', 'structured']);
        } finally {
            await page.request.delete(providerUrl);
        }
    } finally {
        provider.close();
        provider.closeAllConnections();
    }
}

test('desktop checks model capabilities and keeps original SQL on malformed Copilot output', async ({ page, baseURL }, testInfo) => {
    await checkProvider(page, baseURL!, testInfo);
});

test('native Electron checks provider capabilities, Copilot fallback and Work model selection', async ({ baseURL }, testInfo) => {
    test.skip(process.env.DORY_TEST_ELECTRON_AI !== '1', 'Requires a compiled Electron preload');
    test.setTimeout(180_000);
    const home = await mkdtemp(join(tmpdir(), 'dory-electron-provider-'));
    try {
        const app = await _electron.launch({
            args: [resolve('tests/desktop/fixtures/connection-import.mjs')],
            env: { ...process.env, DORY_IMPORT_TEST_HOME: home },
            timeout: 20000,
        });
        try {
            const page = await app.firstWindow({ timeout: 15000 });
            expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(home);
            await checkProvider(page, baseURL!, testInfo);
            await exerciseWorkReasoning(page);
        } finally {
            await app.close();
        }
    } finally {
        await rm(home, { recursive: true, force: true });
    }
});

import type { ChatCheckpoints } from '@dory/shared/types/chat-checkpoints';
import { expect } from '@playwright/test';
import { test } from './fixtures';

// Explicitly opt in: this runs the configured real model and creates real chat history.
test.describe('real model stage explanations', () => {
    test.skip(process.env.DORY_E2E_LIVE_MODEL !== '1', 'Requires an authenticated running app and a configured real model.');
    test.describe.configure({ mode: 'serial' });
    for (const entrypoint of ['work', 'datasource'] as const) {
        test(`${entrypoint}: progress precedes completion, survives refresh and collapses`, async ({ page }, testInfo) => {
            test.setTimeout(240_000);
            await page.goto('/');
            await page.waitForURL(/\/[^/]+\/(work|connections)$/);
            const organization = new URL(page.url()).pathname.split('/')[1];
            const provider = await (await page.request.get('/api/organization/ai-providers')).json();
            const runtime = provider.data?.runtime;
            const active = provider.data?.providerResolution?.activeProvider;
            await testInfo.attach('runtime-model', {
                body: JSON.stringify({ runtime, provider: active?.provider, model: active?.model, bridges: provider.data?.localAiStatus?.bridges }),
                contentType: 'application/json',
            });
            if (entrypoint === 'datasource') {
                const options = await (await page.request.get('/api/data-agent')).json();
                const connections = (options.data ?? options).connections as { id: string; name: string }[];
                const connection = connections.find(item => /olist/i.test(item.name)) ?? connections[0];
                expect(connection, 'Real datasource is required for this acceptance').toBeTruthy();
                const sessionsLoaded = page.waitForResponse(response => response.url().includes('/api/chat/sessions'));
                await page.goto(`/${organization}/${connection.id}/chatbot`);
                await sessionsLoaded;
                await page.getByRole('button', { name: /New session|新建会话/ }).click();
            } else await page.goto(`/${organization}/work`);
            const startedAt = Date.now();
            const snapshots: { status: string; state: ChatCheckpoints }[] = [];
            page.on('response', async response => {
                if (!response.url().includes('/api/chat/run-activity?')) return;
                try {
                    const data = await response.json();
                    if (data.checkpoints && Date.parse(data.work?.metadata?.chatTurn?.startedAt) >= startedAt - 1000)
                        snapshots.push({ status: data.work.status, state: data.checkpoints });
                } catch {
                    /* A closing page can abort an unrelated poll. */
                }
            });
            const question =
                entrypoint === 'work' ? '帮我看看最近的订单情况' : '帮我看看最近的订单情况。请先用读取知识工具打开相关知识定义，不要只依赖预置摘要，然后检查订单结构和数据。';
            const composer = page.getByTestId('agent-composer');
            const input = composer.getByRole('textbox');
            await expect(input).toHaveAttribute('contenteditable', 'true');
            await input.fill(question);
            const responsePromise = page.waitForResponse(response => response.url().endsWith('/api/chat') && response.request().method() === 'POST');
            await composer.locator('button[type=submit]').click();
            const response = await responsePromise;
            expect(response.status()).toBe(200);
            await response.finished();
            const process = page.getByTestId('chat-analysis-process').last();
            await expect(process).toBeVisible();
            await expect.poll(() => snapshots.at(-1)?.status, { timeout: 20_000 }).toBe('completed');
            await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
            const final = snapshots.at(-1)!.state;
            if (entrypoint === 'datasource') expect(final.entries.some(entry => entry.toolName === 'dory_read_asset')).toBe(true);
            expect(final.actions.length).toBeGreaterThan(0);
            expect(final.actionAttempts ?? final.actions.length).toBeLessThanOrEqual(final.maxActions ?? 24);
            expect(final.stopped).not.toBe(true);
            for (const entry of final.entries) expect(entry.toolName ?? '').not.toContain('publish_progress');
            await process.locator(':scope > button').click();
            const explanation = final.entries.filter(entry => entry.kind === 'text').at(-1)?.text;
            if (explanation) await expect(process).toContainText(explanation);
            await page.waitForTimeout(1600);
            await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'true');
            await testInfo.attach('expanded', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
            await page.reload();
            await expect(process).toBeVisible();
            await expect(process.locator(':scope > button')).toHaveAttribute('aria-expanded', 'false');
            await process.locator(':scope > button').click();
            if (explanation) await expect(process).toContainText(explanation);
            await page.emulateMedia({ colorScheme: 'dark' });
            await expect(page.locator('html')).toHaveClass(/dark/);
            await page.setViewportSize({ width: 430, height: 900 });
            expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
            await testInfo.attach('narrow-theme', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
            await testInfo.attach('checkpoint-history', { body: JSON.stringify(final, null, 2), contentType: 'application/json' });
        });
    }
});

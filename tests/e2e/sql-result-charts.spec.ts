import { readFile } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';

async function openChartDownloads(page: Page, more: Locator) {
    await more.press('Enter');
    const download = page.getByRole('menuitem', { name: 'Download', exact: true });
    await expect(download).toBeVisible();
    await page.keyboard.press('Home');
    const count = await page.getByRole('menuitem').count();
    for (let i = 0; i < count && !(await download.evaluate(el => el === document.activeElement)); i++) {
        await page.keyboard.press('ArrowDown');
    }
    await expect(download).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('menuitem', { name: 'Copy PNG', exact: true })).toBeFocused();
}

test('10,000 log rows open as an average-duration trend and chart controls stay responsive', async ({ page }) => {
    test.setTimeout(180000);
    const session = await (await page.request.get('/api/auth/get-session')).json();
    const organizationId = session.session.activeOrganizationId;
    async function action(actionId: string, input: Record<string, unknown>) {
        const reply = await page.request.post('/api/actions/execute', { data: { actionId, input, organizationId, currentConnectionId: input.connectionId } });
        const result = await reply.json();
        expect(result.ok, result.message).toBeTruthy();
        return result.data;
    }
    const { connections } = await action('connection.list', {});
    const connectionId = connections.find((entry: { connection: { type: string } }) => entry.connection.type === 'duckdb').connection.id;
    const { tabId } = await action('tab.create', {
        connectionId,
        content: `SELECT TIMESTAMP '2026-01-01' + (i % 25) * INTERVAL '1 hour' AS "timestamp",
            (i % 500)::INTEGER AS duration_ms, ['info','warn','error','debug'][1 + i % 4] AS level,
            ['api','web','jobs'][1 + i % 3] AS service FROM range(10000) AS logs(i) LIMIT 10000`,
    });
    const reads: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => {
        release = resolve;
    });
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId !== 'resultSet.chart.read') return route.continue();
        reads.push(input.chartType);
        if (input.chartType === 'area') await held;
        return route.continue().catch(() => undefined);
    });
    try {
        await page.addInitScript(({ connectionId, tabId }) => localStorage.setItem(`sqlconsole:activeTabId:${connectionId}`, tabId), { connectionId, tabId });
        await page.goto('/');
        const org = new URL(page.url()).pathname.split('/')[1];
        await page.goto(`/${org}/${connectionId}/sql-console`);
        await page.getByTestId('run-query').click();
        const results = page.getByTestId('result-table').filter({ visible: true });
        const charts = results.getByRole('tab', { name: 'Charts', exact: true });
        const table = results.getByRole('tab', { name: 'Table', exact: true });
        await expect(table).toHaveAttribute('aria-selected', 'true', { timeout: 30000 });
        expect(reads).toEqual([]);
        await charts.click();
        await expect(results.locator('.recharts-line-curve').first()).toBeVisible();
        const types = results.getByRole('combobox', { name: 'Chart type' });
        await expect(types).toHaveText('Line');
        await expect(results.getByRole('combobox', { name: 'Y', exact: true })).toContainText('Avg(duration_ms)');
        await types.click();
        await page.getByRole('option', { name: 'Area', exact: true }).click();
        await expect.poll(() => reads.includes('area')).toBe(true);
        await expect(results.getByRole('status', { name: /loading/i })).toBeVisible();
        await table.click();
        await expect(table).toHaveAttribute('aria-selected', 'true');
        await charts.click();
        await expect(types).toHaveText('Area');
        await types.click();
        await page.getByRole('option', { name: 'Line', exact: true }).click();
        await expect(results.locator('.recharts-line-curve').first()).toBeVisible();
        release();
        const groupedResponse = page.waitForResponse(
            response =>
                response.url().endsWith('/api/actions/execute') &&
                response.request().postDataJSON()?.actionId === 'resultSet.chart.read' &&
                response.request().postDataJSON()?.input?.groupKey === 'level',
        );
        await results.getByRole('combobox', { name: 'Group', exact: true }).click();
        await page.getByRole('option', { name: 'level', exact: true }).click();
        const projection = await (await groupedResponse).json();
        const labels = projection.data.series.map((series: { label: string }) => series.label);
        expect(labels).toEqual(expect.arrayContaining(['info', 'warn', 'error', 'debug']));
        expect(labels.length).toBeLessThanOrEqual(6);
        expect(projection.data.data.length).toBeLessThanOrEqual(30);
        await expect(results.locator('.recharts-line-curve').first()).toBeVisible();
        const count = reads.length;
        await table.click();
        await charts.click();
        await expect(results.locator('.recharts-line-curve').first()).toBeVisible();
        await expect(results.getByRole('combobox', { name: 'Group', exact: true })).toHaveText('level');
        expect(reads).toHaveLength(count);
        await results.getByRole('combobox', { name: 'X', exact: true }).click();
        await page.getByRole('option', { name: 'service', exact: true }).click();
        await results.getByRole('combobox', { name: 'Y', exact: true }).click();
        await page.getByRole('button', { name: 'Count', exact: true }).click();
        await expect(results.locator('.recharts-line-curve').first()).toBeVisible();
        await expect(results.getByRole('combobox', { name: 'Y', exact: true })).toHaveText('Count');
        const more = results.getByRole('button', { name: 'More chart actions', exact: true });
        await expect(more).toHaveCount(1);
        await more.hover();
        await expect(page.locator('[data-slot="tooltip-content"]').filter({ hasText: /^More$/ })).toBeVisible();
        await openChartDownloads(page, more);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menuitem', { name: 'Download', exact: true })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(more).toBeFocused();

        const downloads: string[] = [];
        page.on('download', file => downloads.push(file.suggestedFilename()));
        await openChartDownloads(page, more);
        await page.keyboard.press('ArrowDown');
        await expect(page.getByRole('menuitem', { name: 'PNG', exact: true })).toBeFocused();
        const downloading = page.waitForEvent('download', { timeout: 10000 });
        await page.keyboard.press('Enter');
        const file = await downloading;
        const png = await readFile(await file.path());
        expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
        await expect(more).toBeFocused();
        await more.click();
        await page.getByRole('menuitem', { name: 'Reset chart' }).click();
        await expect(results.getByRole('combobox', { name: 'X', exact: true })).toHaveText('timestamp');
        await expect(results.getByRole('combobox', { name: 'Y', exact: true })).toHaveText('Avg(duration_ms)');

        await page.getByTestId('run-query').click();
        await expect(table).toHaveAttribute('aria-selected', 'true', { timeout: 30000 });
        expect(downloads).toEqual([expect.stringMatching(/\.png$/i)]);
    } finally {
        release();
        await action('tab.delete', { connectionId, tabId });
    }
});

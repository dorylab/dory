import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('DuckDB multimodal cells preserve bytes, controls, display preferences and external media consent', async ({ page }) => {
    test.setTimeout(180000);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 2520, height: 1024 });
    const { session } = await (await page.request.get('/api/auth/get-session')).json();
    async function action(actionId: string, input: Record<string, unknown>) {
        const response = await page.request.post('/api/actions/execute', {
            data: { actionId, input, organizationId: session.activeOrganizationId, currentConnectionId: input.connectionId },
        });
        const result = await response.json();
        expect(result.ok, result.message).toBeTruthy();
        return result.data;
    }
    const { connections } = await action('connection.list', {});
    const connectionId = connections.find((entry: { connection: { type: string } }) => entry.connection.type === 'duckdb').connection.id;
    const sql = await readFile('docs/examples/multimodal-resultset.sql', 'utf8');
    const content = sql.replace(
        'AS payload;',
        `AS payload, 'https://media.invalid/photo.png' AS remote_image,
        '# Test <img src="https://media.invalid/html.png"> ![alt](https://media.invalid/nested.png)' AS unsafe
        UNION ALL SELECT array_value(0.3e0, -0.6, 0.9, 0.5, -0.4, 0.7, 0.2, -0.3), NULL, NULL, NULL, NULL, NULL, from_hex('0089FF5C00'), NULL, NULL FROM range(320);`,
    );
    const { tabId } = await action('tab.create', { connectionId, content });
    const requests: string[] = [];
    await page.route('https://media.invalid/**', route => {
        requests.push(route.request().url());
        return route.fulfill({ status: 404 });
    });
    let resultId: string | undefined;
    await page.route('**/api/sql-console/query/stream', async route => {
        const response = await route.fetch();
        const body = await response.text();
        const events = body
            .trim()
            .split('\n')
            .map(line => JSON.parse(line));
        const payload = events.find(event => event.type === 'session-finished')?.payload;
        resultId = payload?.queryResultSets?.[0]?.resultSetId;
        await route.fulfill({ response, body });
    });
    try {
        await page.addInitScript(({ connectionId, tabId }) => localStorage.setItem('sqlconsole:activeTabId:' + connectionId, tabId), { connectionId, tabId });
        await page.goto('/');
        const org = new URL(page.url()).pathname.split('/')[1];
        await page.goto('/' + org + '/' + connectionId + '/sql-console');
        await page.getByTestId('run-query').click();
        page.setDefaultTimeout(15000);
        page.setDefaultNavigationTimeout(60000);
        const grid = page.getByTestId('vtable-surface').filter({ visible: true });
        const cell = (name: string) => grid.locator('[data-cell="0@@' + name + '"]');
        const inspector = page.getByTestId('cell-inspector-panel');
        const close = () => inspector.getByRole('button', { name: 'Close', exact: true }).click();
        await expect(cell('embedding')).toContainText('8D', { timeout: 30000 });
        await expect(cell('embedding').locator('polyline')).toHaveCount(1);
        await cell('embedding').getByRole('button').click();
        await expect(inspector).toContainText('Minimum');
        await inspector.getByRole('tab', { name: 'Raw text' }).click();
        await expect(inspector).toContainText('[0.3,-0.6');
        await close();
        await cell('photo').locator('img').hover();
        await expect(page.locator('[data-slot=hover-card-content] img')).toBeVisible();
        await cell('photo').locator('img').click();
        await expect(inspector).toContainText('96 × 54');
        await close();
        await cell('tone').getByRole('button', { name: 'Play' }).click();
        await cell('tone').getByRole('button', { name: 'Pause' }).click();
        await cell('clip').getByRole('button').click();
        await expect(inspector.locator('video[controls]')).toHaveJSProperty('paused', true);
        await close();
        await cell('metadata').getByRole('button').click();
        await inspector.locator('summary').filter({ hasText: 'origin' }).click();
        await expect(inspector).toContainText('x · 12');
        await close();
        await cell('notes').getByRole('button').click();
        await expect(inspector.locator('strong')).toHaveText('Multimodal');
        await close();
        const download = page.waitForEvent('download');
        await cell('payload').getByRole('button', { name: 'Download' }).click();
        expect(await readFile(await (await download).path())).toEqual(Buffer.from('0089FF5C00', 'hex'));
        await cell('unsafe').getByRole('button').click();
        await expect(inspector.locator('article')).toContainText('Test');
        await expect(inspector.locator('img')).toHaveCount(0);
        await close();
        expect(requests).toEqual([]);
        await cell('remote_image').getByRole('button').click();
        await expect(inspector).toContainText('Preview unavailable');
        expect(requests).toEqual(['https://media.invalid/photo.png']);
        await close();
        await grid
            .locator('.ReactVirtualized__Grid.bg-card')
            .last()
            .evaluate(element => {
                element.scrollLeft = 0;
                element.dispatchEvent(new Event('scroll'));
            });
        const menu = grid.getByRole('button', { name: 'Display as · embedding' });
        await menu.click();
        await page.getByRole('menuitemradio', { name: 'Raw text' }).click();
        await expect(cell('embedding')).toContainText('[0.3,-0.6');
        await menu.click();
        await page.getByRole('menuitemradio', { name: 'Auto' }).click();
        await expect(cell('embedding')).toContainText('8D');
        expect(resultId).toBeTruthy();
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.evaluate(() => localStorage.setItem('theme', 'dark'));
        await page.goto('/' + org + '/artifacts/artifact_' + resultId);
        await expect(cell('embedding')).toContainText('8D', { timeout: 30000 });
        await expect(cell('payload')).toContainText('5 B');
        await expect(page.locator('html')).toHaveClass(/dark/);
        const scroller = grid.locator('.ReactVirtualized__Grid.bg-card').last();
        await scroller.evaluate(el => {
            el.scrollTop = el.scrollHeight;
            el.dispatchEvent(new Event('scroll'));
        });
        await expect(grid.locator('[data-cell="320@@embedding"] [data-renderer="vector"]')).toContainText('8D', { timeout: 20000 });
        await expect(grid.locator('[data-cell="320@@payload"]')).toContainText('5 B');
        await scroller.evaluate(el => {
            el.scrollTop = 0;
            el.dispatchEvent(new Event('scroll'));
        });
        await expect(cell('photo').locator('img')).toBeVisible();
        await cell('metadata').getByRole('button').click();
        await expect(inspector).toContainText('origin');
        await close();
    } finally {
        await action('tab.delete', { connectionId, tabId });
    }
});

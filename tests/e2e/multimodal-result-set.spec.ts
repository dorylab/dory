import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

async function demoWorkspace(page: Page) {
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
    return { action, connections };
}

async function captureResultId(page: Page) {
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
    return () => resultId;
}

test('DuckDB multimodal cells preserve bytes, controls, display preferences and external media consent', async ({ page }) => {
    test.setTimeout(180000);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 2520, height: 1024 });
    const { action, connections } = await demoWorkspace(page);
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
    const getResultId = await captureResultId(page);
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
        const resultId = getResultId();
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

test('bundled multimodal samples render in English and long chart titles stay inside the tooltip', async ({ page }) => {
    test.setTimeout(150000);
    await page.setViewportSize({ width: 2260, height: 1030 });
    const { action, connections } = await demoWorkspace(page);
    const connectionId = connections.find((entry: { connection: { name: string } }) => entry.connection.name === 'Hacker News Demo').connection.id;
    const { tabId } = await action('tab.create', { connectionId, content: 'SELECT * FROM main.multimodal_samples;' });
    try {
        await page.addInitScript(({ connectionId, tabId }) => localStorage.setItem('sqlconsole:activeTabId:' + connectionId, tabId), { connectionId, tabId });
        await page.goto('/');
        const org = new URL(page.url()).pathname.split('/')[1];
        await page.goto('/' + org + '/' + connectionId + '/sql-console');
        await page.getByTestId('run-query').click();
        const results = page.getByTestId('result-table').filter({ visible: true });
        const grid = results.getByTestId('vtable-surface').filter({ visible: true });
        await expect(grid.locator('[data-cell="0@@embedding"]')).toContainText('32D', { timeout: 30000 });
        await expect(grid.locator('[data-cell="0@@notes"]')).toContainText('Tide');
        await expect(grid.locator('[data-cell="0@@photo"] img')).toHaveJSProperty('naturalWidth', 320);
        await expect(grid.locator('[data-cell="0@@clip"] video')).toHaveJSProperty('videoWidth', 320);
        await expect(grid.locator('[data-cell^="0@@"] [data-renderer]')).toHaveCount(7);
        await results.getByRole('tab', { name: 'Charts', exact: true }).click();
        const chart = results.locator('.recharts-wrapper').first();
        const bar = chart.locator('.recharts-bar-rectangle path').first();
        await expect(bar).toBeVisible({ timeout: 20000 });
        for (const [column, mode] of [
            ['embedding', 'light'],
            ['metadata', 'light'],
            ['notes', 'dark'],
        ]) {
            const x = results.getByRole('combobox', { name: 'X', exact: true });
            if ((await x.innerText()).trim() !== column) {
                await x.click();
                await page.getByRole('option', { name: column, exact: true }).click();
                await expect(x).toContainText(column);
            }
            await page.evaluate(theme => document.documentElement.classList.toggle('dark', theme === 'dark'), mode);
            if (mode === 'dark') {
                await chart.evaluate(node => {
                    const root = node.closest('[data-chart]')! as HTMLElement;
                    root.style.width = '285px';
                });
                await expect(chart).toHaveCSS('width', '285px');
            }
            await page.mouse.move(0, 0);
            await bar.hover();
            const tip = chart.locator('.recharts-tooltip-wrapper > div').first();
            await expect(tip).toBeVisible();
            await expect(tip).toContainText('Count');
            await expect(tip.locator('.tabular-nums')).toHaveText('1');
            const title = tip.locator(':scope > div').first();
            await expect(title).toHaveCSS('text-overflow', 'ellipsis');
            await expect(title).toHaveCSS('white-space', 'nowrap');
            await expect(title).toHaveText(column === 'metadata' ? /palette/ : column === 'notes' ? /Palette/ : /^\[/);
            expect(await title.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
            const bounds = (await chart.boundingBox())!;
            expect(await tip.evaluate(el => (el as HTMLElement).offsetWidth)).toBeLessThanOrEqual(320);
            await expect
                .poll(async () => {
                    const rect = (await tip.boundingBox())!;
                    return rect.x + rect.width;
                })
                .toBeLessThanOrEqual(bounds.x + bounds.width + 1);
        }
    } finally {
        await action('tab.delete', { connectionId, tabId });
    }
});

test('DuckDB VARIANT renders per cell and samples only expanded sidebar columns', async ({ page }) => {
    test.setTimeout(155000);
    await page.setViewportSize({ width: 1750, height: 1400 });
    const { action, connections } = await demoWorkspace(page);
    const connectionId = connections.find((entry: { connection: { type: string } }) => entry.connection.type === 'duckdb').connection.id;
    const { tabId } = await action('tab.create', { connectionId, content: 'SELECT id, name, value FROM main.variant_samples ORDER BY id;' });
    const samples: string[] = [];
    const getResultId = await captureResultId(page);
    page.on('request', req => {
        if (!req.url().endsWith('/api/actions/execute')) return;
        const body = req.postDataJSON();
        if (body.actionId === 'schema.describeColumnFields') samples.push(body.input.column);
    });
    try {
        await page.addInitScript(({ connectionId, tabId }) => localStorage.setItem('sqlconsole:activeTabId:' + connectionId, tabId), { connectionId, tabId });
        await page.goto('/');
        const org = new URL(page.url()).pathname.split('/')[1];
        await page.goto('/' + org + '/' + connectionId + '/sql-console');
        await page.getByTestId('run-query').click();
        const grid = page.getByTestId('vtable-surface').filter({ visible: true });
        const cell = (row: number) => grid.locator('[data-cell="' + row + '@@value"]');
        await expect(cell(0).locator('[data-renderer]')).toHaveAttribute('data-renderer', 'json', { timeout: 35000 });
        for (const [i, kind] of ['json', 'json', 'json', 'vector', 'image', 'audio', 'video', 'markdown', 'variant', 'variant', 'binary', 'variant'].entries()) {
            await expect(cell(i).locator('[data-renderer]')).toHaveAttribute('data-renderer', kind);
        }
        await expect(cell(8)).toHaveText('0.97');
        await expect(cell(11)).toHaveText('NULL');
        await cell(1).getByRole('button').click();
        const panel = page.getByTestId('cell-inspector-panel');
        await expect(panel).toContainText('VARIANT → Object');
        await panel.getByRole('button', { name: 'Close', exact: true }).click();
        const tree = page.getByTestId('sql-source-sidebar');
        await tree.getByRole('button', { name: /Expand variant_samples/ }).click();
        const value = tree.locator('[data-column-field="value"]');
        const toggle = value.getByRole('button', { name: /value.*VARIANT/i });
        await expect(toggle).toBeVisible();
        expect(samples).toEqual([]);
        await toggle.click();
        await expect(value).toContainText('12 rows sampled');
        await value.getByRole('button', { name: /attributes/i }).click();
        await expect(value).toContainText('score');
        await expect(value).toContainText('Boolean');
        await expect(value).not.toContainText('Tide');
        await toggle.click();
        await toggle.click();
        await expect(value).toContainText('12 rows sampled');
        expect(samples).toEqual(['value']);
        await tree.getByRole('button', { name: /Expand multimodal_samples/ }).click();
        const meta = tree.locator('[data-column-field="metadata"]');
        await meta.getByRole('button', { name: /metadata/i }).click();
        await expect(meta).toContainText('palette');
        expect(samples).toEqual(['value', 'metadata']);
        await tree.getByRole('button', { name: /Insert SELECT for variant_samples/i }).click();
        await expect(cell(3).locator('polyline')).toBeVisible();
        await expect(cell(5).locator('[data-renderer="audio"]')).toBeVisible();
        await expect(page.getByRole('button', { name: /^(Changes \(|Select row identity|Undo edit|Redo edit)/ })).toHaveCount(0);
        await expect(page.getByText('Read-only', { exact: true })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Current SQL', exact: true })).toBeVisible();
        const resultId = getResultId();
        expect(resultId).toBeTruthy();
        await page.goto('/' + org + '/artifacts/artifact_' + resultId);
        await expect(cell(1).locator('[data-renderer="json"]')).toBeVisible();
        await expect(cell(3)).toContainText('32D');
        await expect(cell(9).locator('[data-renderer="variant"]')).toHaveText('true');
    } finally {
        await action('tab.delete', { connectionId, tabId });
    }
});

test('VARIANT labels follow the UI language while native types, field names and data stay unchanged', async ({ page, context, baseURL }) => {
    test.setTimeout(150000);
    await page.setViewportSize({ width: 1600, height: 1050 });
    const { action, connections } = await demoWorkspace(page);
    const connectionId = connections.find((entry: { connection: { type: string } }) => entry.connection.type === 'duckdb').connection.id;
    const { tabId } = await action('tab.create', { connectionId, content: 'SELECT name, value FROM main.variant_samples ORDER BY id;' });
    try {
        await page.addInitScript(({ connectionId, tabId }) => localStorage.setItem('sqlconsole:activeTabId:' + connectionId, tabId), { connectionId, tabId });
        await page.goto('/');
        const org = new URL(page.url()).pathname.split('/')[1];
        for (const [locale, sample, mixed, object, bool] of [
            ['zh', '已采样 12 行', '混合类型', '对象', '布尔值'],
            ['ja', '12 行をサンプリング', '混在', 'オブジェクト', '真偽値'],
            ['es', '12 filas de muestra', 'Mixto', 'Objeto', 'Booleano'],
            ['en', '12 rows sampled', 'Mixed', 'Object', 'Boolean'],
        ]) {
            await context.addCookies([{ name: 'locale', value: locale, url: baseURL! }]);
            await page.goto('/' + org + '/' + connectionId + '/sql-console');
            const tree = page.getByTestId('sql-source-sidebar');
            await tree.locator('button[aria-label*="variant_samples"]').first().click();
            await expect(tree.locator('[data-column-field="id"]')).toContainText('INTEGER');
            const value = tree.locator('[data-column-field="value"]');
            const toggle = value.getByRole('button', { name: /value.*VARIANT/i });
            await expect(toggle).toHaveAttribute('title', /50/);
            await toggle.click();
            await expect(value.getByText(sample, { exact: true })).toHaveAttribute('title', /12.*50/);
            await expect(value.locator('[data-column-field="[*]"]')).toContainText(mixed);
            await value.locator('[data-column-field="attributes"] button').click();
            await expect(value.locator('[data-column-field="active"]')).toContainText(bool);
            await page.getByTestId('run-query').click();
            const grid = page.getByTestId('vtable-surface').filter({ visible: true });
            await expect(grid.locator('[data-cell="0@@name"]')).toHaveText('Product Profile');
            await grid.locator('[data-cell="0@@value"] button').click();
            await expect(page.getByTestId('cell-inspector-panel')).toContainText('VARIANT → ' + object);
        }
    } finally {
        await action('tab.delete', { connectionId, tabId });
    }
});

test('large Parquet cells load only after user interaction in SQL and artifacts', async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width: 1700, height: 940 });
    const { action, connections } = await demoWorkspace(page);
    const connectionId = connections.find((entry: { connection: { type: string } }) => entry.connection.type === 'duckdb').connection.id;
    const content =
        "SELECT 42 AS id, from_hex(repeat('00FF42', 100000)) AS payload, repeat('lazy-text', 12000) AS notes, photo || from_hex(repeat('00', 70000)) AS picture FROM multimodal_samples LIMIT 1;";
    const { tabId } = await action('tab.create', { connectionId, content });
    const requests: string[] = [];
    page.on('request', request => {
        if (request.url().includes('/api/result-set-cell?')) requests.push(new URL(request.url()).searchParams.get('column')!);
    });
    const getResultId = await captureResultId(page);
    try {
        await page.addInitScript(({ connectionId, tabId }) => localStorage.setItem('sqlconsole:activeTabId:' + connectionId, tabId), { connectionId, tabId });
        await page.goto('/');
        const org = new URL(page.url()).pathname.split('/')[1];
        await page.goto('/' + org + '/' + connectionId + '/sql-console');
        const stream = page.waitForResponse(response => response.url().endsWith('/api/sql-console/query/stream'));
        await page.getByTestId('run-query').click();
        expect((await (await stream).text()).length).toBeLessThan(50000);
        const grid = page.getByTestId('vtable-surface').filter({ visible: true });
        const payload = grid.locator('[data-cell="0@@payload"] [data-renderer="deferred"]');
        const inspector = page.getByTestId('cell-inspector-panel');
        await expect(payload).toBeVisible({ timeout: 35000 });
        const picture = grid.locator('[data-cell="0@@picture"] [data-renderer="deferred"]');
        await expect(picture).toContainText('PNG');
        await expect(picture.locator('img')).toHaveCount(0);
        expect(requests).toEqual([]);
        await payload.getByRole('button').click();
        await expect(inspector).toContainText('00 ff 42', { timeout: 20000 });
        expect(requests).toEqual(['payload']);
        await inspector.getByRole('button', { name: 'Close', exact: true }).click();
        await picture.getByRole('button').click();
        await expect(inspector.locator('img')).toBeVisible();
        await expect.poll(() => inspector.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
        await page.goto('/' + org + '/artifacts/artifact_' + getResultId());
        await expect(payload).toBeVisible({ timeout: 30000 });
        expect(requests).toEqual(['payload', 'picture']);
        const download = page.waitForEvent('download');
        await payload.getByRole('link').click();
        const bytes = await readFile(await (await download).path());
        expect(bytes.equals(Buffer.from('00FF42'.repeat(100000), 'hex'))).toBe(true);
        await page.route('**/api/result-set-cell?**column=notes**', route => route.fulfill({ status: 503 }), { times: 1 });
        const beforeNotes = requests.length;
        await grid.locator('[data-cell="0@@notes"] button').click();
        await inspector.getByRole('button', { name: 'Retry' }).click();
        await expect(inspector).toContainText('lazy-textlazy-text');
        expect(requests.slice(beforeNotes)).toEqual(['notes', 'notes']);
    } finally {
        await action('tab.delete', { connectionId, tabId });
    }
});

test('all twelve sample rows arrive in the first stream preview without a second page read', async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width: 1780, height: 1380 });
    const { action, connections } = await demoWorkspace(page);
    const connectionId = connections.find((entry: { connection: { type: string } }) => entry.connection.type === 'duckdb').connection.id;
    const content = await readFile('docs/examples/lazy-parquet-cells.sql', 'utf8');
    const { tabId } = await action('tab.create', { connectionId, content });
    const reads: string[] = [];
    page.on('request', request => {
        if (request.url().includes('/api/result-set-cell?')) reads.push('cell');
        if (request.url().endsWith('/api/actions/execute') && request.postDataJSON()?.actionId === 'resultSet.rows.read') reads.push('page');
    });
    try {
        await page.addInitScript(({ connectionId, tabId }) => localStorage.setItem('sqlconsole:activeTabId:' + connectionId, tabId), { connectionId, tabId });
        await page.goto('/');
        const org = new URL(page.url()).pathname.split('/')[1];
        await page.goto('/' + org + '/' + connectionId + '/sql-console');
        // Hold back the final result event so the test cannot accidentally
        // pass by rendering a second page after the artifact is complete.
        await page.evaluate(() => {
            const original = window.fetch;
            window.fetch = async (...args) => {
                const response = await original(...args);
                if (!response.url.endsWith('/api/sql-console/query/stream')) return response;
                const body = await response.text();
                const lines = body.trimEnd().split('\n');
                const first = lines.findIndex(line => JSON.parse(line).type === 'result-completed');
                const encoder = new TextEncoder();
                return new Response(
                    new ReadableStream({
                        start(controller) {
                            controller.enqueue(encoder.encode(lines.slice(0, first + 1).join('\n') + '\n'));
                            window.addEventListener(
                                'resume-query',
                                () => {
                                    controller.enqueue(encoder.encode(lines.slice(first + 1).join('\n') + '\n'));
                                    controller.close();
                                },
                                { once: true },
                            );
                        },
                    }),
                    { headers: response.headers },
                );
            };
        });
        await page.getByTestId('run-query').click();
        const grid = page.getByTestId('vtable-surface').filter({ visible: true });
        await expect(grid.locator('[data-cell="11@@id"]')).toHaveText('12');
        await expect(grid.locator('[data-cell="0@@picture"] img')).toBeVisible();
        await expect(grid.locator('[data-cell="11@@payload"] [data-renderer="deferred"]')).toContainText('293 KB');
        expect(reads).toEqual([]);
        const notes = grid.locator('[data-cell="11@@notes"] button');
        await expect(notes).toBeDisabled();
        await expect(notes).toContainText('Sample 12');
        await page.evaluate(() => window.dispatchEvent(new Event('resume-query')));
        await expect(notes).toBeEnabled();
        expect(reads).toEqual([]);
        await notes.click();
        await expect(page.getByTestId('cell-inspector-panel')).toContainText('Sample 12');
        expect(reads).toEqual(['cell']);
    } finally {
        await action('tab.delete', { connectionId, tabId });
    }
});

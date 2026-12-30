import type { WorkVisual, WorkDocumentView, DashboardMetric } from '@dory/shared/types/work-document';
import { expect } from '@playwright/test';

import { editableReport } from '../../apps/web/lib/work-documents/report-core';
import { reportLayoutItems, toUnifiedReport } from '../../apps/web/lib/work-documents/report-layout';
import { renderWorkHtml } from '../../apps/web/lib/work-documents/render';
import { marginPreset } from '../../apps/web/lib/work-documents/report-simulation';
import { test, expectAppHealthy } from './fixtures';
import { createWorkbenchConnection, mockWorkbenchApis } from './helpers/workbench';
import { mockReportWorkingCopy } from './helpers/report-working-copy';

const connection = createWorkbenchConnection();
const capturedAt = '2026-08-12T09:00:00Z';
const inputs = [
    { location: 'Hangzhou', channel: 'Stores', sales: 380000, orders: 10123, cost: 137000 },
    { location: 'Hangzhou', channel: 'Online', sales: 324075.4, orders: 8523, cost: 105215 },
    { location: 'Shenzhen', channel: 'Partners', sales: 20000, orders: 179, cost: 9000 },
];
function sampleReport(): WorkDocumentView {
    const aliases = [
        { filterId: 'cities', column: 'location' },
        { filterId: 'channel', column: 'channel' },
    ];
    const measures: DashboardMetric[] = [
        { mode: 'sum', numerator: 'sales' },
        { mode: 'sum', numerator: 'orders' },
        { mode: 'margin', numerator: 'sales', denominator: 'cost' },
        { mode: 'ratio', numerator: 'sales', denominator: 'orders' },
    ];
    const kpis: WorkVisual[] = measures.map((metric, i) => ({
        id: 'kpi' + i,
        title: ['Revenue', 'Orders', 'Margin', 'Average'][i],
        evidenceId: 'totals',
        type: 'metric',
        metric: { column: metric.numerator, rowIndex: 0, format: i === 2 ? 'percent' : 'number', precision: i === 1 ? 0 : 2 },
    }));
    const base = { capturedAt, title: 'Sales', sql: 'SELECT * FROM orders', connectionId: connection.connection.id, connectionName: 'Orders', runId: null, truncated: false };
    const visuals: WorkVisual[] = [
        ...kpis,
        { id: 'city', title: 'City', type: 'chart', chart: { type: 'bar', xKey: 'city', yKey: 'sales' }, evidenceId: 'cities' },
        { id: 'detail', title: 'Orders', type: 'table', evidenceId: 'rows', simulation: marginPreset('sales', 'cost') },
    ];
    const content = editableReport({
        markdown: visuals.map(item => '![' + item.title + '](dory://visual/' + item.id + ')').join('\n\n'),
        visuals,
        knowledge: [],
        evidence: [
            { ...base, artifactId: 'totals', columns: ['sales', 'orders'], rows: [{ sales: 724075.4, orders: 18825 }], rowCount: 1 },
            {
                ...base,
                artifactId: 'cities',
                columns: ['city', 'sales'],
                rows: [
                    { city: 'Hangzhou', sales: 704075.4 },
                    { city: 'Shenzhen', sales: 20000 },
                ],
                rowCount: 2,
            },
            { ...base, artifactId: 'rows', columns: Object.keys(inputs[0]), rows: inputs, rowCount: inputs.length },
        ],
    });
    content.layouts = {
        version: 1,
        defaultLayout: 'dashboard',
        dashboardPages: [
            { id: 'overview', label: 'Overview' },
            { id: 'detail', label: 'Details' },
        ],
        dashboardFilters: [
            { id: 'cities', column: 'city', label: 'Region', kind: 'category' },
            { id: 'channel', column: 'channel', label: 'Channel', kind: 'category', pageId: 'detail', parentId: 'cities' },
        ],
        dashboard: reportLayoutItems(content, 'dashboard').items.map(({ placement, block }, index) => ({
            ...placement,
            pageId: block.visualId === 'detail' ? 'detail' : 'overview',
            binding:
                block.kind === 'metric'
                    ? { sourceVisualId: 'detail', metric: measures[index], filters: aliases }
                    : block.visualId === 'city'
                      ? { drill: { detailVisualId: 'detail', columns: ['location', 'channel'] } }
                      : { filters: aliases },
        })),
    };
    return {
        id: 'test-interactions',
        title: 'Orbit Coffee',
        createdAt: capturedAt,
        updatedAt: capturedAt,
        revision: 1,
        chatId: null,
        archivedAt: null,
        scope: { connectionIds: [connection.connection.id] },
        content,
        status: 'ready',
    };
}

test('reader switches dashboard pages and drills into detail, changing only local simulations', async ({ page, appErrors }) => {
    test.setTimeout(180_000);
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    const document = sampleReport();
    document.content = toUnifiedReport(document.content);
    await mockReportWorkingCopy(page, document);
    let writes = 0;
    await page.route('**/api/work-documents/test-interactions/reviews*', route => route.fulfill({ json: { edits: [] } }));
    await page.route('**/api/work-documents/test-interactions', route => {
        if (route.request().method() !== 'GET') writes++;
        return route.fulfill({ json: { document, versions: [], workspace: null, editorOwnerId: 'demo' } });
    });
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    await page.goto('/' + organization + '/reports/test-interactions');
    const region = page.getByTestId('report-global-filters').getByRole('button', { name: /Region/ });
    const kpi = (i: number) => page.locator('[data-visual="kpi' + i + '"]');
    await expect(kpi(0)).toContainText('724,075.40');
    await region.click();
    await page.getByRole('checkbox', { name: 'Hangzhou' }).check();
    await page.keyboard.press('Escape');
    for (const [i, value] of ['704,075.40', '18,646', '65.60%', '37.76'].entries()) await expect(kpi(i)).toContainText(value);
    const drill = page.getByTestId('report-drill');
    const bar = page.locator('[data-visual="city"] .recharts-bar-rectangle path').first();
    await bar.click();
    await drill.getByText('Stores', { exact: true }).click();
    await expect(drill.locator('[data-visual="detail"]')).toContainText('380000');
    await drill.getByRole('button', { name: 'Drill path' }).click();
    await page.getByTestId('report-page').filter({ hasText: 'Details' }).click();
    await expect(region).toContainText('Hangzhou');
    const detail = page.locator('section[data-layout-block="v_0_detail"] [data-visual="detail"]');
    await expect(detail.getByRole('table')).toBeVisible();
    await expect(detail.getByRole('textbox', { name: 'Filter saved rows' })).toHaveCount(0);
    await expect(detail.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0);
    const scenario = page.getByTestId('report-simulation');
    const requests: string[] = [];
    page.on('request', request => {
        if (request.url().endsWith('/api/chat') || request.url().endsWith('/api/actions/execute')) requests.push(request.url());
    });
    await scenario.getByRole('slider').fill('5');
    for (const value of ['739,279.17', '497,064.17', '67.24%']) await expect(scenario).toContainText(value);
    const reader = await page.context().newPage();
    try {
        await mockWorkbenchApis(reader, { initialConnections: [connection] });
        await mockReportWorkingCopy(reader, document);
        await reader.route('**/api/work-documents/test-interactions/reviews*', route => route.fulfill({ json: { edits: [] } }));
        await reader.route('**/api/work-documents/test-interactions', route => route.fulfill({ json: { document, versions: [], workspace: null, editorOwnerId: 'demo' } }));
        await reader.goto(page.url());
        await reader
            .getByTestId('report-global-filters')
            .getByRole('button', { name: /Region/ })
            .click();
        await reader.getByRole('checkbox', { name: 'Hangzhou' }).check();
        await reader.keyboard.press('Escape');
        await reader.getByTestId('report-page').filter({ hasText: 'Details' }).click();
        await expect(reader.getByTestId('report-simulation').getByRole('slider')).toHaveValue('0');
        await expect(reader.getByTestId('report-simulation')).toContainText('65.60%');
        await expect(scenario.getByRole('slider')).toHaveValue('5');
    } finally {
        await reader.close();
    }
    await scenario.getByRole('button', { name: 'Reset to actual' }).click();
    await expect(scenario).not.toContainText('67.24%');
    await expect(scenario.getByRole('slider')).toHaveValue('0');
    await expect(scenario).toContainText('65.60%');
    expect(requests).toEqual([]);
    await page
        .getByTestId('report-page-filters')
        .getByRole('button', { name: /Channel/ })
        .click();
    await expect(page.getByRole('checkbox', { name: 'Partners' })).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Online' }).check();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-visual="detail"]')).not.toContainText('Stores');
    await page.getByTestId('report-page').filter({ hasText: 'Overview' }).click();
    await expect(kpi(0)).toContainText('704,075.40');
    await page.getByTestId('report-layout-slides').click();
    const stage = page
        .locator('[tabindex="0"]')
        .filter({ has: page.getByRole('button', { name: 'Next slide' }) })
        .last();
    await expect(stage.getByTestId('report-presentation-filters')).toContainText('Hangzhou');
    await expect(kpi(0)).toContainText('704,075.40');
    await stage.focus();
    await page.keyboard.press('End');
    await expect(page.locator('[data-visual="detail"]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('report-layout-slides')).toHaveAttribute('aria-pressed', 'false');
    await expect(region).toContainText('Hangzhou');
    await expect(kpi(0)).toContainText('704,075.40');
    await page.getByTestId('report-global-filters').getByRole('button', { name: 'Reset' }).click();
    await expect(kpi(0)).toContainText('724,075.40');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.document.documentElement.classList.add('dark'));
    await expect.poll(() => page.evaluate(() => window.document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(writes).toBe(0);
    await expectAppHealthy(appErrors);
});

test('editing preserves the dashboard grid, typography, bound values and page visibility', async ({ page, appErrors }) => {
    test.setTimeout(180_000);
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    const document = sampleReport();
    const intro = '## Quarterly results\n\nSales by location.\n\n';
    const content = toUnifiedReport(document.content);
    content.body = intro + content.body + '\n\n<Chart source="city" />\n\nDetails note.';
    content.markdown = intro + content.markdown + '\n\n![City](dory://visual/city)\n\nDetails note.';
    const [heading, paragraph, revenue, orders, margin, average, city, detail, secondCity, note] = reportLayoutItems(content, 'dashboard').items.map(item => item.placement);
    content.layouts!.dashboard = [
        heading,
        paragraph,
        average,
        revenue,
        { ...orders, hidden: true },
        margin,
        city,
        { ...detail, columns: 7 },
        { ...secondCity, pageId: 'detail', columns: 5 },
        { ...note, pageId: 'detail' },
    ];
    document.content = content;
    await mockReportWorkingCopy(page, document);
    await page.route('**/api/work-documents/test-interactions', route => route.fulfill({ json: { document, versions: [], workspace: null, editorOwnerId: 'demo' } }));
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/')[1];
    await page.goto('/' + organization + '/reports/test-interactions');

    const toolbar = page.getByTestId('report-toolbar');
    const edit = toolbar.getByRole('button', { name: 'Edit', exact: true });
    const visual = (id: string) => page.locator(`[data-visual="${id}"]:visible`);
    const overview = async () => {
        await expect(visual('kpi3')).toContainText('38.46');
        await expect(visual('kpi0')).toContainText('724,075.40');
        await expect(visual('kpi1')).toHaveCount(0);
        await expect(visual('detail')).toHaveCount(0);
        await expect(visual('city').locator('.recharts-wrapper')).toBeVisible();
        await expect(visual('city').getByText('City', { exact: true }).filter({ visible: true })).toHaveCount(1);
        const centers = await page.getByTestId('report-global-filters').evaluate(row =>
            Array.from(row.querySelectorAll('span:has(svg), svg, button'), element => {
                const box = element.getBoundingClientRect();
                return box.y + box.height / 2;
            }),
        );
        expect(centers.length).toBeGreaterThanOrEqual(3);
        expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
        const prose = ['Quarterly results', 'Sales by location.'].map(text => page.getByText(text, { exact: true }));
        const elements = [...prose, ...['kpi3', 'kpi0', 'kpi2', 'city'].map(visual)];
        const boxes = await Promise.all(
            elements.map(element =>
                element.evaluate(node => {
                    const { x, y, width, height } = node.getBoundingClientRect();
                    const { fontSize, lineHeight } = getComputedStyle(node);
                    return { x, y, width, height, fontSize, lineHeight };
                }),
            ),
        );
        return boxes.map(({ x, y, width, height, fontSize, lineHeight }, i) => ({
            x: Math.round(x),
            y: Math.round(y - boxes[0].y),
            width: Math.round(width),
            ...(i < prose.length && { height: Math.round(height), fontSize, lineHeight }),
        }));
    };
    await expect(edit).toBeEnabled({ timeout: 60_000 });
    const reading = await overview();
    expect(reading[2].x).toBeLessThan(reading[3].x);
    expect(reading[2].y).toBe(reading[4].y);
    const desktop = page.viewportSize()!;
    const mobile = { width: 390, height: 844 };
    await page.setViewportSize(mobile);
    const stacked = await overview();
    expect(stacked[2].y).toBeLessThan(stacked[3].y);
    await page.setViewportSize(desktop);
    await edit.click();
    const editor = page.getByTestId('report-block-editor');
    await expect(editor).toBeVisible();
    expect(await overview()).toEqual(reading);
    await page.setViewportSize(mobile);
    expect(await overview()).toEqual(stacked);
    await page.setViewportSize(desktop);
    await page.getByTestId('report-page').filter({ hasText: 'Details' }).click();
    await expect(visual('detail').getByRole('table')).toBeVisible();
    await expect(visual('city').locator('.recharts-wrapper')).toBeVisible();
    const [table, chart] = await Promise.all(['v_0_detail', 'v_1_city'].map(id => editor.locator(`[data-layout-block="${id}"]`).boundingBox()));
    expect(table!.y).toEqual(chart!.y);
    expect(table!.width / chart!.width).toBeCloseTo(1.5, 2);
    await editor.getByText('Details note.', { exact: true }).click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('Only on Details.');
    await expect(editor.getByText('Only on Details.', { exact: true })).toBeVisible();
    await expect(page.locator('[data-visual^="kpi"]:visible')).toHaveCount(0);
    await page.getByTestId('report-page').filter({ hasText: 'Overview' }).click();
    const summary = editor.locator('.bn-inline-content').filter({ hasText: 'Sales by location.' });
    await summary.click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await page.keyboard.insertText(' Updated.');
    await expect(summary).toContainText('Sales by location. Updated.');
    await toolbar.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(page.getByText('Sales by location. Updated.', { exact: true })).toBeVisible();
    await expect(page.getByText('Only on Details.', { exact: true })).toBeHidden();
    await expect(visual('kpi0')).toContainText('724,075.40');
    await expect(visual('kpi3')).toContainText('38.46');
    await expect(visual('kpi1')).toHaveCount(0);
    await page.getByTestId('report-page').filter({ hasText: 'Details' }).click();
    await expect(page.getByText('Only on Details.', { exact: true })).toBeVisible();
    await expectAppHealthy(appErrors);
});

test('author converts the layout, adjusts column widths and page breaks in the same working copy', async ({ page, appErrors }) => {
    test.setTimeout(180_000);
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    const document = sampleReport();
    await mockReportWorkingCopy(page, document);
    await page.route('**/api/work-documents/test-interactions/reviews*', route => route.fulfill({ json: { edits: [] } }));
    await page.route('**/api/work-documents/test-interactions', route => {
        expect(route.request().method()).toBe('GET');
        return route.fulfill({
            json: { document, versions: [], workspace: { workId: 'test-interactions', connectionId: connection.connection.id }, editorOwnerId: 'demo', unifiedWrites: true },
        });
    });
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    await page.goto('/' + organization + '/reports/test-interactions');
    const arrange = page.getByTestId('report-arrange');
    const save = page.getByTestId('report-toolbar').getByRole('button', { name: 'Save', exact: true });
    const edit = page.getByTestId('report-toolbar').getByRole('button', { name: 'Edit', exact: true });
    await edit.click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByTestId('report-block-editor').getByTestId('report-visual-actions').last().click();
    await expect(page.getByRole('menuitem', { name: 'Ask about this component' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Open SQL workspace' })).toBeVisible();
    await page.keyboard.press('Escape');
    await arrange.click();
    await page.getByTestId('report-dashboard-config').click();
    await page.getByTestId('report-dashboard-add-page').click();
    await page.getByRole('textbox', { name: 'Page', exact: true }).last().fill('Retail');
    await page.getByTestId('report-dashboard-save-pages').click();
    await page.getByTestId('report-binding-editor').last().click();
    await page.getByTestId('report-grain').fill('City and channel');
    await page.getByRole('dialog').getByRole('button', { name: 'Apply to draft', exact: true }).click();
    await page.getByTestId('report-simulation-editor').last().click();
    const formula = page.getByRole('textbox', { name: 'Formula', exact: true }).first();
    await formula.fill('profit + 1');
    await page.getByTestId('report-simulation-apply').click();
    await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
    await formula.fill('sum([sales]) * (1 + change / 100) + 5');
    await page.getByTestId('report-simulation-apply').click();
    const city = page.locator('section[data-layout-block="v_0_city"]');
    await expect(city).toHaveAttribute('data-columns', '6');
    await city.getByTestId('report-resize').press('ArrowRight');
    await expect(city).toHaveAttribute('data-columns', '7');
    await city.getByTestId('report-break-before').click();
    await expect(city.getByTestId('report-break-before')).toHaveAttribute('aria-pressed', 'true');
    expect(document.revision).toBe(1);
    await save.click();
    await expect(edit).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('report-page').filter({ hasText: 'Retail' })).toBeVisible();
    expect(document.content.visuals.at(-1)?.simulation?.outputs[0].formula).toContain('+ 5');
    expect(document.content.layouts?.dashboard?.at(-1)?.binding?.grain).toEqual('City and channel');
    expect(document.content.layouts?.unified).toBe(true);
    expect(document.content.layouts?.slides).toBeUndefined();
    expect(document.content.layouts?.dashboard?.find(item => item.id === 'v_0_city')).toMatchObject({ breakBefore: true, columns: 7 });
    expect(document.revision).toBe(2);
    await page.getByTestId('report-layout-slides').click();
    await expect(city).toHaveCount(0);
    await page.getByTestId('report-slides').getByRole('button', { name: 'Next slide' }).click();
    await expect(city).toBeVisible();
    await expectAppHealthy(appErrors);
});
test('full results stay local, cancellation and changing filters ignore earlier requery responses', async ({ page, appErrors }) => {
    test.setTimeout(180_000);
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    const doc = sampleReport();
    doc.content = toUnifiedReport(doc.content);
    await mockReportWorkingCopy(page, doc);
    const detail = doc.content.evidence.find(source => source.artifactId === 'rows')!;
    detail.truncated = true;
    detail.rows = [inputs[0]];
    const requests: string[] = [];
    let release!: () => void;
    const wait = new Promise<void>(resolve => {
        release = resolve;
    });
    await page.route('**/api/work-documents/test-interactions/reviews*', route => route.fulfill({ json: { edits: [] } }));
    await page.route('**/api/work-documents/test-interactions', route => route.fulfill({ json: { document: doc, versions: [], workspace: null, editorOwnerId: 'demo' } }));
    await page.route('**/api/actions/execute', async route => {
        const { actionId, input } = route.request().postDataJSON();
        if (actionId !== 'report.explore') return route.fallback();
        requests.push(input.mode);
        expect(input.placementId).toBe('v_0_kpi0');
        if (input.mode === 'requery') expect(input.filters[0].column).toBe('location');
        const rows =
            input.mode === 'retained'
                ? inputs
                : inputs.filter(item => input.filters[0].values.includes(item.location)).map(row => ({ ...row, sales: row.location === 'Hangzhou' ? 88 : 3000 }));
        if (requests.length === 2) await wait;
        await route.fulfill({ json: { ok: true, data: { rows, capturedAt } } });
    });
    await page.goto('/');
    const org = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    await page.goto('/' + org + '/reports/test-interactions');
    const kpi = page.locator('section[data-layout-block="v_0_kpi0"]');
    await expect(kpi).toContainText('Preview only');
    await kpi.getByTestId('report-load-full').click();
    await expect(kpi).toContainText('724,075.40');
    const global = page.getByTestId('report-global-filters');
    const city = async (value: string) => {
        await global.getByRole('button', { name: /Region/ }).click();
        await page.getByRole('checkbox', { name: value }).check();
        await page.keyboard.press('Escape');
    };
    const rerun = async () => {
        await kpi.getByRole('button', { name: 'Rerun with filters' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Rerun with filters' }).click();
    };
    await city('Hangzhou');
    await expect(kpi).toContainText('704,075.40');
    expect(requests).toEqual(['retained']);
    await rerun();
    await expect.poll(() => requests.length).toBe(2);
    await kpi.getByRole('button', { name: 'Cancel' }).click();
    await global.getByRole('button', { name: 'Reset' }).click();
    await city('Shenzhen');
    await rerun();
    await expect(kpi).toContainText('3,000.00');
    release();
    await expect(kpi).toContainText('Temporary query result');
    await expect(kpi).toContainText('3,000.00');
    await page.getByTestId('report-layout-slides').click();
    await expect(page.getByTestId('report-presentation-filters')).toContainText('Shenzhen');
    await expect(kpi).toContainText('3,000.00');
    await page.getByTestId('report-layout-slides').click();
    await expect(kpi).toContainText('Temporary query result');
    await expect(kpi).toContainText('3,000.00');
    await global.getByRole('button', { name: 'Reset' }).click();
    await expect(kpi).toContainText('Preview only');
    expect(requests).toEqual(['retained', 'requery', 'requery']);

    // React Query revalidates access on visibility changes. Refetching the
    // same permissions should preserve results, losing them must clear rows.
    let allowed = true;
    const access = await (await page.request.get('/api/organization/access')).json();
    await page.route('**/api/organization/access*', route => {
        const json = structuredClone(access);
        if (!allowed) json.data.access.permissions.data.read = false;
        return route.fulfill({ json });
    });
    const revalidate = async () => {
        const refreshed = page.waitForResponse('**/api/organization/access*', { timeout: 10000 });
        await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
        await (await refreshed).finished();
    };
    const load = kpi.getByTestId('report-load-full');
    await load.click();
    await expect(kpi).toContainText('724,075.40');
    await revalidate();
    await city('Hangzhou');
    await expect(kpi).toContainText('704,075.40');
    allowed = false;
    await revalidate();
    await expect(kpi).not.toContainText('704,075.40');
    await expect(load).toHaveCount(0);
    allowed = true;
    await revalidate();
    await expect(load).toBeVisible();
    await expect(kpi).toContainText('Preview only');
    expect(requests).toEqual(['retained', 'requery', 'requery', 'retained']);
    await page.unroute('**/api/organization/access*');
    await expectAppHealthy(appErrors);
});

test('published dashboard amounts fit a single line on a laptop, tablet and phone', async ({ page }) => {
    const document = sampleReport();
    const revenue = document.content.visuals[0];
    revenue.metric = { column: 'sales', rowIndex: 0, format: 'currency', precision: 2, currency: 'CNY' };
    document.content.evidence[0].rows[0].sales = 3462929.4;
    await page.setContent(renderWorkHtml(document, 'en', 'dashboard'));
    const amount = page.locator('.metric').first();
    await expect(amount).toHaveText('CN¥3,462,929.40');
    for (const width of [1512, 900, 720, 390]) {
        await page.setViewportSize({ width, height: 820 });
        const lines = await amount.evaluate(element => {
            const range = document.createRange();
            range.selectNodeContents(element);
            return range.getClientRects().length;
        });
        expect(lines, 'amount at ' + width).toBe(1);
    }
});

test('an offline three-slide export prints exactly one page per section', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium PDF');
    const document = sampleReport();
    const { visuals, evidence } = document.content;
    const markdown = [
        '## Overview',
        ...visuals.slice(0, 4).map(v => '![' + v.title + '](dory://visual/' + v.id + ')'),
        '## Channel analysis',
        '![Chart](dory://visual/city)',
        '## Hangzhou scenario',
        '![Orders](dory://visual/detail)',
    ].join('\n\n');
    document.content = toUnifiedReport(editableReport({ markdown, visuals, evidence, knowledge: [] }));
    const html = renderWorkHtml(document, 'en', 'slides');
    await page.context().setOffline(true);
    await page.setContent(html);
    const slides = page.locator('section.slides');
    await expect(slides).toHaveCount(3);
    for (const [index, title] of ['Overview', 'Channel analysis', 'Hangzhou scenario'].entries()) await expect(slides.nth(index)).toContainText(title);
    const pdf = await page.pdf({ format: 'A4', preferCSSPageSize: true });
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(3);
});

test('AI review compares formatted fields and all layouts, and a conflicting proposal can only be discarded', async ({ page, appErrors }) => {
    test.setTimeout(150_000);
    await mockWorkbenchApis(page, { initialConnections: [connection] });
    const document = sampleReport();
    await mockReportWorkingCopy(page, document);
    const preview = (column: string, value: number, display: string) => ({
        title: 'Orbit Coffee',
        body: '## Overview',
        filters: [],
        knowledge: [],
        groups: [{ id: 'profit', text: 'Margin', references: [], needsReview: true }],
        sources: [
            {
                artifactId: 'kpi',
                title: 'Aggregate',
                sql: 'SELECT total_gross_profit, gross_margin_pct FROM totals',
                capturedAt,
                rows: [{ total_gross_profit: 461860.4, gross_margin_pct: 65.63 }],
                rowCount: 1,
            },
        ],
        visuals: [
            {
                id: 'margin',
                title: 'Margin',
                type: 'metric',
                evidenceId: 'kpi',
                metric: { column, rowIndex: 0, format: 'percent', percentScale: 'whole' },
                placements: ['document', 'dashboard', 'slides'].map(layout => ({
                    layout,
                    visualId: 'margin',
                    hidden: false,
                    page: layout === 'dashboard' ? 'Overview' : undefined,
                })),
                values: [{ column, rowIndex: 0, value, display }],
            },
        ],
    });
    const edit = {
        requestId: 'edit-1',
        token: 'a7b0bc4f-f7a2-45af-9fa5-5df22581efca',
        version: 1,
        submittedAt: capturedAt,
        reasons: ['fields'],
        stale: false,
        before: preview('total_gross_profit', 461860.4, '461,860.40%'),
        after: preview('gross_margin_pct', 65.63, '65.63%'),
    };
    const decisions: string[] = [];
    await page.route('**/api/work-documents/test-interactions/reviews*', async route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: { edits: decisions.includes('discard') ? [] : [edit] } });
        const body = route.request().postDataJSON();
        decisions.push(body.action);
        if (body.action === 'approve') {
            expect(body.reviewedEvidenceGroupIds).toEqual(['profit']);
            edit.stale = true;
            return route.fulfill({ status: 409, json: { error: 'Report changed' } });
        }
        await route.fulfill({ json: { revision: null } });
    });
    await page.route('**/api/work-documents/test-interactions', route => route.fulfill({ json: { document, versions: [], workspace: null, editorOwnerId: 'demo' } }));
    await page.goto('/');
    const organization = new URL(page.url()).pathname.split('/').filter(Boolean)[0];
    await page.goto('/' + organization + '/reports/test-interactions');
    await page.getByTestId('report-review-open').click();
    const dialog = page.getByRole('dialog');
    for (const label of ['461,860.40%', '65.63%', 'gross_margin_pct', 'total_gross_profit']) await expect(dialog).toContainText(label);
    await expect(dialog.getByTestId('report-review-layouts')).toHaveCount(2);
    for (const layout of ['Document', 'Dashboard', 'Present']) await expect(dialog.getByTestId('report-review-layouts').last()).toContainText(layout);
    const approve = dialog.getByTestId('report-review-confirm');
    await expect(approve).toBeDisabled();
    await dialog.getByRole('checkbox').check();
    await approve.click();
    await expect(dialog).toContainText('The report has changed');
    await expect(approve).toBeDisabled();
    await dialog.getByTestId('report-review-discard').click();
    await expect(page.getByTestId('report-review-open')).toHaveCount(0);
    expect(decisions).toEqual(['approve', 'discard']);
    await expectAppHealthy(appErrors);
});

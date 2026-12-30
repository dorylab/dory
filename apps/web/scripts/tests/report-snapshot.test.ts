import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReportSnapshotSelection } from '@dory/shared/types/report-snapshot';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';

import { editableReport, reportEmbeds } from '@/lib/work-documents/report-core';
import { buildReportSnapshot, renderReportSnapshot, reportSnapshotSchema, reportSnapshotText, snapshotItems, snapshotSelectionSchema } from '@/lib/work-documents/report-snapshot';

function orders(): WorkDocumentContent {
    return {
        markdown: '# 订单\n\n**5 月**销售额最高。[证据](dory://evidence/private-source)\n\n![订单](dory://visual/records)\n\n排除这条说明',
        visuals: [{ id: 'records', type: 'table', title: '订单明细', evidenceId: 'private-source' }],
        evidence: [
            {
                artifactId: 'private-source',
                connectionId: 'private-connection',
                connectionName: 'private-db',
                sql: 'SELECT * FROM private_table',
                title: 'sensitive-query',
                capturedAt: '2026-06-01T00:00:00.000Z',
                runId: 'private-run',
                rowCount: 500,
                truncated: false,
                columns: ['order', 'month', 'email', 'sales'],
                rows: Array.from({ length: 500 }, (_, i) => ({
                    order: i + 1,
                    month: i < 80 ? 'May' : 'excluded-month',
                    email: 'private@example.test',
                    sales: 500 - i,
                    unlisted: 'raw-object',
                })),
            },
        ],
        knowledge: [{ ref: 'private-ref', title: 'internal glossary', revision: '3', content: 'secret' }],
    };
}
const view = { id: 'v_0_records', search: 'mAy', hidden: ['email'], sorting: [{ id: 'order', desc: true }] };
const options = { title: 'Olist', layout: 'document', version: 3, locale: 'zh' } as const;
function selectedOrders() {
    const content = orders();
    const selection: ReportSnapshotSelection = { tables: [view] };
    const items = snapshotItems(content, options.layout, selection);
    assert.deepEqual(
        items.map(item => item.kind),
        ['text', 'text', 'table', 'text'],
    );
    assert.equal(items[2].rows, 80);
    assert.equal(items[2].columns, 3);
    selection.itemIds = items.slice(0, -1).map(item => item.id);
    return buildReportSnapshot(content, { ...options, selection });
}

test('all filtered rows in display order, only visible columns, no source metadata or unsupported actions', () => {
    const snapshot = selectedOrders();
    const table = snapshot.blocks[2];
    assert.equal(table.kind, 'table');
    assert.deepEqual(table.columns, ['order', 'month', 'sales']);
    assert.equal(table.rows.length, 80);
    assert.deepEqual(table.rows[0], ['80', 'May', '421']);
    assert.deepEqual(table.rows.at(-1), ['1', 'May', '500']);
    const html = renderReportSnapshot(snapshot);
    for (const value of [JSON.stringify(snapshot), html, reportSnapshotText(snapshot)]) {
        assert.match(value, /5 月销售额最高/);
        assert.doesNotMatch(value, /email|excluded-month|private|secret|records|SELECT|raw-object|dory:|排除这条说明|sensitive-query/);
    }
    assert.equal(html.match(/<tbody /g)?.length, 4);
    assert.equal(html.match(/<td>May<\/td>/g)?.length, 80);
    assert.equal(reportSnapshotText(snapshot).match(/"May"/g)?.length, 80);
    assert.ok(reportSnapshotSchema.safeParse(JSON.parse(JSON.stringify(snapshot))).success);
    assert.ok(!reportSnapshotSchema.safeParse({ ...snapshot, sql: 'extra' }).success);
    assert.ok(!reportSnapshotSchema.safeParse({ ...snapshot, blocks: [{ ...table, rows: [['too', 'short']] }] }).success);
    assert.ok(!reportSnapshotSchema.safeParse({ ...snapshot, blocks: [{ ...table, actions: ['edit'] }] }).success);
    assert.ok(!snapshotSelectionSchema.safeParse({ tables: [{ ...view, rows: [] }] }).success);
});

test('hidden placements, hidden pages and individual checkbox choices survive dashboard and legacy slide projection', () => {
    const content = orders();
    content.markdown += '\n\n![Trend](dory://visual/trend)\n\n![Hidden](dory://visual/hidden)\n\n![Cost](dory://visual/cost)';
    content.visuals.push(
        { id: 'trend', type: 'chart', title: 'Sales', evidenceId: 'private-source', chart: { type: 'line', xKey: 'order', yKey: 'sales' } },
        { id: 'hidden', type: 'metric', title: 'hidden placement', evidenceId: 'private-source', metric: { column: 'sales', rowIndex: 0 } },
        { id: 'cost', type: 'metric', title: 'hidden page', evidenceId: 'private-source', metric: { column: 'sales', rowIndex: 1 } },
    );
    content.layouts = {
        version: 1,
        defaultLayout: 'dashboard',
        dashboardPages: [
            { id: 'main', label: 'Overview' },
            { id: 'restricted', label: 'private', hidden: true },
        ],
        dashboardFilters: [{ id: 'period', column: 'month', label: 'Month', kind: 'category', defaults: ['May'] }],
        dashboard: [{ id: 'v_0_records' }, { id: 'v_0_hidden', hidden: true }, { id: 'v_0_cost', pageId: 'restricted' }, { id: 'v_0_trend' }],
    };
    const selection = { tables: [{ ...view, search: '' }] };
    for (const layout of ['dashboard', 'slides'] as const) {
        const items = snapshotItems(content, layout, selection);
        assert.ok(items.every(item => !item.title.includes('hidden')));
        const result = buildReportSnapshot(content, { ...options, layout, selection });
        const chart = result.blocks.find(b => b.kind === 'chart');
        assert.equal(chart?.points.length, 80);
        assert.deepEqual(chart?.points[0], { label: '1', values: [500] });
        assert.equal(result.blocks.find(b => b.kind === 'table')?.rows.length, 80);
        assert.doesNotMatch(JSON.stringify(result), /hidden|email|private|excluded-month/);
        assert.match(renderReportSnapshot(result), /<svg/);
        for (const id of ['v_0_hidden', 'v_0_cost', 'missing']) {
            assert.throws(() => buildReportSnapshot(content, { ...options, layout, selection: { itemIds: [id] } }), { code: 422 });
        }
    }
    content.layouts.unified = true;
    const blocked = { ...selection, filters: [{ column: 'missing', values: ['May'] }] };
    assert.throws(() => buildReportSnapshot(content, { ...options, layout: 'dashboard', selection: blocked }), { code: 422 });
    const narrower = buildReportSnapshot(content, { ...options, layout: 'dashboard', selection: { filters: [], tables: [view], itemIds: ['v_0_records'] } });
    assert.equal(narrower.blocks.length, 1);
    assert.equal(narrower.blocks[0].kind === 'table' && narrower.blocks[0].rows.length, 80);
    content.evidence[0].rows[0].month = ' May';
    const exact = buildReportSnapshot(content, { ...options, layout: 'dashboard', selection: { filters: [{ column: 'period', values: [' May'] }], itemIds: ['v_0_records'] } });
    assert.equal(exact.blocks[0].kind === 'table' && exact.blocks[0].rows.length, 1);
    content.layouts.dashboardPages?.push({ id: 'another', label: 'Another tab' });
    content.layouts.dashboard?.push({ id: 'v_0_cost', pageId: 'another' });
    content.layouts.dashboard = content.layouts.dashboard?.filter(item => item.pageId !== 'restricted');
    const presenting = { filters: [], presentationPageId: 'another' };
    const slide = buildReportSnapshot(content, { ...options, layout: 'slides', selection: presenting });
    assert.deepEqual(
        slide.blocks.map(item => item.kind),
        ['metric'],
    );
    assert.throws(() => buildReportSnapshot(content, { ...options, layout: 'slides', selection: { ...presenting, itemIds: ['v_0_records'] } }), { code: 422 });
});

test('only scalar display values, no raw objects, partial evidence, or temporary reader results', () => {
    const content = orders();
    const selection = { tables: [view] };
    content.evidence[0].rows[0].order = { secret: 'nested' };
    assert.equal(snapshotItems(content, 'document', selection).find(item => item.kind === 'table')?.blocked, true);
    assert.throws(() => buildReportSnapshot(content, { ...options, selection }), { code: 422 });
    content.evidence[0].rows[0].order = 1;
    content.evidence[0].truncated = true;
    assert.throws(() => buildReportSnapshot(content, { ...options, selection }), { code: 422 });
    content.evidence[0].truncated = false;
    for (const attempted of [
        { tables: [{ ...view, hidden: ['not_a_column'] }] },
        { tables: [{ ...view, hidden: content.evidence[0].columns }] },
        { unavailableIds: ['v_0_records'] },
        { itemIds: [] },
    ]) {
        assert.throws(() => buildReportSnapshot(content, { ...options, selection: attempted }), { code: 422 });
    }
    const empty = buildReportSnapshot(content, { ...options, selection: { tables: [{ ...view, search: 'nothing matches' }] } });
    assert.deepEqual(empty.blocks.find(b => b.kind === 'table')?.rows, []);
    assert.doesNotMatch(renderReportSnapshot(empty), /May|excluded-month/);
});

test('an oversized table is identified before upload and can be excluded without dropping prose', () => {
    const content = orders();
    for (const row of content.evidence[0].rows) row.email = '<'.repeat(1_100);
    const items = snapshotItems(content, 'document', {});
    assert.deepEqual(
        items.filter(item => item.tooLarge && item.blocked).map(item => item.id),
        ['v_0_records'],
    );
    const selection = { itemIds: items.filter(item => !item.blocked).map(item => item.id) };
    assert.equal(buildReportSnapshot(content, { ...options, selection }).blocks.length, 3);
    assert.ok(snapshotItems(content, 'document', { tables: [view] }).every(item => !item.blocked));
});

test('pure text, Markdown tables, duplicate placements, metrics and hostile labels remain inert', () => {
    const content = orders();
    content.markdown = 'Read [example](https://example.test/secret).\n\n- A\n- B\n\n| M | N |\n|---|---|\n| 1 | 2 |';
    const prose = buildReportSnapshot(content, { ...options, selection: {} });
    assert.doesNotMatch(JSON.stringify(prose), /https|secret/);
    assert.match(renderReportSnapshot(prose), /• A\n• B/);
    assert.equal(prose.blocks.at(-1)?.kind, 'table');
    const hostile = '</style><script>alert(1)</script><img src=x>';
    content.markdown = '![Sales](dory://visual/m)\n\n![Table](dory://visual/records)\n\n![Table](dory://visual/records)';
    content.visuals.push({ id: 'm', type: 'metric', title: hostile, evidenceId: 'private-source', metric: { column: 'sales', rowIndex: 0 } });
    content.evidence[0].rows[0].month = hostile;
    const snapshot = buildReportSnapshot(editableReport(content), {
        ...options,
        title: hostile,
        selection: { itemIds: ['v_0_m', 'v_1_records'], tables: [{ ...view, id: 'v_1_records', search: 'alert' }] },
    });
    assert.equal(snapshot.blocks[0].kind === 'metric' && snapshot.blocks[0].items[0].value, '500');
    const html = renderReportSnapshot(snapshot);
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /<script|<img|private|email|dory:|excluded-month/);
    assert.throws(
        () =>
            renderReportSnapshot({
                ...snapshot,
                blocks: [
                    { kind: 'text', style: 'paragraph', text: '<'.repeat(180000), page: 1, width: 12 },
                    ...Array(3).fill({ kind: 'text', style: 'paragraph', text: '<'.repeat(180000), page: 1, width: 12 }),
                ],
            }),
        { code: 413 },
    );
});

test('hiding a legend series excludes its label and every value from the snapshot, SVG and model context', () => {
    const content = orders();
    content.markdown = '![Sales](dory://visual/trend)';
    content.visuals = [
        {
            id: 'trend',
            type: 'chart',
            evidenceId: 'private-source',
            title: 'Trend',
            chart: {
                type: 'bar',
                xKey: 'month',
                yKeys: [
                    { key: 'sales', label: 'Revenue' },
                    { key: 'secret', label: 'Restricted margin' },
                ],
                seriesLayout: 'combined',
            },
        },
    ];
    content.evidence[0].columns.push('secret');
    content.evidence[0].rows = [{ month: 'May', sales: 42, secret: 987654 }];
    content.evidence[0].rowCount = 1;
    const selection = { charts: [{ id: 'v_0_trend', hidden: ['secret'] }] };
    const snapshot = buildReportSnapshot(content, { ...options, selection });
    for (const text of [JSON.stringify(snapshot), renderReportSnapshot(snapshot), reportSnapshotText(snapshot)]) {
        assert.doesNotMatch(text, /secret|Restricted|987654/);
        assert.match(text, /42/);
    }
    selection.charts[0].hidden.push('sales');
    assert.equal(snapshotItems(content, 'document', selection)[0].blocked, true);
    assert.throws(() => buildReportSnapshot(content, { ...options, selection }), { code: 422 });
});

test('a stored workspace chart is projected by its visible series and excludes query spec, search and auxiliary values', () => {
    const content = editableReport(orders());
    content.visuals = [
        {
            id: 'workspace',
            type: 'chart',
            title: 'Revenue',
            evidenceId: 'private-source',
            chartSpec: { version: 1, chartType: 'line', xKey: 'internal-x', yKey: 'internal-y', groupKey: '__none__', search: { text: 'hidden filter' } },
            chartData: { data: [{ xLabel: 'May', 'private-key': 41, extra: 'hidden-field' }], series: [{ label: 'Sales', key: 'private-key' }] },
        },
    ];
    content.body = '<Chart source="workspace" />';
    content.embeds = reportEmbeds(content.visuals, content.evidence);
    const snapshot = buildReportSnapshot(content, { ...options, selection: {} });
    assert.match(reportSnapshotText(snapshot), /41/);
    assert.match(renderReportSnapshot(snapshot), /<svg/);
    assert.doesNotMatch(JSON.stringify(snapshot), /private|internal|hidden|extra/);
});

test('script-free reader paginates 25+25+25+5 rows and prints all of them', { skip: process.env.DORY_PUBLICATION_BROWSER_TEST !== '1' }, async t => {
    const { chromium } = await import('playwright-core');
    const browser = await chromium.launch({ headless: true, executablePath: process.env.DORY_REPORT_CHROMIUM_PATH || undefined });
    t.after(async () => browser.close());
    const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 360, height: 740 } });
    await page.setContent(renderReportSnapshot(selectedOrders()));
    for (const [index, count] of [25, 25, 25, 5].entries()) {
        await page.locator('input[type=radio]').nth(index).check();
        assert.equal(await page.locator('tbody:visible tr').count(), count);
    }
    assert.equal(await page.locator('tbody:visible tr:last-child td:first-child').textContent(), '1');
    await page.emulateMedia({ media: 'print' });
    assert.equal(await page.locator('tbody:visible tr').count(), 80);
    assert.equal(await page.locator('nav:visible').count(), 0);
    const pdf = await page.pdf({ format: 'A4' });
    assert.match(pdf.toString('ascii', 0, 5), /^%PDF-/);
});

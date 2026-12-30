import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import { strFromU8, unzipSync } from 'fflate';

import { exportDoryMdxZip } from '@/lib/work-documents/export';
import { renderWorkHtml } from '@/lib/work-documents/render';
import { referencedEvidence } from '@/lib/work-documents/markdown';
import { editableReport } from '@/lib/work-documents/report-core';
import {
    joinReportRow,
    layoutExport,
    reconcileLayouts,
    reportColumns,
    reportLayoutItems,
    reportRows,
    reportPairRatio,
    slideTableEvidence,
    reportSlides,
    reportWidth,
    toUnifiedReport,
    unifiedSlides,
} from '@/lib/work-documents/report-layout';
import { reportLayoutsSchema, workAgentDraftSchema } from '@/lib/work-documents/schema';

function coffee(): WorkDocumentView {
    const capturedAt = '2026-12-25T00:00:00Z';
    return {
        id: 'coffee',
        chatId: 'coffee-chat',
        status: 'ready',
        archivedAt: null,
        revision: 3,
        createdAt: capturedAt,
        updatedAt: capturedAt,
        title: 'Orbit',
        scope: { connectionIds: ['sales'] },
        content: editableReport({
            markdown: '## Overview\n\nCoffee revenue\n\n![Revenue](dory://visual/revenue)\n\n![Profit](dory://visual/profit)',
            visuals: ['revenue', 'profit'].map(id => ({ id, evidenceId: id, title: id, type: 'metric', metric: { rowIndex: 0, column: 'amount' } })),
            evidence: ['revenue', 'profit'].map((id, i) => ({
                artifactId: id,
                snapshotId: 'snapshot_' + id,
                columns: ['amount'],
                rows: [{ amount: i ? 461860.4 : 704075.4 }],
                rowCount: 1,
                connectionId: 'sales',
                connectionName: 'Cafe',
                title: id + ' snapshot',
                capturedAt,
                runId: null,
                truncated: false,
                sql: 'select ' + id,
            })),
            knowledge: [],
        }),
    };
}

test('automatically arranges validated blocks without mutating the original snapshot or querying', () => {
    const { content } = coffee();
    const before = structuredClone(content);
    const { items } = reportLayoutItems(content, 'dashboard');
    assert.deepEqual(
        items.map(i => i.placement.span),
        [4, 4, 1, 1],
    );
    assert.deepEqual(content, before);
    assert.deepEqual(
        reportLayoutItems(content, 'document').items.map(i => i.placement.span),
        [4, 4, 4, 4],
    );
    assert.equal(reportSlides(items).length, 1);
    assert.equal(reportSlides(items.map((item, i) => (i === 3 ? { ...item, placement: { ...item.placement, breakBefore: true } } : item))).length, 2);
});

test('automatic dashboards keep a single copy of matching captions and chat chart aliases', () => {
    const { content } = coffee();
    const chart = { id: 'chat-chart-42', evidenceId: 'revenue', type: 'chart' as const, title: '城市收入（元）', chart: { type: 'bar' as const, xKey: 'city', yKey: 'amount' } };
    const input = editableReport({
        ...content,
        format: undefined,
        body: undefined,
        markdown:
            '## revenue\n\n![KPI](dory://visual/revenue)\n\n## 城市收入\n\n![Chart](dory://visual/chat-chart-42)\n\n![Details](dory://visual/table)\n\n![Chart](dory://visual/other)',
        visuals: [content.visuals[0], chart, { ...chart, id: 'other' }, { id: 'table', type: 'table', title: 'Rows', evidenceId: 'revenue' }],
    });
    const visible = reportLayoutItems(input, 'dashboard').items.filter(i => !i.placement.hidden);
    assert.deepEqual(
        visible.map(i => [i.block.visualId, i.placement.span]),
        [
            ['revenue', 4],
            ['chat-chart-42', 2],
            ['table', 2],
        ],
    );
    assert.equal(reportLayoutItems(input, 'document').items.filter(i => !i.placement.hidden).length, 6);
});

test('hidden charts stay in the source, but their evidence never goes into the selected layout export', () => {
    const doc = coffee();
    const items = reportLayoutItems(doc.content, 'dashboard').items;
    doc.content.layouts = { version: 1, defaultLayout: 'dashboard', dashboard: items.map(i => ({ ...i.placement, hidden: i.block.visualId === 'profit' })) };
    const visible = layoutExport(doc, 'dashboard');
    assert.deepEqual(
        visible.content.visuals.map(v => v.id),
        ['revenue'],
    );
    assert.equal(layoutExport(doc, 'document').content.visuals.length, 2);
    assert.equal(doc.content.evidence.length, 2);
    const files = unzipSync(exportDoryMdxZip(visible));
    assert.doesNotMatch(strFromU8(files['manifest.json']), /profit|461860/);
    assert.doesNotMatch(renderWorkHtml(doc, 'en', 'dashboard'), /profit|461860/);
    assert.match(renderWorkHtml(doc, 'en', 'slides'), /profit snapshot/);
});

test('hidden paragraphs do not export unused Markdown link targets', () => {
    const doc = coffee();
    doc.content = editableReport({
        ...doc.content,
        format: undefined,
        body: undefined,
        visuals: [],
        evidence: [],
        markdown: '[Summary][public]\n\n[Internal memo][private]\n\n[public]: https://example.org/summary\n\n[private]: https://example.org/internal',
    });
    const { items } = reportLayoutItems(doc.content, 'dashboard');
    doc.content.layouts = { version: 1, defaultLayout: 'dashboard', dashboard: items.map((item, i) => ({ ...item.placement, hidden: i === 1 })) };
    const body = layoutExport(doc, 'dashboard').content.body!;
    assert.match(body, /example.org\/summary/);
    assert.doesNotMatch(body, /private|internal/i);
    assert.match(layoutExport(doc, 'document').content.body!, /example.org\/internal/);
});

test('manual arrangements survive a prose edit and do not accept duplicates or injected layout data from models', () => {
    const { content } = coffee();
    const old = reportLayoutItems(content, 'dashboard')
        .items.map(item => item.placement)
        .reverse();
    const config = reportLayoutsSchema.parse({ version: 1, defaultLayout: 'dashboard', dashboard: old });
    const edited = { ...content, body: content.body!.replace('Coffee revenue', 'New note') };
    const layouts = reconcileLayouts(content, edited, config);
    assert.deepEqual(
        reportLayoutItems({ ...edited, layouts }, 'dashboard').items.map(i => i.block.title),
        ['profit', 'revenue', 'New note', 'Overview'],
    );
    assert.equal(reportLayoutsSchema.safeParse({ ...config, dashboard: [old[0], old[0]] }).success, false);
    assert.equal(workAgentDraftSchema.safeParse({ title: 'Report', status: 'ready', markdown: 'Test', visuals: [], layouts }).success, false);
});

import { dimensions, filterSnapshot, simulateMargin } from '@/lib/work-documents/report-explore';

test('reader filters apply to complete snapshots only, leaving the original and fixed metrics unchanged', () => {
    const { content } = coffee();
    const data = {
        ...content.evidence[0],
        columns: ['city', 'revenue', 'cost', 'date'],
        rows: [
            { city: '杭州', revenue: '704075.40', cost: 242215, date: '2026-12-10' },
            { city: '深圳', revenue: 50, cost: 20, date: '2026-11-10' },
        ],
        rowCount: 2,
    };
    const table = { ...content.visuals[0], type: 'table' as const, metric: undefined };
    const filters = [
        { column: 'city', values: ['杭州'] },
        { column: 'date', values: [], from: '2026-12-01' },
    ];
    assert.deepEqual(
        dimensions([data]).map(d => d.column),
        ['city', 'date'],
    );
    const result = filterSnapshot(data, table, filters);
    assert.equal(result.status, 'filtered');
    assert.equal(result.source.rows.length, 1);
    assert.equal(data.rows.length, 2);
    assert.equal(filterSnapshot(data, table, []).source, data);
    assert.equal(filterSnapshot(data, content.visuals[0], filters).status, 'unbound');
    assert.equal(filterSnapshot({ ...data, truncated: true }, table, filters).status, 'partial');
    assert.equal(filterSnapshot(data, table, [{ column: 'not-in-result', values: ['杭州'] }]).status, 'unbound');
    const config = { revenue: 'revenue', cost: 'cost', costType: 'cost' as const };
    const simulation = simulateMargin(result.source, config, 5, 0)!;
    assert.equal(simulation.simulatedRevenue.toFixed(2), '739279.17');
    assert.equal(simulation.profit.toFixed(2), '497064.17');
    assert.equal((simulation.actual * 100).toFixed(2), '65.60');
    assert.equal((simulation.margin * 100).toFixed(2), '67.24');
    assert.equal(simulateMargin({ ...data, truncated: true }, config, 5, 0), null);
    assert.equal(simulateMargin(data, { ...config, cost: 'denied' }, 5, 0), null);
    assert.equal(simulateMargin(data, config, -100, 0), null);
});

test('explicitly arranged components survive MDX removal without leaking into a document-only export', () => {
    const doc = coffee();
    const initial = doc.content;
    const next = { ...initial, body: '## Overview\n\n<Metric source="revenue" />', markdown: '## Overview\n\n![Revenue](dory://visual/revenue)' };
    const layouts = reconcileLayouts(initial, next, {
        version: 1,
        defaultLayout: 'dashboard',
        dashboard: [
            { id: 'v_0_profit', span: 2 },
            { id: 'v_0_revenue', span: 2 },
        ],
        slides: [{ id: 'v_0_profit', hidden: true }],
        document: [{ id: 'v_0_profit' }, { id: 'v_0_revenue' }],
    });
    doc.content = { ...next, layouts };
    assert.deepEqual(referencedEvidence(next.markdown, next.visuals, [], layouts).ids, ['revenue', 'profit']);
    assert.deepEqual(referencedEvidence(next.markdown, next.visuals).ids, ['revenue']);
    const visualIds = (layout: 'dashboard' | 'document' | 'slides') => reportLayoutItems(doc.content, layout).items.flatMap(item => item.block.visualId ?? []);
    assert.deepEqual(visualIds('document'), ['revenue']);
    assert.deepEqual(visualIds('dashboard'), ['profit', 'revenue']);
    assert.deepEqual(visualIds('slides'), ['profit', 'revenue']);
    for (const layout of ['document', 'slides', 'dashboard'] as const) {
        const bundle = unzipSync(exportDoryMdxZip(layoutExport(doc, layout)));
        const contents = Object.values(bundle)
            .map(data => strFromU8(data))
            .join('\n');
        assert.equal(contents.includes('461860.4'), layout === 'dashboard');
        assert.equal(contents.includes('profit'), layout === 'dashboard');
    }
});

test('unified report has one layout, forced full-width prose and deterministic placement anchors', () => {
    const doc = coffee();
    const before = structuredClone(doc);
    const items = reportLayoutItems(doc.content, 'dashboard').items;
    const old = {
        ...doc.content,
        layouts: {
            version: 1 as const,
            defaultLayout: 'document' as const,
            document: items.map(item => item.placement),
            dashboard: items.map(item => ({ ...item.placement, ...reportWidth(4) })),
            slides: [{ id: 'v_0_profit', breakBefore: true }],
        },
    };
    const content = toUnifiedReport(old);
    assert.equal(toUnifiedReport(content), content);
    assert.equal(content.layouts?.defaultLayout, 'dashboard');
    assert.equal(content.layouts?.slides, undefined);
    assert.equal(content.layouts?.document, undefined);
    assert.equal(content.layouts?.dashboard?.at(-1)?.breakBefore, true);
    const visible = reportLayoutItems(content, 'dashboard').items;
    assert.deepEqual(visible.map(reportColumns), [12, 12, 4, 4]);
    assert.deepEqual(reportLayoutItems(content, 'slides').items, visible);
    assert.deepEqual(reportLayoutItems(content, 'document').items, visible);
    const edited = { ...content, body: content.body!.replace('Coffee revenue', 'Coffee revenue\n\nNew paragraph') };
    edited.layouts = reconcileLayouts(content, edited, content.layouts);
    assert.deepEqual(
        reportLayoutItems(edited, 'dashboard').items.map(item => item.block.title),
        ['Overview', 'Coffee revenue', 'New paragraph', 'revenue', 'profit'],
    );
    assert.equal(reportLayoutsSchema.safeParse(content.layouts).success, true);
    assert.equal(reportLayoutsSchema.safeParse({ ...content.layouts, slides: [] }).success, false);
    for (const columns of [2, 13, 4.25, '4']) {
        assert.equal(reportLayoutsSchema.safeParse({ ...content.layouts, dashboard: [{ id: 'v_0_profit', columns }] }).success, false);
    }
    assert.deepEqual(doc, before);
});

test('presentations paginate by row, respect manual breaks, and preserve the authored order', () => {
    const { content } = coffee();
    const items = reportLayoutItems(toUnifiedReport(content), 'dashboard').items;
    const heading = items[0];
    const long = { ...items[1], block: { ...items[1].block, source: 'text'.repeat(190) } };
    const metrics = ['first', 'second', 'third'].map(id => ({ ...items[2], placement: { id, ...reportWidth(4) } }));
    const short = [heading, ...metrics];
    assert.deepEqual(
        reportRows(short).map(row => row.length),
        [1, 3],
    );
    assert.deepEqual(
        unifiedSlides([long, ...short]).map(page => page.length),
        [1, 4],
    );
    assert.deepEqual(
        unifiedSlides(short).map(page => page.length),
        [4],
    );
    const broken = short.map((item, i) => (i === 2 ? { ...item, placement: { ...item.placement, breakBefore: true } } : item));
    assert.deepEqual(
        unifiedSlides(broken).map(page => page.map(item => item.placement.id)),
        [[heading.placement.id], ['first', 'second', 'third']],
    );
    assert.equal(unifiedSlides([{ ...metrics[0], placement: { id: 'first', hidden: true, breakBefore: true } }, ...metrics.slice(1)]).length, 1);
    assert.deepEqual(
        reportRows([7, 5, 8, 4].map((n, i) => ({ ...items[2], placement: { id: String(i), ...reportWidth(n) } }))).map(row => row.map(reportColumns)),
        [
            [7, 5],
            [8, 4],
        ],
    );
});

test('side drops join a row without splitting the pair, losing bindings, or moving across pages', () => {
    const { content } = coffee();
    const card = reportLayoutItems(content, 'dashboard').items.at(-1)!;
    const cards = ['before', 'chart', 'table', 'other'].map((id, index) => ({
        ...card,
        placement: { id, binding: { grain: id }, ...reportWidth(index ? 12 : 6), pageId: index === 3 ? 'other' : 'main' },
    }));
    const joined = joinReportRow(cards, 'table', 'chart', 'left')!;
    assert.deepEqual(
        joined.map(placement => placement.binding?.grain),
        ['before', 'table', 'chart', 'other'],
    );
    assert.deepEqual(
        reportRows(joined.map(placement => ({ ...card, placement }))).map(row => row.map(reportColumns)),
        [[6], [6, 6], [12]],
    );
    assert.equal(joinReportRow(cards, 'other', 'table', 'left'), undefined);
    const three = joinReportRow(
        joined.map(placement => ({ ...card, placement })),
        'before',
        'chart',
        'right',
    )!;
    assert.deepEqual(
        three.map(placement => placement.columns),
        [4, 4, 4, 12],
    );
});

test('a new paragraph stays on the page being edited without moving existing blocks', () => {
    const content = toUnifiedReport(coffee().content);
    const layouts = content.layouts!;
    layouts.dashboardPages = [
        { id: 'overview', label: 'Overview' },
        { id: 'detail', label: 'Details' },
    ];
    layouts.dashboard = reportLayoutItems(content, 'dashboard').items.map(({ placement }) => ({
        ...placement,
        pageId: placement.id === 'v_0_profit' ? 'detail' : 'overview',
    }));
    const next = { ...content, body: content.body + '\n\nDetailed analysis' };
    next.layouts = reconcileLayouts(content, next, layouts, 'detail');
    const pages = reportLayoutItems(next, 'dashboard').items.map(item => item.placement.pageId);
    assert.deepEqual(pages, ['overview', 'overview', 'overview', 'detail', 'detail']);
    assert.equal(layouts.dashboard.length, 4);
});

test('unified exports never reintroduce a hidden item, hidden page or secondary-only visual', () => {
    const doc = coffee();
    const old = {
        ...doc.content,
        body: '## Summary\n\n<Metric source="revenue" />',
        layouts: {
            version: 1 as const,
            defaultLayout: 'dashboard' as const,
            dashboardPages: [
                { id: 'main', label: 'Main' },
                { id: 'secret', label: 'Internal', hidden: true },
            ],
            dashboard: [{ id: 'v_0_revenue', pageId: 'secret' }],
            slides: [{ id: 'v_0_profit' }],
        },
    };
    doc.content = toUnifiedReport(old);
    assert.equal(reportLayoutItems(doc.content, 'dashboard').items.find(item => item.placement.id === 'v_0_profit')?.placement.hidden, true);
    for (const layout of ['dashboard', 'document', 'slides'] as const) {
        const exported = layoutExport(doc, layout);
        assert.equal(exported.content.visuals.length, 0);
        assert.equal(exported.content.evidence.length, 0);
        assert.doesNotMatch(renderWorkHtml(doc, 'en', layout), /461,?860|704,?075|Internal|profit|revenue/);
    }
    assert.doesNotMatch(renderWorkHtml(doc, 'en'), /461,?860|704,?075|profit|revenue/);
    assert.equal(old.layouts.slides.length, 1);
});

test('only full 7/5 pairs snap to exact 3:2, including the mirrored order', () => {
    const doc = coffee();
    doc.content = toUnifiedReport(doc.content);
    const items = reportLayoutItems(doc.content, 'dashboard').items.slice(-2);
    const pair = items.map((item, i) => ({ ...item, placement: { ...item.placement, ...reportWidth(i ? 5 : 7) } }));
    assert.equal(reportPairRatio(pair), '3-2');
    assert.equal(reportPairRatio([...pair].reverse()), '2-3');
    assert.equal(reportPairRatio(pair.slice(0, 1)), undefined);
    assert.equal(reportPairRatio([pair[1], pair[1]]), undefined);
    doc.content.layouts!.dashboard = pair.map(item => item.placement);
    const html = renderWorkHtml(doc, 'en', 'slides');
    assert.match(html, /class="ratio-3-2"/);
    assert.match(html, /grid-template-columns:minmax\(0,3fr\) minmax\(0,2fr\)/);
});

test('standalone tables continue with repeated headers using only the projected rows', () => {
    const doc = coffee();
    const rows = Array.from({ length: 12 }, (_, i) => ({ city: 'City-' + i + '!' }));
    const evidence = { ...doc.content.evidence[0], columns: ['city'], rows, rowCount: rows.length };
    doc.content = toUnifiedReport(
        editableReport({
            markdown: '## Revenue\n\n![Cities](dory://visual/cities)',
            visuals: [{ id: 'cities', evidenceId: evidence.artifactId, title: 'Cities', type: 'table' }],
            evidence: [evidence],
            knowledge: [],
        }),
    );
    const items = reportLayoutItems(doc.content, 'dashboard').items;
    const filtered = { ...evidence, rows: rows.slice(0, 7), rowCount: 7 };
    const pages = unifiedSlides(items, () => filtered.rows.length);
    assert.deepEqual(
        pages.map(page => page.at(-1)?.tableOffset),
        [0, 5],
    );
    assert.deepEqual(
        pages.flatMap(page => slideTableEvidence(filtered, page.at(-1)?.tableOffset).rows),
        filtered.rows,
    );
    const html = renderWorkHtml(doc, 'en', 'slides');
    assert.equal(html.match(/<thead>/g)?.length, 3);
    assert.equal(html.match(/<section class="layout slides unified">/g)?.length, 3);
    assert.equal(renderWorkHtml(doc, 'en', 'dashboard').match(/<thead>/g)?.length, 1);
    for (const row of rows) assert.equal(html.split(row.city).length, 2);
    assert.equal(doc.content.evidence[0].rows.length, 12);
});

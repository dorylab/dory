import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import { strFromU8, unzipSync } from 'fflate';

import { exportDoryMdxZip } from '@/lib/work-documents/export';
import { renderWorkHtml } from '@/lib/work-documents/render';
import { referencedEvidence } from '@/lib/work-documents/markdown';
import { editableReport } from '@/lib/work-documents/report-core';
import { layoutExport, reconcileLayouts, reportLayoutItems, reportSlides } from '@/lib/work-documents/report-layout';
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

test('a new paragraph stays on the page being edited without moving existing blocks', () => {
    const { content } = coffee();
    content.layouts = { version: 1, defaultLayout: 'dashboard', unified: true };
    const layouts = content.layouts;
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

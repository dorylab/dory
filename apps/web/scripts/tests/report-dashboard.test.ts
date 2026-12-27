import assert from 'node:assert/strict';
import test from 'node:test';
import type { DashboardFilter, DashboardMetric, WorkDocumentView, WorkEvidence, WorkVisual } from '@dory/shared/types/work-document';

import {
    aggregateDashboardMetric,
    dashboardFiltersSchema,
    matchesDrillDimension,
    dashboardDateRange,
    dashboardOptions,
    defaultFilters,
    matchingRows,
    projectDashboardVisual,
    visiblePage,
} from '@/lib/work-documents/report-dashboard';
import { reportLayoutItems, layoutExport, reconcileLayouts } from '@/lib/work-documents/report-layout';
import { marginPreset, reportSimulationSchema, runSimulation, validateSimulationColumns } from '@/lib/work-documents/report-simulation';
import { editableReport } from '@/lib/work-documents/report-core';
import { reportLayoutsSchema, workAgentDraftSchema } from '@/lib/work-documents/schema';
import { renderWorkHtml } from '@/lib/work-documents/render';

const rows = [
    { location: '杭州', channel: 'Stores', date: '2026-07-01', sales: 380000, orders: 10123, cost: 137000 },
    { location: '杭州', channel: 'Online', date: '2026-07-02', sales: 324075.4, orders: 8523, cost: 105215 },
    { location: '深圳', channel: 'Partners', date: '2026-08-10', sales: 20000, orders: 179, cost: 9000 },
];
const source: WorkEvidence = {
    artifactId: 'sales',
    snapshotId: 'snap',
    title: 'Sales detail',
    connectionId: 'city',
    connectionName: 'city',
    sql: 'SELECT * FROM sales',
    columns: Object.keys(rows[0]),
    rows,
    rowCount: rows.length,
    truncated: false,
    capturedAt: '2026-09-01',
    runId: null,
};
const metrics: DashboardMetric[] = [
    { mode: 'sum', numerator: 'sales' },
    { mode: 'sum', numerator: 'orders' },
    { mode: 'margin', numerator: 'sales', denominator: 'cost' },
    { mode: 'ratio', numerator: 'sales', denominator: 'orders' },
];
const selection = [{ column: 'city', values: ['杭州'] }];
const fields: DashboardFilter[] = [
    { id: 'city', column: 'city', label: 'City', kind: 'category', defaults: ['杭州'] },
    { id: 'channel', column: 'channel', label: 'Channel', kind: 'category', pageId: 'details', parentId: 'city' },
];
const binding = {
    filters: [
        { filterId: 'city', column: 'location' },
        { filterId: 'channel', column: 'channel' },
    ],
};
const metricVisual: WorkVisual = { id: 'revenue', title: 'Revenue', type: 'metric', metric: { column: 'kpi', rowIndex: 0 }, evidenceId: source.artifactId };

test('dashboard filters map columns, cascade to page dimensions and recalculate ratios from totals', () => {
    assert.deepEqual(defaultFilters(fields)[0].values, ['杭州']);
    assert.deepEqual(dashboardOptions(fields[1], fields, selection, [{ source, binding }]), ['Online', 'Stores']);
    assert.ok(dashboardFiltersSchema.safeParse(fields).success);
    assert.equal(dashboardFiltersSchema.safeParse([...fields].reverse()).success, false);
    const results = metrics.map(metric => projectDashboardVisual(metricVisual, source, { ...binding, metric }, fields, selection));
    assert.deepEqual(
        results.map(item => item.status),
        ['filtered', 'filtered', 'filtered', 'filtered'],
    );
    assert.deepEqual(
        results.map((item, i) => (Number(item.source.rows[0].kpi) * (i === 2 ? 100 : 1)).toFixed(2)),
        ['704075.40', '18646.00', '65.60', '37.76'],
    );
    assert.equal(aggregateDashboardMetric(source, metrics[0]), 724075.4);
    assert.equal(matchingRows(source, [{ column: 'date', values: [], from: '2026-07-01', through: '2026-07-31' }])?.length, 2);
    assert.equal(matchingRows(source, [{ column: 'location', values: ['杭州', '深圳'] }])?.length, 3);
    assert.equal(
        matchingRows(source, [
            { column: 'location', values: ['杭州'] },
            { column: 'channel', values: ['Online'] },
        ])?.length,
        1,
    );
    assert.equal(matchingRows(source, [{ column: 'wrong', values: ['杭州'] }]), null);
    const compare = (data: WorkEvidence) => projectDashboardVisual(metricVisual, data, { ...binding, metric: metrics[0] }, fields, selection).status;
    assert.equal(compare({ ...source, truncated: true }), 'partial');
    assert.equal(compare({ ...source, rowCount: 200 }), 'partial');
    assert.equal(compare({ ...source, rowCount: 1, rows: rows.slice(0, 1) }), 'missing');
    assert.equal(compare({ ...source, columns: ['sales'] }), 'missing');
    assert.equal(projectDashboardVisual(metricVisual, source, undefined, fields, selection).status, 'unbound');
});

test('a formula runs locally on an immutable filtered result, without rounding intermediate values', () => {
    const subset = { ...source, rows: rows.slice(0, 2), rowCount: 2 };
    const config = marginPreset('sales', 'cost');
    const scenario = runSimulation(config, subset, new Map([['change', 5]]));
    assert.ok(scenario.outputs);
    const [revenue, profit, margin] = scenario.outputs;
    assert.equal(revenue.simulated.toFixed(2), '739279.17');
    assert.equal(profit.simulated.toFixed(2), '497064.17');
    assert.equal((margin.simulated * 100).toFixed(2), '67.24');
    assert.equal((margin.actual * 100).toFixed(2), '65.60');
    assert.equal(runSimulation(config, subset, new Map()).outputs?.[0].simulated, 704075.4);
    assert.equal(runSimulation(config, subset, new Map([['change', 51]])).issue, 'invalidInput');
    assert.equal(runSimulation(config, { ...subset, rows: [{ sales: null, cost: 45 }], rowCount: 1 }, new Map()).issue, 'missingColumn');
    assert.equal(runSimulation(config, { ...subset, truncated: true }, new Map()).issue, 'incomplete');
    const formula = (text: string) => ({ ...config, outputs: [{ ...config.outputs[0], formula: text }] });
    assert.equal(runSimulation(formula('1 / 0'), subset, new Map()).issue, 'divideByZero');
    assert.throws(() => validateSimulationColumns(formula('sum([unknown])'), source.columns));
    for (const expression of ['revenue', 'fetch("https://example.test")', 'sum([sales]);alert(1)', 'a.b', '1+'.repeat(90) + '1', '('.repeat(20) + '1' + ')'.repeat(20)])
        assert.equal(reportSimulationSchema.safeParse(formula(expression)).success, false);
    assert.ok(workAgentDraftSchema.safeParse({ title: 'Test', status: 'ready', markdown: 'Trial', visuals: [{ ...metricVisual, simulation: config }] }).success);
});

test('hidden pages are not exported; stable text IDs survive simultaneous edits and insertions', () => {
    const visual = { id: 'sensitive', type: 'table' as const, title: 'Internal detail', evidenceId: source.artifactId };
    const content = editableReport({ markdown: '## Overview\n\nOriginal note\n\n![Internal](dory://visual/sensitive)', visuals: [visual], evidence: [source], knowledge: [] });
    const placements = reportLayoutItems(content, 'dashboard').items.map(({ placement, block }) => ({ ...placement, pageId: block.visualId ? 'private' : 'public' }));
    const layouts = reportLayoutsSchema.parse({
        version: 1,
        defaultLayout: 'dashboard',
        dashboard: placements,
        dashboardPages: [
            { id: 'public', label: 'Public' },
            { id: 'private', label: 'Private', hidden: true },
        ],
    });
    const doc: WorkDocumentView = {
        id: 'id',
        chatId: null,
        title: 'Sales',
        status: 'ready',
        revision: 3,
        scope: { connectionIds: [] },
        createdAt: 'now',
        updatedAt: 'now',
        archivedAt: null,
        content: { ...content, layouts },
    };
    assert.equal(visiblePage(doc.content, placements[2]), false);
    assert.equal(layoutExport(doc, 'dashboard').content.evidence.length, 0);
    assert.doesNotMatch(renderWorkHtml(doc, 'en', 'dashboard'), /Internal detail|324075/);
    assert.equal(layoutExport(doc, 'slides').content.evidence.length, 1);
    const edited = { ...content, body: 'Introductory note\n\n' + content.body!.replace('Original note', 'Changed') };
    const a = reconcileLayouts(doc.content, edited, layouts);
    const second = { ...edited, body: edited.body.replace('Changed', 'Changed again') };
    const b = reconcileLayouts({ ...edited, layouts: a }, second, a);
    assert.equal(reportLayoutItems({ ...second, layouts: b }, 'dashboard').items.find(item => item.block.title === 'Changed again')?.placement.id, placements[1].id);
});

test('dashboard separates authored enums from incomplete previews and maps drill dimensions across result aliases', () => {
    const partial = { ...source, truncated: true };
    const city = { ...fields[0], allowed: ['杭州', '深圳'] };
    assert.deepEqual(dashboardOptions(city, [city], [], [{ source: partial, binding }]), ['杭州', '深圳']);
    assert.deepEqual(dashboardOptions({ ...fields[1], allowed: ['Stores'] }, fields, selection, [{ source: partial, binding }]), []);
    const chart = { source: { ...source, columns: ['city'] }, column: 'city' };
    const detail = { source, column: 'location', binding };
    assert.ok(matchesDrillDimension(fields, chart, detail));
    assert.equal(matchesDrillDimension(fields, chart, { ...detail, binding: undefined }), false);
    assert.deepEqual(dashboardDateRange({ ...source, rows: [rows[0]], rowCount: 1 }, true), ['2026-07-01']);
    assert.deepEqual(
        dashboardDateRange(
            {
                ...source,
                columns: ['first_day', 'last_day', 'day_count'],
                rows: [{ first_day: '2024-12-26', last_day: '2026-12-25', day_count: 730 }],
                rowCount: 1,
            },
            false,
        ),
        ['2024-12-26', '2026-12-25'],
    );
    assert.deepEqual(dashboardDateRange({ ...partial, dataRange: { from: '2023-01-01', through: '2023-01-31' } }, true), []);
});

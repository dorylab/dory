import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkDocumentContent, WorkDocumentView, WorkEvidence, WorkVisual } from '@dory/shared/types/work-document';
import { strFromU8, unzipSync } from 'fflate';

import { exportDoryMdxZip, markdownExportFiles } from '@/lib/work-documents/export';
import { formatReportMetric, reportMetrics } from '@/lib/work-documents/format';
import { renderWorkHtml, workChartSvg, workTableHtml } from '@/lib/work-documents/render';
import { editableReport, legacyToMdx, parseReport, reportEmbeds, resolvedReport } from '@/lib/work-documents/report-core';
import { selectReportEvidence } from '@/lib/work-documents/workspace-evidence';

import { reportRetentionFixture } from '../../../../packages/database/scripts/tests/report-retention-fixture';

const visual: WorkVisual = {
    id: 'total',
    type: 'metric',
    evidenceId: 'artifact',
    title: 'Revenue',
    metric: { column: 'value', rowIndex: 0, format: 'currency', currency: 'USD', precision: 2 },
};
const evidence: WorkEvidence = {
    artifactId: 'artifact',
    title: 'Revenue',
    connectionId: 'connection',
    connectionName: 'Commerce',
    sql: 'select confidential from private_table',
    capturedAt: '2026-10-28T00:00:00Z',
    rows: [{ value: 123.45, base: 0 }],
    columns: ['value', 'base'],
    columnTypes: [{ name: 'value', type: 'decimal' }],
    rowCount: 1,
    truncated: false,
    runId: null,
};
function content(body = '# Revenue\n\n<Metric source="total" />'): WorkDocumentContent {
    return {
        format: 'restricted-mdx',
        schemaVersion: 1,
        body,
        markdown: parseReport(body, [visual]).presentation,
        visuals: [visual],
        evidence: [evidence],
        embeds: reportEmbeds([visual], [evidence]),
        knowledge: [],
        diagnostics: [],
    };
}

test('MDX is parsed, never executed; rejects expressions, imports, HTML, props, unknown references and URLs', () => {
    for (const body of [
        '{globalThis.process.exit()}',
        'import X from "x"',
        'export const a = 1',
        '<script>alert(1)</script>',
        '<Metric source={"total"} />',
        '<Metric source="total" onClick="x" />',
        '<Metric {...props} />',
        '<Unknown source="total" />',
        '<Chart source="total" />',
        '<Metric source="missing" />',
        '[x](javascript:alert%281%29)',
        '[x][a]\n\n[a]: javascript:foo',
        '![remote](https://example.com/image.png)',
        'Text <Metric source="total" />',
    ]) {
        assert.ok(parseReport(body, [visual]).diagnostics.length, body);
    }
    const safe = '## Findings\n\n<Metric source="total" />\n\n```mdx\n{danger()}\n<script />\n```';
    const parsed = parseReport(safe, [visual]);
    assert.deepEqual(parsed.diagnostics, []);
    assert.equal(parsed.components.length, 1);
    assert.match(parsed.presentation, /dory:\/\/visual\/total/);
    assert.match(parsed.presentation, /\{danger\(\)\}/);
    assert.ok(parseReport('<div />', []).diagnostics[0].line);
});

test('legacy conversion preserves literal Markdown, code examples and visual references', () => {
    const source = "# Title\n\nLiteral {braces} and <script>text</script>.\n\n![Revenue](dory://visual/total)\n\n```sql\nselect '{json}';\n```";
    const body = legacyToMdx(source, [visual]);
    const parsed = parseReport(body, [visual]);
    assert.deepEqual(parsed.diagnostics, []);
    assert.equal(parsed.components[0].visualId, 'total');
    assert.match(parsed.presentation, /select '\{json\}';/);
    assert.match(body, /Metric source="total"/);
});

test('saved versions retain immutable snapshots and enforce ownership', async () => {
    const fixture = await reportRetentionFixture({ seedOwner: true });
    const repo = fixture.reports;
    const db = fixture.client;
    try {
        await fixture.seedEvidence('artifact', [{ value: 123.45, base: 0 }]);
        const owner = { organizationId: 'org', userId: 'alice' };
        const first = await repo.create({
            ...owner,
            title: 'Revenue',
            creationKey: 'new',
            content: { markdown: '', visuals: [], evidence: [], knowledge: [] },
            scope: { connectionIds: [] },
        });
        const target = { ...owner, documentId: first.id };
        const saved = await repo.update({ ...target, expectedRevision: 1, title: first.title, content: content(), scope: first.scope, status: 'ready', source: 'user' });
        assert.equal(saved.version, 1);
        assert.ok(saved.content.evidence[0].snapshotId);
        assert.equal(saved.content.embeds!.total.snapshotId, saved.content.evidence[0].snapshotId);
        assert.doesNotThrow(() => resolvedReport(saved.content));
        const next = await repo.update({
            ...target,
            expectedRevision: 2,
            title: 'New draft',
            content: { ...saved.content, body: 'Changed\n\n<Metric source="total" />' },
            scope: first.scope,
            status: 'draft',
            source: 'user',
        });
        assert.equal(next.content.evidence[0].snapshotId, saved.content.evidence[0].snapshotId, 'reuses immutable data');
        assert.equal((await repo.getVersion({ ...target, revision: saved.revision })).title, 'Revenue');
        await assert.rejects(repo.getVersion({ ...target, userId: 'bob', revision: saved.revision }), /not found/);
        assert.equal(next.version, 2);
        const restored = await repo.restore({ ...target, revision: 2, expectedRevision: 3 });
        assert.equal(restored.revision, 4);
        assert.equal((await repo.versions(target)).length, 3);
        await repo.archive({ ...target, archived: true });
        const historical = await repo.getVersion({ ...target, revision: saved.revision });
        // Historical rendering/exporting still uses the original embedded report data.
        const view: WorkDocumentView = {
            ...historical,
            createdAt: historical.createdAt.toISOString(),
            updatedAt: historical.updatedAt.toISOString(),
            archivedAt: historical.archivedAt?.toISOString() ?? null,
        };
        assert.match(renderWorkHtml(view), /123.45/);
        assert.equal((await db.query<{ count: number }>('select count(*)::int as count from report_snapshots')).rows[0].count, 1);
        assert.deepEqual(await repo.listReferencingArtifact({ ...owner, artifactId: 'artifact' }), [{ id: first.id, title: historical.title, revision: restored.revision }]);
        assert.deepEqual(await repo.listReferencingArtifact({ ...owner, userId: 'bob', artifactId: 'artifact' }), []);
        await repo.archive({ ...target, archived: false });
        await repo.update({
            ...target,
            expectedRevision: 4,
            title: 'No current evidence',
            content: { ...content(), evidence: [], visuals: [], embeds: {}, body: 'No data' },
            scope: first.scope,
            status: 'draft',
            source: 'user',
        });
        assert.equal((await repo.listReferencingArtifact({ ...owner, artifactId: 'artifact' })).length, 1, 'historical references remain discoverable once each');
        const archive = unzipSync(exportDoryMdxZip(view));
        assert.doesNotMatch(strFromU8(archive['manifest.json']), /confidential|private_table|"sql"|connectionId/);
        assert.match(strFromU8(archive['report.mdx']), /Metric/);
    } finally {
        await fixture.close();
    }
});

test('static exports preserve metric formatting and attach only the saved table range', () => {
    assert.equal(formatReportMetric(null, visual.metric!), '—');
    assert.equal(formatReportMetric(0.9543, { column: 'x', rowIndex: 0, format: 'percent', precision: 2 }), '95.43%');
    assert.equal(formatReportMetric(95.43, { column: 'x', rowIndex: 0, format: 'percent', percentScale: 'whole', precision: 2 }), '95.43%');
    assert.equal(reportMetrics({ ...visual, metric: { ...visual.metric!, comparison: { column: 'base', rowIndex: 0 } } }, evidence)[0].comparison, '—');
    const table: WorkVisual = { id: 'table', type: 'table', evidenceId: evidence.artifactId, title: 'Details' };
    const tableEvidence = { ...evidence, rows: Array.from({ length: 70 }, (_, value) => ({ value: `row-${value}` })), truncated: true };
    const doc: WorkDocumentView = {
        id: 'doc',
        title: 'Details',
        chatId: null,
        scope: { connectionIds: [] },
        revision: 1,
        status: 'ready',
        archivedAt: null,
        createdAt: evidence.capturedAt,
        updatedAt: evidence.capturedAt,
        content: { markdown: '![Details](dory://visual/table)', visuals: [table], evidence: [tableEvidence], knowledge: [] },
    };
    const files = markdownExportFiles(doc);
    assert.match(strFromU8(files['report.md']), /v1/);
    assert.doesNotMatch(strFromU8(files['report.md']), /row-69/);
    assert.match(strFromU8(files['data/table.csv']), /row-69/);
    for (const [locale, heading] of [['en', 'Sources'], ['zh', '来源'], ['ja', '出典'], ['es', 'Fuentes']] as const) {
        assert.ok(strFromU8(markdownExportFiles(doc, locale)['report.md']).includes(`## ${heading}\n`));
        assert.ok(renderWorkHtml(doc, locale).includes(`<h2>${heading}</h2>`));
    }
    const invalid = editableReport(doc.content);
    invalid.body = '{alert(1)}';
    assert.throws(() => markdownExportFiles({ ...doc, content: invalid }), /syntax/);
});

test('legacy nested and reference-style embeds remain valid when editing', () => {
    for (const source of ['- Context ![Revenue](dory://visual/total)', '> ![Revenue](dory://visual/total)', '![Revenue][data]\n\n[data]: dory://visual/total']) {
        const converted = legacyToMdx(source, [visual]);
        const parsed = parseReport(converted, [visual]);
        assert.deepEqual(parsed.diagnostics, [], converted);
        assert.equal(parsed.components.length, 1);
    }
});

test('static line and area charts retain gaps instead of joining missing values', () => {
    const source = {
        ...evidence,
        columns: ['category', 'value'],
        rows: [
            { category: 'A', value: 1 },
            { category: 'B', value: null },
            { category: 'C', value: 3 },
        ],
    };
    for (const type of ['line', 'area'] as const) {
        const svg = workChartSvg({ id: 'trend', type: 'chart', title: 'Trend', evidenceId: 'artifact', chart: { type, xKey: 'category', yKey: 'value' } }, source);
        assert.equal((svg.match(type === 'line' ? /<polyline /g : /<polygon /g) ?? []).length, 2);
        assert.ok(!svg.includes('NaN'));
    }
});

test('report exports respect the saved chart series layout and keep older charts separate', () => {
    const source = { ...evidence, snapshotId: 'snapshot', columns: ['year', 'value', 'base'], rows: [{ year: '2025', value: 125, base: 25 }] };
    const chart: WorkVisual = {
        id: 'trend',
        type: 'chart',
        title: 'Finance',
        evidenceId: source.artifactId,
        chart: {
            type: 'bar',
            xKey: 'year',
            yKeys: [
                { key: 'value', label: 'Revenue' },
                { key: 'base', label: 'Profit' },
            ],
        },
    };
    const split = workChartSvg(chart, source);
    assert.equal((split.match(/<svg /g) ?? []).length, 3);
    const combined: WorkVisual = { ...chart, chart: { ...chart.chart!, seriesLayout: 'combined' } };
    const svg = workChartSvg(combined, source);
    assert.equal((svg.match(/<svg /g) ?? []).length, 1);
    assert.match(svg, /2025 \/ Revenue: 125/);
    assert.match(svg, /2025 \/ Profit: 25/);
    assert.match(svg, /--chart-2/);
    assert.equal(
        resolvedReport({ ...content('<Chart source="trend" />'), evidence: [source], embeds: reportEmbeds([combined], [source]) }).visuals[0].chart?.seriesLayout,
        'combined',
    );
});

test('MDX export strips source links without changing code examples', () => {
    const draft = content('See [source](dory://evidence/artifact).\n\n```md\n[source](dory://evidence/artifact)\n```');
    const files = unzipSync(
        exportDoryMdxZip({
            id: 'report',
            title: 'Report',
            chatId: null,
            scope: { connectionIds: [] },
            revision: 1,
            status: 'draft',
            archivedAt: null,
            createdAt: evidence.capturedAt,
            updatedAt: evidence.capturedAt,
            content: draft,
        }),
    );
    const body = strFromU8(files['report.mdx']);
    assert.match(body, /See source/);
    assert.match(body, /```md\n\[source\]\(dory:\/\/evidence\/artifact\)/);
});

test('restricted MDX accepts only registered standalone legacy visual links', () => {
    const table = { id: 'rows', type: 'table' as const, title: 'Rows', evidenceId: 'result' };
    const parsed = parseReport('## Result\n\n![Rows](dory://visual/rows)', [table]);
    assert.equal(parsed.diagnostics.length, 0);
    assert.equal(parsed.components[0].visualId, 'rows');
    assert.ok(parseReport('![Unknown](dory://visual/missing)', [table]).diagnostics.length);
    assert.ok(parseReport('text ![Rows](dory://visual/rows)', [table]).diagnostics.length);
    assert.ok(parseReport('![External](https://example.com/image.png)', [table]).diagnostics.length);
});

test('Workspace selects the exact version snapshot, validates attachment ownership and supports legacy evidence', () => {
    const reference = { documentId: 'doc', artifactId: 'artifact', revision: 2, snapshotId: 'saved' };
    const document = { revision: 2, chatId: 'chat', content: { ...content(), evidence: [{ ...evidence, snapshotId: 'saved' }] } };
    assert.deepEqual(selectReportEvidence(document, reference, 'alice').rows, evidence.rows);
    assert.throws(() => selectReportEvidence(document, { ...reference, revision: 3 }, 'alice'), /version/);
    assert.throws(() => selectReportEvidence(document, { ...reference, snapshotId: 'other' }, 'alice'), /snapshot/);
    assert.throws(() => selectReportEvidence(document, { ...reference, artifactId: 'other' }, 'alice'), /snapshot/);
    assert.equal(selectReportEvidence({ ...document, content: content() }, { ...reference, snapshotId: undefined }, 'alice'), evidence);
    document.content.evidence[0] = { ...document.content.evidence[0], attachmentSource: { userId: 'alice', chatId: 'chat', files: [] } };
    assert.throws(() => selectReportEvidence(document, reference, 'bob'), /Private/);
    assert.throws(() => selectReportEvidence({ ...document, chatId: 'another' }, reference, 'alice'), /Private/);
});

test('report tables reuse unambiguous metric precision without changing source values', () => {
    const table = { ...evidence, artifactId: 'rows', rows: [{ value: '123.45678', base: '0019' }] };
    const report = content();
    assert.match(workTableHtml(table, report), /<td>123\.46<\/td><td>0019<\/td>/);
    const grouped = { ...visual, metric: { ...visual.metric!, column: 'total_value' } };
    assert.match(workTableHtml(table, { ...report, visuals: [grouped] }), /123\.46/);
    assert.equal(table.rows[0].value, '123.45678');
    assert.match(workTableHtml({ ...table, connectionId: 'other' }, report), /123\.45678/);
    assert.match(workTableHtml(table), /123\.45678/);
    const other: WorkVisual = { ...visual, id: 'second', metric: { column: 'value', rowIndex: 0, precision: 3 } };
    assert.match(workTableHtml(table, { ...report, visuals: [visual, other] }), /123\.45678/);
});

test('report charts use theme tokens with standalone colors unless a palette is explicitly saved', () => {
    const source = { ...evidence, rows: [{ year: '2025', value: 10 }] };
    const chart: WorkVisual = {
        id: 'trend',
        type: 'chart',
        title: 'Trend',
        evidenceId: source.artifactId,
        chartSpec: { version: 1, chartType: 'bar', xKey: 'year', yKey: 'sum:value', groupKey: '__none__' },
        chartData: { data: [{ xLabel: '2025', amount: 10 }], series: [{ key: 'amount', label: 'A & B' }] },
    };
    const svg = workChartSvg(chart, source);
    assert.match(svg, /fill="var\(--chart-1,oklch\(/);
    assert.match(svg, /fill="currentColor"[^>]*>A &amp; B<\/text>/);

    const blue = workChartSvg({ ...chart, chartSpec: { ...chart.chartSpec!, chartColorPreset: 'blue' } }, source);
    assert.match(blue, /fill="#2563eb"/);
    assert.doesNotMatch(blue, /--chart-/);
    const legacy = workChartSvg({ ...chart, chartSpec: undefined, chart: { type: 'bar', xKey: 'year', yKey: 'value', options: { colorPreset: 'emerald' } } }, source);
    assert.match(legacy, /fill="#059669"/);
});

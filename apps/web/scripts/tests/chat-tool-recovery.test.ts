import { aggregateCoverage } from '@/lib/work-documents/report-coverage';
import assert from 'node:assert/strict';
import test from 'node:test';
import { chatToolFailure, readChatToolFailure } from '@dory/shared/types/chat-tool-error';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { chartGrainDiagnostic } from '@dory/shared/utils/chat-chart';

import { applyReportTextPatch } from '@/lib/work-documents/report-patch';
import { workPatchSchema } from '@/lib/work-documents/schema';
import { checkCoverageClaims, checkReportClaims } from '@/lib/server/report-claims';
import { reportRatioRisk } from '@/lib/server/report-ratio';

test('SQLite report diagnostics distinguish scaling before and after the integer division', async () => {
    assert.equal(await reportRatioRisk('select count(*) from sales; select sum(paid)/sum(orders) as avg_order_value from sales'), true);
    for (const [expression, expected] of [
        ['(sum(paid)-sum(cost))/nullif(sum(paid),0)*100.0 as margin_pct', true],
        ['sum(paid-cost) / sum(paid) as gross_margin', true],
        ['round(sum(paid) / sum(orders) / 100.0, 2) as avg_order_value', true],
        ['avg(paid_cents / orders) as aov', true],
        ['round(100.0 * sum(paid-cost) / nullif(sum(paid),0),2) as gross_margin_pct', false],
        ['sum(paid)/100.0/nullif(sum(orders),0) as avg_order_value', false],
        ['cast(sum(paid) as real) / sum(orders) as avg_order_value', false],
        ['sum(paid)/sum(orders) as integer_buckets', false],
        ['cast(sum(paid_cents) as real) / sum(orders) as city_avg_order_value', true],
        ['round(1.0 * sum(paid_cents) / sum(orders), 2) as aov', true],
        ['round(sum(paid_cents) / 100.0 / sum(orders), 2) as aov', false],
        ['cast(sum(paid_cents) as real) / sum(orders) as aov_cents', false],
        ["'sum(x)/sum(y) as rate' as label", false],
    ] as const) {
        assert.equal(await reportRatioRisk('select ' + expression + ' from sales'), expected, expression);
    }
});

test('a new coverage statement requires the actual bounds, not just a count', () => {
    const actual = '数据覆盖全部 730 天（2024-12-26 至 2026-12-25）。';
    const result = [{ rows: [{ first: '2024-12-26', last: '2026-12-25T00:00:00Z', days: 730 }] }];
    assert.throws(() => checkCoverageClaims(actual, '', [{ rows: [{ days: 730 }] }]), /Date range missing/);
    assert.throws(() => checkCoverageClaims('数据覆盖全部 730 天（2023-01-01 至 2024-12-31）。', '', result), /Date range missing/);
    assert.throws(() => checkCoverageClaims('数据时间范围为 **2024年12月26日 至 2026年12月25日**，共10,926天。', '', result), /Impossible coverage/);
    assert.throws(() => checkCoverageClaims(actual + '无缺失日期或不完整月份。', '', result), /month is partial/);
    checkCoverageClaims(actual + '首尾为不完整月份。', '', result);
    assert.throws(
        () =>
            checkCoverageClaims('## 数据覆盖范围\n\n- 起始日期：2024-12-26\n- 结束日期：2026-12-25\n- 不完整月份：无（从 2024 年 12 月 26 日至 2026 年 12 月 25 日）', '', result),
        /2024-12, 2026-12/,
    );
    assert.deepEqual(aggregateCoverage({ first_day: '2024-12-26', last_day: '2026-12-25' }), {
        start: '2024-12-26',
        end: '2026-12-25',
        calendarDaysInclusive: 730,
        partialBoundaryMonths: ['2024-12', '2026-12'],
        partialMonthRanges: [
            { from: '2024-12-26', through: '2024-12-31' },
            { from: '2026-12-01', through: '2026-12-25' },
        ],
    });
    assert.deepEqual(aggregateCoverage({ min_date: '2024-02-01', max_date: '2024-02-29' })?.partialBoundaryMonths, []);
    assert.deepEqual(aggregateCoverage({ start_date: '2024-02-05', end_date: '2024-02-10' })?.partialBoundaryMonths, ['2024-02']);
    assert.equal(aggregateCoverage({ start_date: '2025-02-29', end_date: '2025-03-05' }), undefined);
    checkCoverageClaims(actual, actual, []);
    checkCoverageClaims('预计促销期 2027-01-01 至 2027-01-31。', '', result);
});

test('new percentage bindings declare their scale and a corrected rate cannot leave the original claim verbatim', async () => {
    const report = (artifactId: string, margin: number): WorkDocumentContent => ({
        markdown: '全国毛利率（%）为 **0.00%**。',
        knowledge: [],
        visuals: [
            {
                type: 'metric',
                id: 'rate',
                title: '毛利率（%）',
                evidenceId: artifactId,
                metric: { column: 'margin', rowIndex: 0, format: 'percent', percentScale: 'whole', precision: 2 },
            },
        ],
        evidence: [
            {
                artifactId,
                title: 'Sales',
                connectionId: null,
                connectionName: null,
                sql: null,
                capturedAt: '2026-12-25',
                columns: ['margin'],
                rows: [{ margin }],
                rowCount: 1,
                truncated: false,
                runId: null,
            },
        ],
    });
    const counted = report('source', 5);
    counted.markdown = '数据表全部 **7,306** 条记录。';
    const blank = { ...counted, markdown: '' };
    await assert.rejects(checkReportClaims(counted, blank), /Unverified source record count/);
    counted.evidence[0].rows[0].total_rows = 7306;
    await checkReportClaims(counted, blank);
    counted.markdown = '毛利率保持在行业领先水平。';
    await assert.rejects(checkReportClaims(counted, blank), /Unsupported benchmark/);
    counted.markdown = '无法确认是否行业领先。';
    await checkReportClaims(counted, blank);
    const old = report('first', 0);
    const updated = report('second', 65.63);
    await assert.rejects(checkReportClaims(updated, old), /old value remains/);
    updated.markdown = '全国毛利率为 **65.63%**。';
    await checkReportClaims(updated, old);
    delete updated.visuals[0].metric!.percentScale;
    await assert.rejects(checkReportClaims(updated, old), /percentScale/);
    await checkReportClaims(updated, updated);
    updated.visuals[0].metric!.percentScale = 'ratio';
    updated.visuals[0].metric!.column = 'margin_pct';
    updated.evidence[0].sql = 'SELECT ROUND(100.0 * (SUM(paid) - SUM(cost)) / NULLIF(SUM(paid), 0), 2) AS margin_pct FROM sales';
    await assert.rejects(checkReportClaims(updated, old), /already multiplied/);
    updated.evidence[0].sql = 'SELECT SUM(paid) / 100.0 / SUM(cost) AS margin_pct FROM sales';
    await checkReportClaims(updated, old);
});

test('serialized tool failures remain structured through SDK, history and nested error boundaries', () => {
    assert.equal(chatToolFailure('no such table: mistaken_alias.sqlite_schema', 'exploreSchema').code, 'INVALID_FIELDS');
    assert.equal(chatToolFailure('Access denied', 'exploreSchema').retryable, false);
    const failure = chatToolFailure('Repeated X values in "year". Columns varying: metric, value.', 'chartBuilder');
    assert.equal(failure.code, 'INVALID_FIELDS');
    assert.match(failure.recovery, /NEW artifactId/);
    for (const value of [failure, JSON.stringify(failure), new Error(JSON.stringify(failure)), { message: JSON.stringify(failure) }]) {
        assert.deepEqual(readChatToolFailure(value), failure);
        assert.deepEqual(chatToolFailure(value, 'chartBuilder'), failure);
    }
    assert.equal(readChatToolFailure('{broken'), null);
    assert.equal(chatToolFailure('Edit anchor must match exactly once.', 'updateWorkReport').code, 'REPORT_CONFLICT');
    assert.equal(chatToolFailure('Edit anchor must match exactly once. Edit 1: anchor not found.', 'updateWorkReport').code, 'REPORT_CONFLICT');
    assert.equal(chatToolFailure('Repeated X values; varying columns: revision.', 'chartBuilder').code, 'INVALID_FIELDS');
    assert.equal(chatToolFailure('Access denied: private document', 'updateWorkReport').message, 'The requested resource is unavailable or access is denied.');
});

test('missing database is repairable only for read-only database SQL, including the MCP checkpoint name', () => {
    for (const toolName of ['sqlRunner', 'dory_run_readonly_sql']) {
        for (const error of [
            new Error('Choose an explicit database from the selected databases, list_databases or the connection default before querying.'),
            new Error('McpFacadeError: No database selected'),
            { code: 'ER_NO_DB_ERROR', message: '未选择数据库' },
            'ER_NO_DB_ERROR',
        ]) {
            const failure = chatToolFailure(error, toolName);
            assert.equal(failure.code, 'DATABASE_REQUIRED');
            assert.equal(failure.retryable, true);
            assert.match(failure.recovery, /database argument or qualify table names/);
            assert.deepEqual(readChatToolFailure(JSON.stringify(failure)), failure);
        }
        const denied = chatToolFailure({ status: 403, message: 'No database selected' }, toolName);
        assert.equal(denied.code, 'ACCESS_DENIED');
        assert.equal(denied.retryable, false);
        assert.equal(chatToolFailure({ retryable: false, message: 'No database selected' }, toolName).retryable, false);
    }
    for (const toolName of ['dory_write', 'workWrite', 'queryAttachment', 'dory_query_attachment', 'exploreSchema']) {
        assert.equal(chatToolFailure('No database selected', toolName).retryable, false);
    }
});

test('grain diagnostics identify varying fields without aggregating or exposing rows', () => {
    const rows = [
        { year: 2025, metric: 'revenue', value: 42 },
        { year: 2025, metric: 'profit', value: 3 },
    ];
    const copy = structuredClone(rows);
    const hint = chartGrainDiagnostic(rows, 'year');
    assert.match(hint!, /"year".*1 repeated groups/);
    assert.match(hint!, /"metric","value"/);
    assert.deepEqual(rows, copy);
    assert.equal(chartGrainDiagnostic([{ year: 2024 }, { year: 2025 }], 'year'), null);
});

test('visual-only and finalization patches preserve prose when the tool omits edits', () => {
    const patch = workPatchSchema.parse({ status: 'ready', embedVisualIds: ['sales'] });
    assert.deepEqual(patch.edits, []);
    assert.deepEqual(workPatchSchema.parse({ status: 'ready' }).edits, []);
    assert.equal(workPatchSchema.safeParse({ status: 'ready', edits: null }).success, false);
    assert.equal(workPatchSchema.safeParse({ status: 'ready', edits: [{ oldText: 'x' }] }).success, false);
});

test('append prose preserves the current body and does not require a fabricated anchor', () => {
    const content: WorkDocumentContent = {
        format: 'restricted-mdx',
        body: '## Findings\n\nHuman edit.',
        markdown: '## Findings\n\nHuman edit.',
        visuals: [],
        evidence: [],
        knowledge: [],
    };
    const patch = workPatchSchema.parse({ edits: [], appendText: '## Outlook\n\nNew analysis.', status: 'ready' });
    assert.deepEqual(applyReportTextPatch(content, patch), { format: 'restricted-mdx', markdown: `${content.body}\n\n${patch.appendText}` });
    assert.equal(content.body, '## Findings\n\nHuman edit.');
    assert.equal(applyReportTextPatch({ ...content, body: '', markdown: '' }, patch).markdown, patch.appendText);
});

test('exact replacements still reject missing and repeated anchors atomically', () => {
    const content: WorkDocumentContent = { markdown: 'Repeat\nRepeat\nUnique', visuals: [], evidence: [], knowledge: [] };
    for (const oldText of ['missing', 'Repeat', '']) {
        assert.throws(
            () =>
                applyReportTextPatch(content, {
                    edits: [
                        { oldText: 'Unique', newText: 'Changed' },
                        { oldText, newText: 'Unsafe' },
                    ],
                    status: 'draft',
                }),
            /anchor/,
        );
        assert.equal(content.markdown, 'Repeat\nRepeat\nUnique');
    }
});

test('MDX and legacy visual edits use the matching stored representation', () => {
    const content: WorkDocumentContent = {
        format: 'restricted-mdx',
        body: 'Human note.\n\n<Chart source="trend" />',
        markdown: 'Human note.\n\n![Trend](dory://visual/trend)',
        visuals: [],
        evidence: [],
        knowledge: [],
    };
    const mdx = applyReportTextPatch(content, { edits: [{ oldText: '<Chart source="trend" />', newText: 'Updated.' }], status: 'draft' });
    assert.equal(mdx.format, 'restricted-mdx');
    const legacy = applyReportTextPatch(content, { edits: [{ oldText: '![Trend](dory://visual/trend)', newText: 'Updated.' }], status: 'draft' });
    assert.equal(legacy.format, undefined);
    assert.equal(legacy.markdown, mdx.markdown);
    assert.throws(() => applyReportTextPatch(content, { format: 'restricted-mdx', edits: [{ oldText: content.markdown, newText: 'Overwrite' }], status: 'draft' }), /anchor/);
});

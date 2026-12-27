import { calendarCoverage } from '@/lib/work-documents/report-coverage';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkDocumentContent, WorkEvidence } from '@dory/shared/types/work-document';

import { reportMetrics } from '@/lib/work-documents/format';

import { scaledPercentColumns } from './report-ratio';

const exactDate = /(?<!\d)(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?!\d)/g;

function dateKey(match: RegExpMatchArray) {
    return [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-');
}

// A count of distinct dates alone proves neither endpoint. Only check new coverage
// statements with explicit calendar dates. Leave forecasts and existing text alone.
export function checkCoverageClaims(markdown: string, previous: string, evidence: Pick<WorkEvidence, 'rows' | 'dataRange'>[]) {
    const prior = new Set(previous.split(/\n\s*\n/));
    const missing = new Set<string>();
    for (const line of markdown.split(/\n\s*\n/)) {
        if (
            prior.has(line) ||
            !/数据(?:覆盖|时间|日期|范围)|覆盖期|起始日期|开始日期|数据期間|start date|first day|data (?:cover|span|range)|date range|cobertura de datos/i.test(line)
        )
            continue;
        const dates = [...new Set(Array.from(line.replace(/(\d) *(年|月|日) */g, '$1$2').matchAll(exactDate), dateKey))];
        if (dates.length !== 2) continue;
        const [start, end] = dates;
        const days = line.replaceAll('*', '').match(/(\d[\d,]{0,11})\s*(?:天|days\b|日間|días\b)/i);
        const range = calendarCoverage(start, end);
        if (!range || (days && Number(days[1].replaceAll(',', '')) > range.calendarDaysInclusive)) {
            throw new DatabaseError(
                'WORK_REFERENCE_INVALID: Impossible coverage period or day count. Check the earliest date, latest date and distinct day count in the same aggregate query.',
                400,
            );
        }
        const partial = range.partialBoundaryMonths.length;
        if (
            partial &&
            /(?:无|没有|不存在)[^。；]{0,12}(?:不完整|非完整)月|不完整月份?[：:\s*]+无|(?:所有|各)月份?均完整|no (?:partial|incomplete) months|all months (?:are )?complete/i.test(
                line,
            )
        ) {
            throw new DatabaseError(
                'WORK_REFERENCE_INVALID: The first or last month is partial. Identify these partial months in the report: ' + range.partialBoundaryMonths.join(', '),
                400,
            );
        }
        missing.add(start);
        missing.add(end);
    }
    if (!missing.size) return;
    for (const source of evidence) {
        if (source.dataRange?.from) missing.delete(source.dataRange.from.slice(0, 10));
        if (source.dataRange?.through) missing.delete(source.dataRange.through.slice(0, 10));
        for (const row of source.rows) {
            for (const value of Object.values(row)) {
                if (typeof value !== 'string') continue;
                const date = value.matchAll(exactDate).next().value;
                if (date && date.index === 0) missing.delete(dateKey(date));
            }
            if (!missing.size) return;
        }
    }
    throw new DatabaseError(
        'WORK_REFERENCE_INVALID: Date range missing from the referenced results. Include the earliest date, latest date and distinct day count in the metric query. Use its new artifactId and the returned dates, or omit unverified dates.',
        400,
    );
}

// Catch verbatim statements left behind when replacing a percentage KPI.
// Compare the same formatted figures a reader sees, including percentScale.
export async function checkReportClaims(content: WorkDocumentContent, previous: WorkDocumentContent) {
    checkCoverageClaims(content.markdown, previous.markdown, content.evidence);
    // The number of rows in an aggregate result is not the source record count.
    const oldLines = new Set(previous.markdown.split('\n'));
    for (const line of content.markdown.split('\n')) {
        if (oldLines.has(line)) continue;
        // A sales aggregate alone cannot establish an industry comparison or explain a cause.
        const unsupported =
            /(?:处于|保持在|达到|位居|稳居)行业领先|(?:显示|反映出?|印证了?|表明)[^。！？]{0,30}(?:策略的?有效性|效率[^。！？]{0,4}提升|市场渗透力)|(?:is|remains) industry[- ]leading/i;
        if (unsupported.test(line) && !/dory:\/\/(?:evidence|evidence-group|asset)\//.test(line)) {
            throw new DatabaseError(
                'WORK_REFERENCE_INVALID: Unsupported benchmark or causal inference. Remove the interpretation and compare two measured values instead. Only cite an actual benchmark when available.',
            );
        }
        const claims = line.replaceAll('*', '').matchAll(/(?:全部|共计?|合计|总计|all\s+|total\s+)\s*([\d,]{1,22})\s*(?:条(?:数据|记录)|(?:source )?(?:records|rows)\b)/gi);
        for (const claim of claims) {
            const count = Number(claim[1].replaceAll(',', ''));
            const verified = content.evidence.some(
                source =>
                    source.rows.length === 1 &&
                    Object.entries(source.rows[0]).some(
                        ([key, value]) =>
                            /^(?:total_rows|row_count|record_count|total_records|source_rows|记录数|总记录数)$/i.test(key) && value != null && Number(value) === count,
                    ),
            );
            if (!verified)
                throw new DatabaseError(
                    'WORK_REFERENCE_INVALID: Unverified source record count. Omit that claim or reference a measured total_rows from the same scope. Do not use the preview length.',
                    400,
                );
        }
    }
    const remaining = new Set(content.markdown.split('\n'));
    const unchanged = previous.markdown.split('\n').filter(line => remaining.has(line) && line.includes('%'));

    const scales = new Map<string, Set<string>>();
    for (const current of content.visuals) {
        if (current.metric?.format !== 'percent') continue;
        const prior = previous.visuals.find(item => item.id === current.id);
        const updated = content.evidence.find(item => item.artifactId === current.evidenceId);
        const changed =
            prior?.metric?.format !== 'percent' ||
            prior.evidenceId !== current.evidenceId ||
            prior.metric.column !== current.metric.column ||
            prior.metric.percentScale !== current.metric.percentScale;
        if (changed && !current.metric.percentScale) {
            throw new DatabaseError(
                'WORK_REFERENCE_INVALID: Set metric.percentScale for each percentage card. Use "whole" for percentage points or "ratio" for a fraction. Keep the verified result.',
                400,
            );
        }
        if (changed && current.metric.percentScale === 'ratio' && updated?.sql) {
            const columns = scales.get(updated.artifactId) ?? (await scaledPercentColumns(updated.sql));
            scales.set(updated.artifactId, columns);
            if (columns.has(current.metric.column.toLowerCase())) {
                throw new DatabaseError(
                    'WORK_REFERENCE_INVALID: This percentage column is already multiplied by 100 in SQL. Set metric.percentScale to "whole". Reuse the verified artifact.',
                    400,
                );
            }
        }
        if (!unchanged.length || prior?.metric?.format !== 'percent' || prior.evidenceId === current.evidenceId) continue;
        const original = previous.evidence.find(item => item.artifactId === prior.evidenceId);
        if (!original || !updated) continue;
        const before = reportMetrics(prior, original)[0].value;
        const after = reportMetrics(current, updated)[0].value;
        const title = prior.title.replace(/\s*[(（]%[)）]$/, '').trim();
        if (!title || !before.endsWith('%') || before === after || !after.endsWith('%')) continue;
        if (unchanged.some(line => line.includes(title) && line.match(/-?[\d,]+(?:\.\d+)?%/g)?.includes(before))) {
            throw new DatabaseError(
                'WORK_REFERENCE_INVALID: A percentage metric changed but its old value remains in an unchanged line of prose. Read the report and correct the corresponding text in the same patch, or explicitly label a historical comparison.',
                400,
            );
        }
    }
}

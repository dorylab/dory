import { translate } from '@dory/i18n/translate';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ReportShareSnapshotV1, ReportSnapshotBlock } from '@dory/shared/types/report-snapshot';
import type { WorkVisual } from '@dory/shared/types/work-document';

import { escapeHtml, layoutPrintStyles, workChartSvg, workPrintStyles } from './render';
import { reportSnapshotSchema } from './report-snapshot-schema';

type SnapshotChart = Extract<ReportSnapshotBlock, { kind: 'chart' }>;
type SnapshotTable = Extract<ReportSnapshotBlock, { kind: 'table' }>;
type Locale = ReportShareSnapshotV1['locale'];

function chartSvg(block: SnapshotChart, locale: Locale) {
    // Reuse Dory's chart renderers with synthetic field names, never query keys.
    const series = block.series.map((label, i) => ({ key: 'y' + i, label }));
    const rows = block.points.map(point => ({
        xLabel: point.label,
        ...Object.fromEntries(series.map(({ key }, i) => [key, point.values[i]])),
    }));
    const visual: WorkVisual = { id: '', evidenceId: '', title: block.title, type: 'chart' };
    const { chartType, presentation, options } = block;
    if (presentation === 'workspace') {
        visual.chartSpec = { version: 1, chartType, options, xKey: 'xLabel', yKey: 'y0', groupKey: '', chartColorPreset: options?.colorPreset };
        visual.chartData = { series, data: rows };
    } else if (chartType === 'bar' || chartType === 'line' || chartType === 'area' || chartType === 'pie') {
        visual.chart = { type: chartType, options, xKey: 'xLabel', yKeys: series, seriesLayout: presentation };
    }
    return workChartSvg(visual, { rows }, locale);
}

const pageSize = 25;
const styles =
    '.snapshot-pages{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:13px;margin:12px 0}' +
    '.snapshot-pages label{cursor:pointer;border:1px solid currentColor;border-radius:6px;padding:4px 8px;font-variant-numeric:tabular-nums}' +
    '.snapshot-pages label:has(:checked){font-weight:bold;border-color:var(--chart-4)}.snapshot-pages input{accent-color:var(--chart-4)}' +
    '.snapshot-text{white-space:pre-wrap}.work-table-scroll{overflow:auto}td{white-space:pre-wrap;min-width:5em}' +
    '@media print{.snapshot-pages{display:none}.work-table-scroll{overflow:visible}td{min-width:0}table{table-layout:fixed}section.layout.unified{display:block}.layout>div{margin-bottom:1em}}';

function navigation(name: string, count: number, prefix = '') {
    if (count <= 1) return prefix;
    return (
        '<nav class="snapshot-pages">' +
        prefix +
        Array.from({ length: count }, (_, i) => `<label><input type="radio" name="${name}" value="${i + 1}"${i ? '' : ' checked'}> ${i + 1} / ${count}</label>`).join('') +
        '</nav>'
    );
}

function renderTable(block: SnapshotTable, i: number, locale: Locale) {
    const count = Math.ceil(block.rows.length / pageSize);
    const pages = navigation('table-' + i, count, `<small>${escapeHtml(translate(locale, 'WorkDocuments.Report.Rows', { count: block.rows.length }))}</small>`);
    const head = block.columns.map(column => `<th scope="col">${escapeHtml(column)}</th>`).join('');
    const bodies = Array.from({ length: count }, (_, page) => {
        const rows = block.rows.slice(page * pageSize, (page + 1) * pageSize);
        return `<tbody data-page="${page + 1}">${rows.map(row => '<tr>' + row.map(cell => `<td>${escapeHtml(cell)}</td>`).join('') + '</tr>').join('')}</tbody>`;
    });
    return pages + `<div class="work-table-scroll" tabindex="0"><table><thead><tr>${head}</tr></thead>${bodies.join('')}</table></div>`;
}

function renderBlock(block: ReportSnapshotBlock, i: number, locale: Locale) {
    if (block.kind === 'text') {
        if (block.style === 'divider') return '<hr>';
        const tag = { heading: 'h2', paragraph: 'p', quote: 'blockquote', code: 'pre' }[block.style];
        return `<${tag} class="snapshot-text">${escapeHtml(block.text)}</${tag}>`;
    }
    const html =
        block.kind === 'chart'
            ? chartSvg(block, locale)
            : block.kind === 'table'
              ? renderTable(block, i, locale)
              : '<div class="report-metrics">' +
                block.items
                    .map(
                        item =>
                            `<div>${item.label !== block.title || block.items.length > 1 ? '<span>' + escapeHtml(item.label) + '</span>' : ''}<strong class="metric">${escapeHtml(item.value)}</strong>${
                                item.comparison ? '<small>' + escapeHtml(translate(locale, 'WorkDocuments.Report.Change')) + ' ' + escapeHtml(item.comparison) + '</small>' : ''
                            }</div>`,
                    )
                    .join('') +
                '</div>';
    return `<figure data-visual-type="${block.kind}">${block.title ? '<figcaption>' + escapeHtml(block.title) + '</figcaption>' : ''}${html}</figure>`;
}

/** Screen readers can change pages without scripts. Printing selects every approved page. */
export function renderReportSnapshot(input: ReportShareSnapshotV1) {
    const parsed = reportSnapshotSchema.safeParse(input);
    if (!parsed.success && parsed.error.issues.some(issue => issue.code === 'too_big')) throw new DatabaseError('Select fewer components.', 413);
    if (!parsed.success) throw new DatabaseError('Invalid report snapshot.', 422);
    const { title, version, locale, layout, blocks } = parsed.data;
    const pages = new Map<number, string[]>();
    let tablePages = 0;
    for (const [i, block] of blocks.entries()) {
        if (block.kind === 'table') tablePages = Math.max(tablePages, Math.ceil(block.rows.length / pageSize));
        const page = pages.get(block.page) ?? [];
        page.push(`<div class="columns-${block.width}${block.rowStart ? ' row-start' : ''}">${renderBlock(block, i, locale)}</div>`);
        pages.set(block.page, page);
    }
    const sections = [...pages.values()].map((page, index) => `<section class="layout unified ${layout}" data-page="${index + 1}">${page.join('')}</section>`);
    const pagination = Array.from(
        { length: Math.max(tablePages, pages.size) },
        (_, i) =>
            `.snapshot-pages:has(input[value="${i + 1}"]:checked)+main>section:not([data-page="${i + 1}"]),.snapshot-pages:has(input[value="${i + 1}"]:checked)+div>table>tbody:not([data-page="${i + 1}"]){display:none}`,
    );
    const css = workPrintStyles + layoutPrintStyles + styles + '@media screen{' + pagination.join('') + '}';
    const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${css}</style></head><body><header><h1>${escapeHtml(title)}</h1><p>v${version}</p></header>${navigation('page', pages.size)}<main>${sections.join('')}</main></body></html>`;
    if (new TextEncoder().encode(html).length > 2_000_000) throw new DatabaseError('Select fewer components.', 413);
    return html;
}

/** No HTML, metadata, internal IDs, raw data or silently truncated rows in AI context. */
export function reportSnapshotText(input: ReportShareSnapshotV1) {
    const { title, blocks } = reportSnapshotSchema.parse(input);
    const lines = [title];
    for (const block of blocks) {
        if (block.kind === 'text') {
            lines.push(block.text);
            continue;
        }
        lines.push(block.title);
        if (block.kind === 'metric') {
            for (const item of block.items) lines.push([item.label, item.value, item.comparison].filter(Boolean).join(' '));
        } else if (block.kind === 'table') {
            lines.push(JSON.stringify(block.columns));
            for (const row of block.rows) lines.push(JSON.stringify(row));
        } else {
            lines.push(JSON.stringify([block.options?.xAxisLabel ?? '', ...block.series]));
            for (const point of block.points) lines.push(JSON.stringify([point.label, ...point.values]));
        }
    }
    return lines.join('\n');
}

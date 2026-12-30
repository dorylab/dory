import type { Locale } from '@dory/i18n/routing';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ReportShareSnapshotV1, ReportSnapshotBlock, ReportSnapshotSelection, ReportTableSelection } from '@dory/shared/types/report-snapshot';
import type { ReportLayout, WorkDocumentContent, WorkEvidence, WorkVisual } from '@dory/shared/types/work-document';
import { constructTable, globalFilteringFeature, tableFeatures } from '@tanstack/table-core';
import { storeReactivityBindings } from '@tanstack/table-core/store-reactivity-bindings';
import type { Nodes } from 'mdast';

import { sortableTableFeatures } from '@/components/@dory/ui/sticky-data-table/features';
import { reportMetrics, reportNumber } from './format';
import { workTableFormatter } from './render';
import { editableReport, parseReport, resolvedReport } from './report-core';
import { dashboardFilters, defaultFilters, evidenceSource, projectDashboardVisual } from './report-dashboard';
import { completeRows } from './report-explore';
import { reportColumns, reportLayoutItems, reportSlides, unifiedSlides, visibleReportItem, type LayoutItem } from './report-layout';
import { renderReportSnapshot } from './report-snapshot-render';
import { reportSnapshotSchema, snapshotSelectionSchema } from './report-snapshot-schema';

export { reportSnapshotSchema, snapshotSelectionSchema, renderReportSnapshot };
export { reportSnapshotText } from './report-snapshot-render';

export type ReportSnapshotItem = {
    id: string;
    title: string;
    kind: ReportSnapshotBlock['kind'];
    rows?: number;
    columns?: number;
    blocked?: boolean;
    tooLarge?: boolean;
};
type Position = Pick<ReportSnapshotBlock, 'page' | 'width' | 'rowStart'>;
type Options = { title: string; version: number; layout: ReportLayout; locale: Locale; selection: ReportSnapshotSelection };

function invalid(): never {
    throw new DatabaseError('The selected content is incomplete or has changed. Preview again or deselect the affected block.', 422);
}

/** Links are flattened to their labels. Internal citation anchors and their definitions are private. */
function displayedText(node: Nodes, citations: Set<string>): string {
    if ((node.type === 'link' && /^dory:/i.test(node.url)) || (node.type === 'linkReference' && citations.has(node.identifier))) return '';
    if (node.type === 'definition') return '';
    if (node.type === 'break') return '\n';
    if ('value' in node) return String(node.value);
    if (node.type === 'list') {
        return node.children.map((item, index) => (node.ordered ? String(index + (node.start ?? 1)) + '. ' : '• ') + displayedText(item, citations)).join('\n');
    }
    if ('children' in node) return node.children.map(child => displayedText(child, citations)).join(node.type === 'listItem' || node.type === 'blockquote' ? '\n' : '');
    return '';
}

function prose(node: Nodes, citations: Set<string>, position: Position): ReportSnapshotBlock | undefined {
    if (node.type === 'table') {
        const raw = node.children.map(row => row.children.map(cell => displayedText(cell, citations)));
        const columns = raw[0];
        return { ...position, kind: 'table', title: '', columns, rows: raw.slice(1).map(row => columns.map((_, i) => row[i] ?? '')) };
    }
    const text = displayedText(node, citations);
    if (node.type === 'thematicBreak') return { ...position, kind: 'text', style: 'divider', text: '' };
    if (!text.trim()) return;
    const style = node.type === 'heading' ? 'heading' : node.type === 'code' ? 'code' : node.type === 'blockquote' ? 'quote' : 'paragraph';
    return { ...position, kind: 'text', style, text };
}

function scalar(value: unknown) {
    if (value != null && !['number', 'string', 'boolean'].includes(typeof value)) invalid();
    return value;
}

/** Run the reader's exact table pipeline without its pagination stage. */
export function snapshotTableRows(source: WorkEvidence, view?: ReportTableSelection) {
    let rows = source.rows;
    if (view && (view.search || view.sorting.length)) {
        const table = constructTable({
            features: tableFeatures({ ...sortableTableFeatures, globalFilteringFeature, coreReactivityFeature: storeReactivityBindings() }),
            data: rows,
            columns: source.columns.map(id => ({ id, accessorFn: (row: Record<string, unknown>) => row[id] })),
            initialState: { sorting: view.sorting, globalFilter: view.search, columnVisibility: Object.fromEntries(view.hidden.map(column => [column, false])) },
            globalFilterFn: 'includesString',
        });
        rows = table.getRowModel().rows.map(row => row.original);
    }
    return rows;
}

function projectTable(content: WorkDocumentContent, source: WorkEvidence, view?: ReportTableSelection) {
    if (!completeRows(source) || !source.columns.length || new Set(source.columns).size !== source.columns.length) invalid();
    if (view && [...view.hidden, ...view.sorting.map(sort => sort.id)].some(column => !source.columns.includes(column))) invalid();
    const columns = source.columns.filter(column => !view?.hidden.includes(column));
    if (!columns.length) invalid();
    const rows = snapshotTableRows(source, view);
    const display = workTableFormatter(source, content);
    return { columns, rows: rows.map(row => columns.map(column => display(column, scalar(Object.hasOwn(row, column) ? row[column] : null)))) };
}

function projectChart(visual: WorkVisual, source: WorkEvidence, position: Position, hidden: string[] = []): ReportSnapshotBlock {
    const { chart, chartSpec, chartData, title } = visual;
    if (chartSpec ? !chartData : !chart || !completeRows(source)) invalid();
    const available = chartSpec ? chartData!.series : (chart!.yKeys ?? [{ key: chart!.yKey! }]);
    if (hidden.some(key => !available.some(item => item.key === key))) invalid();
    const series = available.filter(item => !hidden.includes(item.key));
    const x = chartSpec ? 'xLabel' : chart!.xKey;
    const data = chartSpec ? chartData!.data : source.rows;
    if (!series.length || !data.length) invalid();
    if (data.length * series.length > 30_000) throw new DatabaseError('Select fewer points.', 413);
    const points = data.map(row => {
        if (!Object.hasOwn(row, x)) invalid();
        const values = series.map(({ key }) => {
            const raw = Object.hasOwn(row, key) ? row[key] : null;
            const value = reportNumber(raw);
            if (raw != null && raw !== '' && value === null) invalid();
            return value;
        });
        return { label: String(scalar(row[x]) ?? ''), values };
    });
    if (!points.some(point => point.values.some(value => value !== null))) invalid();
    return {
        ...position,
        kind: 'chart',
        title,
        chartType: chartSpec?.chartType ?? chart!.type,
        presentation: chartSpec ? 'workspace' : series.length > 1 && chart?.seriesLayout !== 'combined' ? 'separate' : 'combined',
        options: chartSpec?.options ?? chart?.options,
        series: series.map(item => (chartSpec?.metricLabel && chartSpec.groupKey === '__none__' ? chartSpec.metricLabel : (item.label ?? item.key))),
        points,
    };
}

function projectedBlocks(content: WorkDocumentContent, layout: ReportLayout, selection: ReportSnapshotSelection, only?: Set<string>) {
    const prepared = resolvedReport(content);
    const legacySlides = layout === 'slides' && content.layouts?.defaultLayout === 'dashboard' && !content.layouts.slides;
    const view = legacySlides ? 'dashboard' : layout;
    const dashboard = !!content.layouts?.unified || view === 'dashboard';
    const { items, sourceIds } = reportLayoutItems(prepared, view);
    const visible = items.filter(item => visibleReportItem(prepared, view, item.placement));
    const visibleVisuals = new Set(visible.map(item => item.block.visualId));
    const sourceFor = ({ block, placement }: LayoutItem) => {
        const visual = prepared.visuals.find(candidate => candidate.id === block.visualId);
        const bound = dashboard ? placement.binding?.sourceVisualId : undefined;
        if (!visual || (bound && !visibleVisuals.has(bound))) return;
        const source = evidenceSource(prepared, visual, bound);
        if (source) return { visual, source };
    };
    const sources = visible.flatMap(item => {
        const pair = sourceFor(item);
        return pair ? [pair.source] : [];
    });
    const fields = dashboard ? dashboardFilters(prepared, sources) : [];
    const filters = selection.filters ?? defaultFilters(fields);
    const tables = new Map(selection.tables?.map(table => [table.id, table]));
    const charts = new Map(selection.charts?.map(chart => [chart.id, chart.hidden]));
    if (charts.size !== (selection.charts?.length ?? 0) || [...charts.keys()].some(id => !visible.some(item => item.placement.id === id && item.block.kind === 'chart'))) invalid();
    if (tables.size !== (selection.tables?.length ?? 0) || [...tables.keys()].some(id => !visible.some(item => item.placement.id === id && item.block.kind === 'table'))) invalid();
    const parsed = parseReport(editableReport(prepared).body!, prepared.visuals);
    if (!parsed.tree || parsed.diagnostics.length) invalid();
    const nodes = new Map(parsed.tree.children.map((node, index) => [sourceIds[index], node]));
    const citations = new Set(parsed.tree.children.flatMap(node => (node.type === 'definition' && /^dory:/i.test(node.url) ? [node.identifier] : [])));
    const tabs = content.layouts?.dashboardPages;
    const presenting = selection.presentationPageId;
    if (presenting && (!dashboard || layout !== 'slides')) invalid();
    const presented = presenting ? visible.filter(item => (item.placement.pageId ?? tabs?.[0]?.id ?? 'main') === presenting) : visible;
    const pages =
        layout === 'slides'
            ? dashboard
                ? unifiedSlides(presented)
                : reportSlides(visible)
            : dashboard && tabs?.length
              ? tabs.filter(tab => !tab.hidden).map(tab => visible.filter(item => (item.placement.pageId ?? tabs[0].id) === tab.id))
              : [visible];

    const result: Array<{ item: ReportSnapshotItem; block?: ReportSnapshotBlock }> = [];
    for (const [index, page] of pages.entries()) {
        for (const entry of page) {
            const { placement, block } = entry;
            const id = placement.id;
            if (only && !only.has(id)) continue;
            const position = { page: index + 1, width: reportColumns(entry), rowStart: placement.rowStart };
            try {
                let value: ReportSnapshotBlock;
                if (!block.visualId) {
                    const node = nodes.get(id);
                    if (!node) invalid();
                    const text = prose(node, citations, position);
                    if (!text) continue;
                    value = text;
                } else {
                    if (selection.unavailableIds?.includes(id)) invalid();
                    const pair = sourceFor(entry);
                    if (!pair) invalid();
                    let { visual, source } = pair;
                    if (dashboard) {
                        if (filters.some(filter => !fields.some(field => field.id === filter.column))) invalid();
                        const config = fields.filter(field => !field.pageId || field.pageId === (placement.pageId ?? tabs?.[0]?.id ?? 'main'));
                        const active = filters.filter(filter => config.some(field => field.id === filter.column));
                        const projection = projectDashboardVisual(visual, source, placement.binding, config, active);
                        if (projection.unaffected || (projection.status !== 'original' && projection.status !== 'filtered')) invalid();
                        visual = projection.visual;
                        source = projection.source;
                    }
                    const title = visual.title;
                    if (visual.type === 'metric') {
                        const metric = visual.metric;
                        if (!metric || !completeRows(source)) invalid();
                        for (const cell of [metric, ...(metric.items ?? []), ...(metric.comparison ? [metric.comparison] : [])]) {
                            const row = source.rows[cell.rowIndex];
                            if (!row || !Object.hasOwn(row, cell.column)) invalid();
                            scalar(row[cell.column]);
                        }
                        value = { ...position, kind: 'metric', title, items: reportMetrics(visual, source) };
                    } else if (visual.type === 'chart') value = projectChart(visual, source, position, charts.get(id));
                    else value = { ...position, kind: 'table', title, ...projectTable(prepared, source, tables.get(id)) };
                }
                const title = value.kind === 'text' ? value.text.slice(0, 120) || '―' : value.title || (value.kind === 'table' ? value.columns.join(' · ').slice(0, 120) : '');
                const size = value.kind === 'table' ? { rows: value.rows.length, columns: value.columns.length } : {};
                result.push({ item: { id, title, kind: value.kind, ...size }, block: value });
            } catch (error) {
                result.push({
                    item: {
                        id,
                        kind: block.kind === 'table' || block.kind === 'metric' || block.kind === 'chart' ? block.kind : 'text',
                        title: block.title,
                        blocked: true,
                        tooLarge: error instanceof DatabaseError && error.code === 413,
                    },
                });
            }
        }
    }
    return result;
}

export function snapshotItems(content: WorkDocumentContent, layout: ReportLayout, selection: ReportSnapshotSelection, locale: Locale = 'en'): ReportSnapshotItem[] {
    try {
        return projectedBlocks(content, layout, selection).map(({ item, block }) => {
            if (!block) return item;
            // Attribute a single oversized table or SVG before sending a preview request.
            // The server still measures the exact document including its title and all selected blocks.
            try {
                renderReportSnapshot({ schemaVersion: 1, title: 'x', version: 1, locale, layout, blocks: [block] });
                return item;
            } catch (error) {
                return { ...item, blocked: true, tooLarge: error instanceof DatabaseError && error.code === 413 };
            }
        });
    } catch {
        return [];
    }
}

export function buildReportSnapshot(content: WorkDocumentContent, { title, version, layout, locale, selection }: Options): ReportShareSnapshotV1 {
    const parsed = snapshotSelectionSchema.safeParse(selection);
    if (!parsed.success) invalid();
    const selected = parsed.data.itemIds ? new Set(parsed.data.itemIds) : undefined;
    let blocks: ReportSnapshotBlock[];
    try {
        blocks = projectedBlocks(content, layout, parsed.data, selected).map(entry => entry.block ?? invalid());
    } catch {
        invalid();
    }
    if (!blocks.length || (selected && selected.size !== blocks.length)) invalid();
    if (blocks.length > 50) throw new DatabaseError('Select at most 50 items.', 413);
    const snapshot = reportSnapshotSchema.safeParse({ schemaVersion: 1, title, version, layout, locale, blocks });
    if (!snapshot.success) invalid();
    return snapshot.data;
}

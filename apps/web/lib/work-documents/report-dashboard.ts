import { aggregateCoverage } from './report-coverage';
import type {
    DashboardBinding,
    DashboardFilter,
    DashboardMetric,
    DashboardPage,
    ReportPlacement,
    WorkDocumentContent,
    WorkEvidence,
    WorkVisual,
} from '@dory/shared/types/work-document';
import { z } from 'zod';

import { completeRows, dimensions, type ReportFilter } from './report-explore';
import { reportNumber } from './format';

const name = z.string().trim().min(1).max(128);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
const values = z.array(name).max(100);
export const selectedFilterSchema = z
    .object({ column: name, values, from: z.iso.date().optional(), through: z.iso.date().optional() })
    .strict()
    .refine(item => !item.from || !item.through || item.from <= item.through);
export const dashboardPagesSchema = z
    .array(z.object({ id, label: name, hidden: z.boolean().optional() }).strict())
    .min(1)
    .max(20)
    .refine(pages => pages.some(page => !page.hidden) && new Set(pages.map(page => page.id)).size === pages.length);
export const dashboardFiltersSchema = z
    .array(
        z
            .object({
                id,
                label: name,
                column: name,
                kind: z.enum(['category', 'date']),
                pageId: id.optional(),
                allowed: values.optional(),
                defaults: values.optional(),
                from: z.iso.date().optional(),
                through: z.iso.date().optional(),
                parentId: id.optional(),
            })
            .strict(),
    )
    .max(20)
    .refine(
        filters =>
            new Set(filters.map(item => item.id)).size === filters.length &&
            filters.every((item, index) => {
                if (item.kind === 'date' && (item.defaults?.length || item.allowed?.length || (item.from && item.through && item.from > item.through))) return false;
                if (item.kind === 'category' && (item.from || item.through || (item.allowed?.length && item.defaults?.some(v => !item.allowed!.includes(v))))) return false;
                return !item.parentId || filters.slice(0, index).some(parent => parent.id === item.parentId && (!parent.pageId || parent.pageId === item.pageId));
            }),
    );
export const dashboardBindingSchema = z
    .object({
        grain: name.optional(),
        filters: z
            .array(z.object({ filterId: id, column: name }).strict())
            .max(20)
            .optional(),
        sourceVisualId: id.optional(),
        metric: z
            .object({ mode: z.enum(['count', 'sum', 'ratio', 'margin']), numerator: name, denominator: name.optional() })
            .strict()
            .refine(metric => !['ratio', 'margin'].includes(metric.mode) || !!metric.denominator)
            .optional(),
        drill: z
            .object({
                columns: z
                    .array(name)
                    .min(1)
                    .max(5)
                    .refine(items => new Set(items).size === items.length),
                detailVisualId: id.optional(),
            })
            .strict()
            .optional(),
    })
    .strict();

export function matchingRows(source: WorkEvidence, filters: ReportFilter[]): Record<string, unknown>[] | null {
    if (!completeRows(source) || filters.some(item => !source.columns.includes(item.column))) return null;
    return source.rows.filter(row =>
        filters.every(({ column, values, from, through }) => {
            if (!Object.hasOwn(row, column) || row[column] == null) return false;
            const value = String(row[column]);
            if (values.length && !values.includes(value)) return false;
            if (!from && !through) return true;
            const date = value.slice(0, 10);
            return /^\d{4}-\d{2}-\d{2}$/.test(date) && (!from || date >= from) && (!through || date <= through);
        }),
    );
}

export function aggregateDashboardMetric(source: WorkEvidence, metric: DashboardMetric): number | null {
    if (!completeRows(source) || !source.rows.length) return null;
    if (metric.mode === 'count') return source.rows.length;
    function sum(column: string) {
        if (!source.columns.includes(column)) return null;
        let total = 0;
        for (const row of source.rows) {
            const value = Object.hasOwn(row, column) ? reportNumber(row[column]) : null;
            if (value === null) return null;
            total += value;
        }
        return Number.isFinite(total) ? total : null;
    }
    const n = sum(metric.numerator);
    if (n === null || metric.mode === 'sum') return n;
    const d = sum(metric.denominator ?? '');
    if (d === null) return null;
    const calculated = metric.mode === 'margin' ? (n - d) / n : n / d;
    return Number.isFinite(calculated) ? calculated : null;
}

export function dashboardPages(content: WorkDocumentContent, overview: string): DashboardPage[] {
    return content.layouts?.dashboardPages ?? [{ id: 'main', label: overview }];
}
export function visiblePage(content: WorkDocumentContent, placement: ReportPlacement) {
    const pages = content.layouts?.dashboardPages;
    if (!pages?.length) return !placement.pageId;
    return pages.some(page => !page.hidden && page.id === (placement.pageId ?? pages[0].id));
}
export function dashboardFilters(content: WorkDocumentContent, sources: WorkEvidence[]): DashboardFilter[] {
    if (content.layouts?.dashboardFilters) return content.layouts.dashboardFilters;
    // Loading a previously truncated result may introduce another dimension before a selected one.
    const columns = [...new Set(sources.flatMap(source => source.columns))];
    return dimensions(sources).map(({ column, date }) => ({ id: 'auto_' + columns.indexOf(column), label: column, column, kind: date ? 'date' : 'category' }));
}
export function defaultFilters(filters: DashboardFilter[]) {
    return filters.flatMap(item =>
        item.defaults?.length || item.from || item.through ? [{ column: item.id, values: item.defaults ?? [], from: item.from, through: item.through }] : [],
    );
}
export function mappedFilters(source: WorkEvidence, config: DashboardFilter[], active: ReportFilter[], binding?: DashboardBinding) {
    const mapped: ReportFilter[] = [];
    for (const input of active) {
        const definition = config.find(item => item.id === input.column);
        if (!definition) continue;
        const alias = binding?.filters?.find(item => item.filterId === definition.id);
        if (!alias && (binding?.filters || !source.columns.includes(definition.column))) continue;
        mapped.push({ ...input, column: alias?.column ?? definition.column });
    }
    return mapped;
}
/** A chart and its authorized detail source can name the same dimension differently. */
export function matchesDrillDimension(
    config: DashboardFilter[],
    chart: { source: WorkEvidence; column?: string; binding?: DashboardBinding },
    detail: { source: WorkEvidence; column?: string; binding?: DashboardBinding },
) {
    if (!chart.column || !detail.column) return false;
    if (chart.column === detail.column) return true;
    return config.some(field => {
        const key = [{ column: field.id, values: [] }];
        return (
            mappedFilters(chart.source, [field], key, chart.binding)[0]?.column === chart.column &&
            mappedFilters(detail.source, [field], key, detail.binding)[0]?.column === detail.column
        );
    });
}

/** A single selected date is still a date range even when it is no longer a filter candidate. */
export function dashboardDateRange(source: WorkEvidence, filtered: boolean) {
    if (completeRows(source) && source.rows.length) {
        // A coverage query returns a pair of endpoints in a single aggregate
        // row. Treating the first date column as a time series drops its end.
        if (source.rows.length === 1) {
            const bounds = aggregateCoverage(source.rows[0], source.columns);
            if (bounds) return bounds.start === bounds.end ? [bounds.start] : [bounds.start, bounds.end];
        }
        for (const column of source.columns) {
            let from = '',
                through = '';
            for (const row of source.rows) {
                const value = row[column];
                if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|T| )/.test(value)) {
                    from = '';
                    break;
                }
                const date = value.slice(0, 10);
                if (!from || date < from) from = date;
                if (date > through) through = date;
            }
            if (from) return from === through ? [from] : [from, through];
        }
    }
    return filtered ? [] : [source.dataRange?.from, source.dataRange?.through].filter(Boolean);
}
export function dashboardOptions(
    filter: DashboardFilter,
    config: DashboardFilter[],
    active: ReportFilter[],
    bindings: Array<{ source: WorkEvidence; binding?: DashboardBinding }>,
) {
    const result = new Set<string>();
    const parents = active.filter(item => item.column === filter.parentId);
    for (const { source, binding } of bindings) {
        const [target] = mappedFilters(source, config, [{ column: filter.id, values: [] }], binding);
        if (!target) continue;
        const applied = mappedFilters(source, config, parents, binding);
        if (applied.length !== parents.length) continue;
        const rows = matchingRows(source, applied);
        if (!rows) {
            // Authored enum values remain usable for a partial snapshot. Never infer options
            // from a preview or claim that a child matches a selected parent without data.
            if (!parents.length && source.columns.includes(target.column)) for (const value of filter.allowed ?? []) result.add(value);
            continue;
        }
        for (const row of rows) {
            const value = row[target.column];
            if (value == null || typeof value === 'object') continue;
            const label = String(value);
            if (label.length <= 128 && label.trim() && (!filter.allowed?.length || filter.allowed.includes(label))) result.add(label);
            if (result.size >= 100) break;
        }
    }
    return [...result].sort();
}

type ProjectionStatus = 'original' | 'filtered' | 'partial' | 'unbound' | 'missing' | 'empty';
export type ProjectedVisual = { visual: WorkVisual; source: WorkEvidence; status: ProjectionStatus; unaffected: boolean };
export function projectDashboardVisual(
    visual: WorkVisual,
    source: WorkEvidence,
    binding: DashboardBinding | undefined,
    config: DashboardFilter[],
    active: ReportFilter[],
    narrowedByQuery = false,
): ProjectedVisual {
    const filters = mappedFilters(source, config, active, binding);
    const original = (status: ProjectionStatus): ProjectedVisual => ({ visual, source, status, unaffected: filters.length < active.length });
    if (!active.length && !binding?.metric) return original('original');
    if (visual.chartSpec || (visual.type === 'metric' && !binding?.metric) || (active.length && !filters.length && !binding?.metric)) return original('unbound');
    if (filters.some(filter => !source.columns.includes(filter.column))) return original('missing');
    const rows = matchingRows(source, filters);
    if (!rows) return original('partial');
    if (!rows.length) return original('empty');
    const projected = { ...source, rows, rowCount: rows.length };
    if (visual.type === 'metric' && visual.metric && binding?.metric) {
        if (!narrowedByQuery && source.rows.length === 1 && filters.length) return original('missing');
        const value = aggregateDashboardMetric(projected, binding.metric);
        if (value === null) return original('missing');
        const key = visual.metric.column;
        const metric = { ...visual.metric, rowIndex: 0, items: undefined, comparison: undefined };
        const ratio = binding.metric.mode === 'margin' || binding.metric.mode === 'ratio';
        return {
            ...original('filtered'),
            visual: { ...visual, metric },
            source: { ...projected, rows: [{ [key]: ratio && metric.format === 'percent' && metric.percentScale === 'whole' ? value * 100 : value }], rowCount: 1, columns: [key] },
        };
    }
    return { ...original('filtered'), source: projected };
}

export function evidenceSource(content: WorkDocumentContent, visual: WorkVisual, sourceVisualId?: string) {
    const bound = sourceVisualId ? content.visuals.find(item => item.id === sourceVisualId) : visual;
    return bound && content.evidence.find(item => item.artifactId === bound.evidenceId);
}

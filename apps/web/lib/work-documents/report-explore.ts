import type { WorkEvidence, WorkVisual } from '@dory/shared/types/work-document';

import { reportNumber } from './format';

export type ReportFilter = { column: string; values: string[]; from?: string; through?: string };
export type Scenario = { revenue: string; cost: string; costType: 'cost' | 'profit' };

export function completeRows(source: WorkEvidence) {
    return !source.truncated && source.rowCount !== null && source.rowCount === source.rows.length;
}

const day = /^\d{4}-\d{2}-\d{2}(?:$|T| )/;
export function dimensions(sources: WorkEvidence[]) {
    const columns = new Map<string, Set<string>>();
    const blocked = new Set<string>();
    for (const source of sources) {
        if (!completeRows(source)) continue;
        for (const column of source.columns) {
            if (blocked.has(column)) continue;
            const values = columns.get(column) ?? new Set<string>();
            for (const row of source.rows) {
                const value = row[column];
                if (value == null) continue;
                if (typeof value !== 'string' || value.length > 100 || reportNumber(value) !== null || values.size > 1000) {
                    blocked.add(column);
                    break;
                }
                if (value.trim()) values.add(value);
            }
            columns.set(column, values);
        }
    }
    return [...columns]
        .flatMap(([column, set]) => {
            if (blocked.has(column) || set.size < 2) return [];
            const values = [...set].sort();
            const date = values.every(v => day.test(v));
            return !date && values.length > 100 ? [] : [{ column, values, date }];
        })
        .slice(0, 20);
}

export function filterSnapshot(source: WorkEvidence, visual: WorkVisual, filters: ReportFilter[]) {
    const active = filters.filter(filter => filter.values.length || filter.from || filter.through);
    if (!active.length) return { source, status: 'original' as const };
    // Never reinterpret a metric's fixed row index or a materialized SQL chart as a fresh aggregate.
    if (visual.type === 'metric' || visual.chartSpec || active.some(filter => !source.columns.includes(filter.column))) return { source, status: 'unbound' as const };
    if (!completeRows(source)) return { source, status: 'partial' as const };
    const rows = source.rows.filter(row =>
        active.every(filter => {
            const value = row[filter.column];
            if (typeof value !== 'string') return false;
            if (filter.values.length) return filter.values.includes(value);
            const date = value.slice(0, 10);
            return day.test(value) && (!filter.from || date >= filter.from) && (!filter.through || date <= filter.through);
        }),
    );
    return { source: { ...source, rows, rowCount: rows.length }, status: 'filtered' as const };
}

export function numericColumns(source: WorkEvidence) {
    return completeRows(source) && source.rows.length ? source.columns.filter(column => source.rows.every(row => reportNumber(row[column]) !== null)) : [];
}

/** Explicit additive columns only. Keep input precision until the final display step. */
export function simulateMargin(source: WorkEvidence, config: Scenario, priceChange: number, costChange: number) {
    if (!completeRows(source) || !source.rows.length || !source.columns.includes(config.revenue) || !source.columns.includes(config.cost) || config.revenue === config.cost)
        return null;
    if ([priceChange, costChange].some(n => !Number.isFinite(n) || Math.abs(n) > 50)) return null;
    let revenue = 0,
        cost = 0;
    for (const row of source.rows) {
        const sales = reportNumber(row[config.revenue]),
            other = reportNumber(row[config.cost]);
        if (sales === null || other === null) return null;
        revenue += sales;
        cost += config.costType === 'profit' ? sales - other : other;
    }
    if (revenue <= 0 || cost < 0) return null;
    const actual = (revenue - cost) / revenue;
    const simulatedRevenue = revenue * (1 + priceChange / 100);
    const profit = simulatedRevenue - cost * (1 + costChange / 100);
    const margin = profit / simulatedRevenue;
    if (![revenue, actual, simulatedRevenue, profit, margin].every(Number.isFinite)) return null;
    return { actual, simulatedRevenue, profit, margin };
}

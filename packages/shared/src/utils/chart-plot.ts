import type { ChartResultPart } from '../types/chat-chart';
import { chartAxis, chartNumber, chartRows, chartSeries } from './chat-chart';

export function histogramPlot(rows: Record<string, unknown>[], x: string, countLabel: string) {
    const values = rows.flatMap(row => {
        const value = chartNumber(row[x]);
        return value === null ? [] : [value];
    });
    const min = values.reduce((left, right) => Math.min(left, right), Infinity);
    const max = values.reduce((left, right) => Math.max(left, right), -Infinity);
    const width = (max - min) / 20;
    const bins = Array.from({ length: 20 }, () => ({ count: 0, from: Infinity, to: -Infinity }));
    for (const value of values) {
        const index = width ? Math.min(19, Math.floor((value - min) / width)) : 0;
        const bin = bins[index];
        bin.count++;
        bin.from = Math.min(bin.from, value);
        bin.to = Math.max(bin.to, value);
    }
    const data = bins.flatMap(({ count, from, to }, i) => {
        if (!count) return [];
        const start = min + i * width;
        const end = i === 19 ? max : min + (i + 1) * width;
        const xLabel = width ? `${Number(start.toPrecision(8))} – ${Number(end.toPrecision(8))}` : String(min);
        const filter = { col: x, kind: 'range' as const, from: String(from), to: String(to), valueType: 'number' as const, label: xLabel };
        return [{ xLabel, __value__: count, __xFilter: filter, __xBrushFilter: filter }];
    });
    return { data, series: [{ key: '__value__', label: countLabel }] };
}

/** Convert raw chart evidence to canvas series without changing source rows or field names. */
export function chartPlot(result: ChartResultPart, countLabel: string) {
    const x = chartAxis(result) ?? '';
    if (result.chartType === 'histogram') return histogramPlot(result.data, x, countLabel);
    const rows = chartRows(result);
    const metrics = chartSeries(result);
    if (result.chartType === 'heatmap') {
        const group = result.groupKey;
        if (!group || !metrics[0]) return { data: [], series: [] };
        const groups = new Map<string, string>();
        const matrix = new Map<string, Record<string, unknown>>();
        for (const row of rows) {
            const label = String(row[group] ?? '');
            const key = groups.get(label) ?? `group_${groups.size}`;
            groups.set(label, key);
            const xLabel = String(row[x] ?? '');
            const entry = matrix.get(xLabel) ?? { xLabel };
            entry[key] = row[metrics[0].key];
            matrix.set(xLabel, entry);
        }
        return { data: [...matrix.values()], series: [...groups].map(([label, key]) => ({ key, label })) };
    }
    const series = metrics.map((metric, i) => ({ key: `metric_${i}`, label: metric.label ?? metric.key }));
    const points = result.chartType === 'scatter' ? rows.filter(row => chartNumber(row[x]) !== null && metrics[0] && chartNumber(row[metrics[0].key]) !== null) : rows;
    const data = points.map(row => ({
        xLabel: row[x],
        ...Object.fromEntries(metrics.map((metric, i) => [series[i].key, row[metric.key]])),
    }));
    return { data, series };
}

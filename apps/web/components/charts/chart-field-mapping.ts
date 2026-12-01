import type { ChartPresentation, ChartType } from '@dory/shared/types/chat-chart';
import { chartAxis, chartSeries } from '@dory/shared/utils/chat-chart';

export type ChartFieldChoice<Key extends string = string> = { key: Key; label: string; column?: string };
export const choices = (keys: readonly string[]) => keys.map(key => ({ key, label: key }));
export const multiSeries = (type: ChartType) => type === 'bar' || type === 'line' || type === 'area';

export function chartFieldMapping(
    initial: ChartPresentation,
    draft: ChartPresentation,
    columns: string[],
    numericColumns: string[],
    aggregateMetrics: ChartFieldChoice[] | undefined,
    onChange: (next: ChartPresentation) => void,
) {
    const type = draft.chartType;
    const axis = chartAxis(draft);
    const series = chartSeries(draft);
    function fields(chartType: ChartType) {
        if (chartType !== 'scatter' && chartType !== 'histogram') return columns;
        // Retained workspace charts may already use a categorical bucket or scatter axis.
        if (aggregateMetrics && chartType === initial.chartType && initial.xKey && columns.includes(initial.xKey) && !numericColumns.includes(initial.xKey))
            return [initial.xKey, ...numericColumns];
        return numericColumns;
    }
    function metrics(chartType: ChartType, x?: string, group?: string) {
        if (aggregateMetrics && chartType === 'scatter') {
            const points = numericColumns.flatMap(column => {
                const metric = aggregateMetrics.find(item => item.column === column && item.key === draft.yKeys?.[0]?.key) ?? aggregateMetrics.find(item => item.column === column);
                return metric ? [{ key: metric.key, label: column }] : [];
            });
            const original = initial.chartType === 'scatter' && aggregateMetrics.find(metric => metric.key === initial.yKeys?.[0]?.key);
            return original && !points.some(metric => metric.key === original.key) ? [original, ...points] : points;
        }
        if (aggregateMetrics) return aggregateMetrics;
        return choices(numericColumns.filter(key => key !== x && (chartType !== 'heatmap' || key !== group)));
    }
    const metricChoices = metrics(type, axis, draft.groupKey);
    function mapFields(chartType: ChartType, x: string | undefined, group: string | undefined, selected = series) {
        const validMetrics = metrics(chartType, x, group);
        const available = selected.filter(item => validMetrics.some(metric => metric.key === item.key));
        if (!available.length && validMetrics[0]) available.push({ key: validMetrics[0].key });
        const next = chartType === 'histogram' ? [] : multiSeries(chartType) && !aggregateMetrics ? available : available.slice(0, 1);
        onChange({
            ...draft,
            chartType,
            xKey: x,
            groupKey: group,
            yKeys: next.length ? next : undefined,
            categoryKey: chartType === 'pie' ? x : undefined,
            valueKey: chartType === 'pie' ? next[0]?.key : undefined,
        });
    }
    function changeAxes(chartType: ChartType, x?: string) {
        const available = fields(chartType);
        const nextX = x && available.includes(x) ? x : available[0];
        const groupChoices = columns.filter(key => key !== nextX);
        const previousGroup = groupChoices.find(key => key === draft.groupKey);
        const group =
            chartType === 'heatmap'
                ? (previousGroup ?? groupChoices.find(key => !numericColumns.includes(key)) ?? groupChoices[0])
                : aggregateMetrics && multiSeries(chartType)
                  ? previousGroup
                  : undefined;
        mapFields(chartType, nextX, group);
    }
    return { fields, metricChoices, mapFields, changeAxes };
}

export const CHART_TYPES = ['bar', 'line', 'area', 'pie', 'scatter', 'histogram', 'heatmap'] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export const CHART_PALETTES = ['blue', 'emerald', 'amber', 'rose', 'violet', 'slate'] as const;
export type ChartPalette = (typeof CHART_PALETTES)[number];

/** Presentation only. Query rows and provenance are never editable. */
export type ChartValueFormat = { scale?: number; precision?: number; prefix?: string; suffix?: string };
export type ChartSeries = { key: string; label?: string; color?: string };
export type ChartOptions = {
    colorPreset?: ChartPalette;
    stacked?: boolean;
    xKeyType?: 'time' | 'category' | 'number';
    sortBy?: 'x' | 'value';
    sortDirection?: 'asc' | 'desc' | 'none';
    xAxisLabel?: string;
    yAxisLabel?: string;
    valueFormat?: ChartValueFormat;
};
export type ChartPresentation = {
    chartType: ChartType;
    groupKey?: string;
    title?: string;
    description?: string;
    xKey?: string;
    yKeys?: ChartSeries[];
    categoryKey?: string;
    valueKey?: string;
    options?: ChartOptions;
};
export type ChartResultPart = ChartPresentation & {
    type: 'chart';
    data: Record<string, unknown>[];
    source?: {
        pluginSource?: import('./plugin-result').PluginResultSource;
        toolCallId?: string;
        artifactId?: string;
        rowCount?: number;
        truncated?: boolean;
        columns?: string[];
        sql?: string;
        database?: string;
    };
    dataState?: 'ready' | 'empty' | 'missing' | 'invalid-fields' | 'incomplete' | 'duplicate-x';
};
export type ChartOverride = { version: number; presentation: ChartPresentation | null; snapshot?: Pick<ChartResultPart, 'data' | 'source'> };
export type ChatChartUpdate = {
    sessionId: string;
    messageId: string;
    toolCallId: string;
    expectedVersion: number;
    snapshot?: ChartOverride['snapshot'];
    presentation: ChartPresentation | null;
};

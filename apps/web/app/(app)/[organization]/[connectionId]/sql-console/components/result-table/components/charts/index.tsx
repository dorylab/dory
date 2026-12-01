'use client';

import React, { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import type { ChartPresentation } from '@dory/shared/types/chat-chart';
import { chartRows, chartNumber } from '@dory/shared/utils/chat-chart';
import { histogramPlot } from '@dory/shared/utils/chart-plot';
import { useTheme } from 'next-themes';

import {
    aggregateAutoChart,
    analyzeResultAutoChartColumns,
    buildResultAutoChartMetricOptions,
    suggestResultChartState,
    getAutoChartEmptyReason,
    getResultAutoChartColumnNames,
    getResultAutoChartColumnType,
    type ResultAutoChartFilterSpec,
} from '@dory/analysis/core/result-chart-profile';
import type { ResultSetStatsV1 } from '@/lib/client/type';
import { cn } from '@/registry/new-york-v4/lib/utils';
import { type ChartConfig } from '@/registry/new-york-v4/ui/chart';

import { buildEqualsFilterFromCell } from '../../vtable/filter';
import { type ColumnFilter } from '../../vtable/type';
import { localizeChartMetric, chartEmptyMessage } from '@/components/charts/result-chart-labels';
import { ChartQuickControls } from './chart-quick-controls';
import { ChartView } from './chart-view';
import { type AggregatedChartData, ALL_SERIES_KEY, CHART_COLOR_PRESETS, type ChartRow, type ChartState, NONE_VALUE } from '@/components/charts/chart-shared';

type ChartsProps = {
    rows: ChartRow[];
    columnsRaw?: unknown;
    resultStats?: ResultSetStatsV1 | null;
    remoteSource?: {
        cacheKey: string;
        readChart: (state: ChartState & { timeAxis?: boolean }, signal?: AbortSignal) => Promise<AggregatedChartData>;
    } | null;
    className?: string;
    onApplyFilters?: (filters: ColumnFilter[], options?: { append?: boolean }) => void;
    onResetState?: () => void;
    stateKey?: string;
    initialState?: Partial<ChartState>;
    defaultTitle?: string;
    quickEdit?: boolean;
    onStateChange?: (state: ChartState) => void;
    onCommitState?: (state: ChartState) => void;
    stateSyncEnabled?: boolean;
    presentationOnly?: boolean;
    truncated?: boolean;
    onSaveArtifact?: (state: ChartState) => void;
    saveArtifactLabel?: string;
    saveArtifactPending?: boolean;
    saveArtifactDisabled?: boolean;
    saveArtifactPlacement?: 'menu' | 'inline';
};

type ChartApplyMode = {
    append?: boolean;
};

const ChartEditorDialog = dynamic(() => import('@/components/charts/chart-editor-dialog').then(module => module.ChartEditorDialog));

function fromPresentation(draft: ChartPresentation): ChartState {
    const { colorPreset, ...options } = draft.options ?? {};
    return {
        chartType: draft.chartType,
        xKey: draft.xKey ?? '',
        yKey: draft.chartType === 'histogram' ? 'count' : (draft.yKeys?.[0]?.key ?? 'count'),
        groupKey: draft.groupKey ?? NONE_VALUE,
        title: draft.title,
        description: draft.description,
        metricLabel: draft.yKeys?.[0]?.label,
        chartColorPreset: colorPreset ?? 'blue',
        options: Object.keys(options).length ? options : undefined,
    };
}

export function Charts(props: ChartsProps) {
    return <WorkspaceChartView key={props.stateKey} {...props} />;
}

function WorkspaceChartView(props: ChartsProps) {
    const {
        rows,
        columnsRaw,
        resultStats,
        remoteSource,
        className,
        onApplyFilters,
        onResetState,
        initialState,
        onStateChange,
        stateSyncEnabled = true,
        presentationOnly = false,
        onSaveArtifact,
        saveArtifactLabel,
        saveArtifactPending,
        saveArtifactDisabled,
        saveArtifactPlacement,
    } = props;
    const t = useTranslations('DoryUI.ChartResult');
    const [editing, setEditing] = useState(false);
    const [committed, setCommitted] = useState(initialState);
    const [timelineSliderEnabled, setTimelineSliderEnabled] = useState(false);
    const { resolvedTheme } = useTheme();
    const autoChartProfile = useMemo(() => {
        const stored = resultStats?.autoChartProfile?.columnProfiles.length ? resultStats.autoChartProfile : null;
        const columnNames = stored?.columnNames ?? getResultAutoChartColumnNames(columnsRaw, rows);
        // Use a bounded sample for choosing axes. The plot aggregates all matching rows.
        const sampleSize = 256;
        const sample = rows.length <= sampleSize ? rows : Array.from({ length: sampleSize }, (_, i) => rows[Math.round((i * (rows.length - 1)) / (sampleSize - 1))]);
        const columnProfiles = stored?.columnProfiles ?? analyzeResultAutoChartColumns(columnNames, sample, columnsRaw);
        return {
            columnNames,
            columnProfiles,
            metricOptions: stored?.metricOptions ?? buildResultAutoChartMetricOptions(columnProfiles),
            chartState: suggestResultChartState(columnProfiles, resultStats),
        };
    }, [columnsRaw, resultStats, rows]);
    const { columnNames, chartState: suggestedState } = autoChartProfile;
    const selected = presentationOnly ? initialState : committed;
    const metricOptions = useMemo(() => autoChartProfile.metricOptions.map(metric => localizeChartMetric(metric, t)), [autoChartProfile.metricOptions, t]);
    const chartType = selected?.chartType ?? suggestedState.chartType;
    const effectiveXKey = selected?.xKey && columnNames.includes(selected.xKey) ? selected.xKey : suggestedState.xKey;
    const selectedMetric = metricOptions.find(option => option.key === (selected?.yKey ?? suggestedState.yKey)) ?? metricOptions[0];
    const effectiveYKey = selectedMetric?.key ?? suggestedState.yKey;
    const group = selected?.groupKey ?? suggestedState.groupKey;
    const effectiveGroupKey = columnNames.includes(group) ? group : NONE_VALUE;
    const chartColorPreset = selected?.chartColorPreset ?? 'blue';
    const chartState = useMemo<ChartState>(
        () => ({
            chartType,
            xKey: effectiveXKey,
            yKey: effectiveYKey,
            groupKey: effectiveGroupKey,
            chartColorPreset,
            title: selected?.title,
            description: selected?.description,
            metricLabel: selected?.metricLabel,
            options: selected?.options,
        }),
        [chartType, effectiveXKey, effectiveYKey, effectiveGroupKey, chartColorPreset, selected?.title, selected?.description, selected?.metricLabel, selected?.options],
    );

    useEffect(() => {
        if (!presentationOnly && stateSyncEnabled && columnNames.length) onStateChange?.(chartState);
    }, [presentationOnly, stateSyncEnabled, columnNames.length, onStateChange, chartState]);

    const chartStateIsAuto =
        chartType === suggestedState.chartType &&
        effectiveXKey === suggestedState.xKey &&
        effectiveYKey === suggestedState.yKey &&
        effectiveGroupKey === suggestedState.groupKey &&
        !chartState.options &&
        !chartState.metricLabel &&
        !chartState.title &&
        !chartState.description &&
        chartColorPreset === 'blue';
    const mapping = useMemo(
        () => ({ chartType, xKey: effectiveXKey, yKey: effectiveYKey, groupKey: effectiveGroupKey }),
        [chartType, effectiveXKey, effectiveYKey, effectiveGroupKey],
    );
    const xKind = autoChartProfile.columnProfiles.find(column => column.name === effectiveXKey)?.kind;
    const timeAxis = chartState.options?.xKeyType ? chartState.options.xKeyType === 'time' : xKind === 'date' || undefined;
    const remoteEnabled = Boolean(remoteSource && effectiveXKey && selectedMetric);
    const remote = useQuery({
        queryKey: ['result-chart-plot', remoteSource?.cacheKey, mapping, timeAxis],
        enabled: remoteEnabled,
        queryFn: ({ signal }) => remoteSource!.readChart({ ...mapping, timeAxis }, signal),
        staleTime: Infinity,
        retry: false,
    });
    const numericX = xKind === 'numeric';
    const aggregated = useMemo<AggregatedChartData>(() => {
        let plot: AggregatedChartData;
        if (remoteSource) plot = remote.data ?? { data: [], series: [] };
        else if (!effectiveXKey || !selectedMetric) return { data: [], series: [] };
        else if (chartType === 'histogram' && numericX)
            plot = histogramPlot(
                rows.map(row => row.rowData),
                effectiveXKey,
                t('Count'),
            );
        else if (chartType === 'scatter' && numericX && selectedMetric.column) {
            const col = selectedMetric.column;
            const data: AggregatedChartData['data'] = [];
            for (const { rowData } of rows) {
                const x = chartNumber(rowData[effectiveXKey]);
                const y = chartNumber(rowData[col]);
                if (x === null || y === null) continue;
                data.push({ xLabel: x, [ALL_SERIES_KEY]: y, __xFilter: { col: effectiveXKey, kind: 'exact', raw: rowData[effectiveXKey] } });
                if (data.length === 1000) break;
            }
            plot = { series: [{ key: ALL_SERIES_KEY, label: col }], data, bucketHint: data.length === 1000 ? 'Limited to first 1,000 points' : null };
        } else plot = aggregateAutoChart({ rows, profile: autoChartProfile, overrides: mapping });
        const options = chartState.options;
        if ((chartType === 'bar' || chartType === 'line' || chartType === 'area' || chartType === 'pie') && (options?.sortBy || options?.xKeyType)) {
            return { ...plot, data: chartRows({ type: 'chart', chartType, xKey: 'xLabel', yKeys: plot.series, data: plot.data, options }, false) };
        }
        return plot;
    }, [remoteSource, remote.data, effectiveXKey, selectedMetric, chartType, rows, t, autoChartProfile, mapping, chartState.options, numericX]);
    const activeColorPreset = useMemo(() => CHART_COLOR_PRESETS.find(preset => preset.value === chartColorPreset) ?? CHART_COLOR_PRESETS[0], [chartColorPreset]);
    const chartColors = useMemo(() => {
        const isDark = resolvedTheme === 'dark';
        return isDark ? activeColorPreset.colors.dark : activeColorPreset.colors.light;
    }, [activeColorPreset, resolvedTheme]);

    const effectiveYLabel =
        chartType === 'histogram' ? t('Count') : chartType === 'scatter' && numericX && selectedMetric?.column ? selectedMetric.column : (selectedMetric?.label ?? effectiveYKey);
    const chartConfig = useMemo<ChartConfig>(() => {
        const config: ChartConfig = {};

        aggregated.series.forEach((series, index) => {
            config[series.key] = {
                label: effectiveGroupKey === NONE_VALUE && chartState.metricLabel ? chartState.metricLabel : series.key === ALL_SERIES_KEY ? effectiveYLabel : series.label,
                color: chartColors[index % chartColors.length],
            };
        });

        return config;
    }, [aggregated.series, chartColors, effectiveYLabel, effectiveGroupKey, chartState.metricLabel]);

    const handleChartFilter = (filters: ResultAutoChartFilterSpec[], mode?: ChartApplyMode) => {
        if (!onApplyFilters) {
            return;
        }

        const nextFilters: ColumnFilter[] = [];
        for (const filter of filters) {
            if (filter.kind === 'exact') {
                nextFilters.push(
                    buildEqualsFilterFromCell({
                        colName: filter.col,
                        colType: getResultAutoChartColumnType(columnsRaw, filter.col),
                        raw: filter.raw,
                    }),
                );
                continue;
            }

            nextFilters.push({
                col: filter.col,
                kind: 'range',
                op: 'range',
                value: filter.from,
                valueTo: filter.to,
                rangeValueType: filter.valueType,
                label: filter.label,
                caseSensitive: false,
            });
        }

        if (nextFilters.length > 0) {
            onApplyFilters(nextFilters, mode);
        }
    };

    const hasRenderableData = aggregated.data.length > 0 && aggregated.series.length > 0;
    const emptyMessage = getAutoChartEmptyReason({
        columnNames,
        effectiveXKey,
        hasRenderableData,
        selectedMetric,
    });

    const presentation: ChartPresentation = {
        chartType,
        xKey: effectiveXKey,
        groupKey: effectiveGroupKey === NONE_VALUE ? undefined : effectiveGroupKey,
        yKeys: chartType === 'histogram' ? undefined : [{ key: effectiveYKey, label: chartState.metricLabel }],
        title: chartState.title,
        description: chartState.description,
        options: { ...chartState.options, colorPreset: chartColorPreset },
    };
    const numericColumns = autoChartProfile.columnProfiles.filter(column => column.kind === 'numeric').map(column => column.name);
    const commit = (draft: ChartPresentation) => {
        const next = fromPresentation(draft);
        setCommitted(next);
        props.onCommitState?.(next);
    };
    const reset = () => {
        setCommitted(undefined);
        onResetState?.();
    };
    return (
        <div className={cn('flex min-h-0 flex-1 flex-col', className)}>
            {props.truncated && (
                <p role="status" className="px-4 pt-2 text-xs text-muted-foreground">
                    {t('Preview')}
                </p>
            )}
            <div className="flex min-h-0 flex-1 flex-col px-3 py-3">
                <ChartView
                    presentationOnly={presentationOnly}
                    chartState={chartState}
                    chartStateIsAuto={chartStateIsAuto}
                    quickControls={
                        props.quickEdit && (
                            <ChartQuickControls chart={presentation} columns={columnNames} numericColumns={numericColumns} metrics={metricOptions} onChange={commit} />
                        )
                    }
                    onEdit={() => setEditing(true)}
                    effectiveXKey={effectiveXKey}
                    effectiveYLabel={effectiveYLabel}
                    effectiveGroupKey={effectiveGroupKey}
                    chartColors={chartColors}
                    aggregated={aggregated}
                    chartConfig={chartConfig}
                    loading={remoteEnabled && remote.isPending}
                    emptyMessage={remote.error?.message ?? chartEmptyMessage(emptyMessage, t)}
                    timelineSliderEnabled={timelineSliderEnabled}
                    onApplyChartFilter={handleChartFilter}
                    onTimelineSliderEnabledChange={setTimelineSliderEnabled}
                    onResetAuto={reset}
                    onSaveArtifact={onSaveArtifact ? () => onSaveArtifact(chartState) : undefined}
                    saveArtifactLabel={saveArtifactLabel}
                    saveArtifactPending={saveArtifactPending}
                    saveArtifactDisabled={saveArtifactDisabled}
                    saveArtifactPlacement={saveArtifactPlacement}
                />
            </div>
            {editing && (
                <ChartEditorDialog
                    initial={{ ...presentation, title: presentation.title ?? props.defaultTitle }}
                    columns={columnNames}
                    numericColumns={numericColumns}
                    aggregateMetrics={metricOptions}
                    preview={draft => (
                        <div className="flex h-96 flex-col">
                            <WorkspaceChartView
                                rows={rows}
                                columnsRaw={columnsRaw}
                                resultStats={resultStats}
                                remoteSource={remoteSource}
                                initialState={fromPresentation(draft)}
                                truncated={props.truncated}
                                presentationOnly
                            />
                        </div>
                    )}
                    onClose={() => setEditing(false)}
                    onSave={draft => {
                        if (draft) commit(draft);
                        else reset();
                    }}
                />
            )}
        </div>
    );
}

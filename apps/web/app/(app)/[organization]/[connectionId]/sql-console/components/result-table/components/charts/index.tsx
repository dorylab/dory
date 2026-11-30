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
    buildResultAutoChartProfile,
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
        readChart: (state: ChartState, signal?: AbortSignal) => Promise<AggregatedChartData>;
    } | null;
    className?: string;
    onApplyFilters?: (filters: ColumnFilter[], options?: { append?: boolean }) => void;
    onResetState?: () => void;
    stateKey?: string;
    initialState?: Partial<ChartState>;
    defaultTitle?: string;
    quickEdit?: boolean;
    onStateChange?: (state: ChartState) => void;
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
        if (resultStats?.autoChartProfile) {
            return resultStats.autoChartProfile;
        }

        return buildResultAutoChartProfile({
            rows,
            columns: columnsRaw,
            stats: resultStats,
        });
    }, [columnsRaw, resultStats, rows]);
    const columnNames = useMemo(() => {
        if (autoChartProfile.columnNames.length) return autoChartProfile.columnNames;
        return getResultAutoChartColumnNames(columnsRaw, rows);
    }, [autoChartProfile.columnNames, columnsRaw, rows]);
    const suggestedState = autoChartProfile.chartState;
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
    const remote = useQuery({
        queryKey: ['result-chart-plot', remoteSource?.cacheKey, mapping],
        enabled: Boolean(remoteSource && effectiveXKey && selectedMetric),
        queryFn: ({ signal }) => remoteSource!.readChart(mapping, signal),
        staleTime: Infinity,
        retry: false,
    });
    const numericX = autoChartProfile.columnProfiles.some(column => column.name === effectiveXKey && column.kind === 'numeric');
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
            plot = {
                series: [{ key: ALL_SERIES_KEY, label: col }],
                data: rows.flatMap(({ rowData }) => {
                    const x = chartNumber(rowData[effectiveXKey]),
                        y = chartNumber(rowData[col]);
                    return x === null || y === null ? [] : [{ xLabel: x, [ALL_SERIES_KEY]: y, __xFilter: { col: effectiveXKey, kind: 'exact', raw: rowData[effectiveXKey] } }];
                }),
            };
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
                            <ChartQuickControls
                                chart={presentation}
                                columns={columnNames}
                                numericColumns={numericColumns}
                                metrics={metricOptions}
                                onChange={next => setCommitted(fromPresentation(next))}
                            />
                        )
                    }
                    onEdit={() => setEditing(true)}
                    effectiveXKey={effectiveXKey}
                    effectiveYLabel={effectiveYLabel}
                    effectiveGroupKey={effectiveGroupKey}
                    chartColors={chartColors}
                    aggregated={aggregated}
                    chartConfig={chartConfig}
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
                        if (draft) setCommitted(fromPresentation(draft));
                        else reset();
                    }}
                />
            )}
        </div>
    );
}

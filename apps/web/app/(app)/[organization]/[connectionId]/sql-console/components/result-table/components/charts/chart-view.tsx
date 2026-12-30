'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { ChartConfig } from '@/registry/new-york-v4/ui/chart';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import { ChartCanvas } from '@/components/charts/chart-canvas';
import { ChartControlBar } from './chart-control-bar';
import { AggregatedChartData, ChartState } from '@/components/charts/chart-shared';

export function ChartView(props: {
    presentationOnly?: boolean;
    chartState: ChartState;
    chartStateIsAuto: boolean;
    quickControls?: React.ReactNode;
    onEdit: () => void;
    effectiveXKey: string;
    effectiveYLabel: string;
    effectiveGroupKey: string;
    chartColors: string[];
    aggregated: AggregatedChartData;
    chartConfig: ChartConfig;
    loading: boolean;
    emptyMessage: string | null;
    timelineSliderEnabled: boolean;
    onApplyChartFilter: (
        filters: Array<{ col: string; kind: 'exact'; raw: unknown } | { col: string; kind: 'range'; from: string; to: string; valueType: 'number' | 'date'; label: string }>,
        mode?: { append?: boolean },
    ) => void;
    onTimelineSliderEnabledChange: (value: boolean) => void;
    onResetAuto: () => void;
    onSaveArtifact?: () => void;
    saveArtifactLabel?: string;
    saveArtifactPending?: boolean;
    saveArtifactDisabled?: boolean;
    saveArtifactPlacement?: 'menu' | 'inline';
}) {
    const {
        presentationOnly = false,
        chartState,
        chartStateIsAuto,
        quickControls,
        onEdit,
        effectiveXKey,
        effectiveYLabel,
        effectiveGroupKey,
        chartColors,
        aggregated,
        chartConfig,
        emptyMessage,
        timelineSliderEnabled,
        onApplyChartFilter,
        onTimelineSliderEnabledChange,
        onResetAuto,
        onSaveArtifact,
        saveArtifactLabel,
        saveArtifactPending,
        saveArtifactDisabled,
        saveArtifactPlacement,
    } = props;
    const t = useTranslations('DoryUI.ChartResult');
    const results = useTranslations('SqlConsole.Results');
    const chartRootRef = React.useRef<HTMLDivElement | null>(null);

    const downloadBlob = React.useCallback((blob: Blob, filename: string) => {
        const objectUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        URL.revokeObjectURL(objectUrl);
    }, []);

    const buildFileName = React.useCallback(
        (ext: 'png' | 'svg') => {
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            return `chart-${chartState.chartType}-${stamp}.${ext}`;
        },
        [chartState.chartType],
    );

    const getSerializedSvg = React.useCallback(() => {
        const svg = chartRootRef.current?.querySelector('svg');
        if (!svg) {
            return null;
        }

        const clone = svg.cloneNode(true) as SVGSVGElement;
        const width = Math.max(1, Math.round(svg.getBoundingClientRect().width));
        const height = Math.max(1, Math.round(svg.getBoundingClientRect().height));

        clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
        clone.setAttribute('width', String(width));
        clone.setAttribute('height', String(height));
        if (!clone.getAttribute('viewBox')) {
            clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
        }

        const originalNodes = [svg, ...Array.from(svg.querySelectorAll('*'))] as SVGElement[];
        const clonedNodes = [clone, ...Array.from(clone.querySelectorAll('*'))] as SVGElement[];
        const styleAttrs = ['fill', 'stroke', 'color', 'stop-color'];

        for (let i = 0; i < originalNodes.length; i += 1) {
            const original = originalNodes[i];
            const copied = clonedNodes[i];
            if (!original || !copied) {
                continue;
            }
            const computed = window.getComputedStyle(original);
            for (const attr of styleAttrs) {
                const rawAttr = original.getAttribute(attr);
                const styleValue = computed.getPropertyValue(attr);
                if (rawAttr?.includes('var(') && styleValue) {
                    copied.setAttribute(attr, styleValue.trim());
                }
            }
        }

        return {
            svgText: new XMLSerializer().serializeToString(clone),
            width,
            height,
        };
    }, []);

    const canExportChart = !emptyMessage && chartState.chartType !== 'heatmap';

    const handleExportSvg = React.useCallback(() => {
        const serialized = getSerializedSvg();
        if (!serialized) {
            return;
        }
        const svgBlob = new Blob([serialized.svgText], { type: 'image/svg+xml;charset=utf-8' });
        downloadBlob(svgBlob, buildFileName('svg'));
    }, [buildFileName, downloadBlob, getSerializedSvg]);

    const handleExportPng = React.useCallback(async () => {
        const serialized = getSerializedSvg();
        if (!serialized) {
            return;
        }

        const svgBlob = new Blob([serialized.svgText], { type: 'image/svg+xml;charset=utf-8' });
        const objectUrl = URL.createObjectURL(svgBlob);

        try {
            const image = await new Promise<HTMLImageElement>((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = reject;
                img.src = objectUrl;
            });

            const scale = 4;
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(serialized.width * scale));
            canvas.height = Math.max(1, Math.round(serialized.height * scale));

            const context = canvas.getContext('2d');
            if (!context) {
                return;
            }

            context.scale(scale, scale);
            context.drawImage(image, 0, 0, serialized.width, serialized.height);

            const pngBlob = await new Promise<Blob | null>(resolve => {
                canvas.toBlob(blob => resolve(blob), 'image/png');
            });
            if (!pngBlob) {
                return;
            }

            downloadBlob(pngBlob, buildFileName('png'));
        } catch {
            // Ignore export failures to avoid unhandled promise rejections.
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }, [buildFileName, downloadBlob, getSerializedSvg]);

    const handleCopyPng = React.useCallback(async () => {
        const serialized = getSerializedSvg();
        if (!serialized || !navigator?.clipboard || typeof ClipboardItem === 'undefined') {
            return;
        }

        const svgBlob = new Blob([serialized.svgText], { type: 'image/svg+xml;charset=utf-8' });
        const objectUrl = URL.createObjectURL(svgBlob);

        try {
            const image = await new Promise<HTMLImageElement>((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = reject;
                img.src = objectUrl;
            });

            const scale = 4;
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(serialized.width * scale));
            canvas.height = Math.max(1, Math.round(serialized.height * scale));

            const context = canvas.getContext('2d');
            if (!context) {
                return;
            }

            context.scale(scale, scale);
            context.drawImage(image, 0, 0, serialized.width, serialized.height);

            const pngBlob = await new Promise<Blob | null>(resolve => {
                canvas.toBlob(blob => resolve(blob), 'image/png');
            });
            if (!pngBlob) {
                return;
            }

            await navigator.clipboard.write([
                new ClipboardItem({
                    'image/png': pngBlob,
                }),
            ]);
            toast.success(t('PngCopied'));
        } catch {
            // Ignore copy failures when clipboard APIs are unavailable or blocked.
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }, [getSerializedSvg, t]);

    return (
        <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto rounded-lg bg-muted/10">
            {!presentationOnly ? (
                <ChartControlBar
                    chartState={chartState}
                    chartStateIsAuto={chartStateIsAuto}
                    quickControls={quickControls}
                    onEdit={onEdit}
                    bucketHint={aggregated.bucketHint}
                    timelineSliderEnabled={timelineSliderEnabled}
                    onTimelineSliderEnabledChange={onTimelineSliderEnabledChange}
                    onResetAuto={onResetAuto}
                    canExportChart={canExportChart}
                    onExportPng={() => {
                        void handleExportPng();
                    }}
                    onCopyPng={() => {
                        void handleCopyPng();
                    }}
                    onExportSvg={handleExportSvg}
                    onSaveArtifact={onSaveArtifact}
                    saveArtifactLabel={saveArtifactLabel}
                    saveArtifactPending={saveArtifactPending}
                    saveArtifactDisabled={saveArtifactDisabled}
                    saveArtifactPlacement={saveArtifactPlacement}
                />
            ) : null}
            {!quickControls && chartState.title && <h3 className="px-4 pt-3 text-sm font-semibold">{chartState.title}</h3>}
            {chartState.description && <p className="px-4 text-xs text-muted-foreground">{chartState.description}</p>}
            {props.loading ? (
                <DelayedLoader className="m-auto p-4" label={results('LoadingResults')} />
            ) : (
                <ChartCanvas
                    options={chartState.options}
                    presentationOnly={presentationOnly}
                    chartType={chartState.chartType}
                    chartConfig={chartConfig}
                    aggregated={aggregated}
                    effectiveGroupKey={effectiveGroupKey}
                    chartColors={chartColors}
                    xAxisLabel={chartState.options?.xAxisLabel ?? effectiveXKey}
                    yAxisLabel={chartState.options?.yAxisLabel ?? chartState.metricLabel ?? effectiveYLabel}
                    emptyMessage={emptyMessage}
                    timelineSliderEnabled={timelineSliderEnabled}
                    chartRootRef={chartRootRef}
                    onApplyChartFilter={onApplyChartFilter}
                />
            )}
            {!props.loading && aggregated.series.length > 1 && ['bar', 'line', 'area'].includes(chartState.chartType) && (
                <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 px-4 pb-3 text-xs">
                    {aggregated.series.map(series => (
                        <span key={series.key} className="flex min-w-0 items-center gap-1.5" title={series.label}>
                            <span className="size-2.5 shrink-0 rounded-sm ring-1 ring-foreground/10" style={{ backgroundColor: chartConfig[series.key]?.color }} />
                            <span className="truncate">{series.label}</span>
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
}

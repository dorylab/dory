'use client';

import { useMemo, useRef, useState, type ReactElement } from 'react';
import dynamic from 'next/dynamic';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { ChartCanvas } from '@/components/charts/chart-canvas';
import { NONE_VALUE } from '@/components/charts/chart-shared';
import { chartPlot } from '@dory/shared/utils/chart-plot';
import { useTheme } from 'next-themes';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import type { ChartPresentation, ChartResultPart } from '@dory/shared/types/chat-chart';
import { chartAxis, chartRows, chartSeries, chartTimeRange, formatChartNumber, hasDuplicateChartX } from '@dory/shared/utils/chat-chart';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, Code2, Download, Pencil, RefreshCw, Table2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { flushSync } from 'react-dom';

import { chartPalette } from '@/lib/charts/palette';
import { executeActionClient } from '@/lib/actions/client';
import { shareCsv, shareFilename } from '@/lib/work-documents/share';

const SmartCodeBlock = dynamic(() => import('@/components/@dory/ui/code-block/code-block').then(module => module.SmartCodeBlock));
const ChartEditor = dynamic(() => import('./editor').then(module => module.ChartEditor));

export type { ChartResultPart } from '@dory/shared/types/chat-chart';
export type ChartResultCardProps = {
    result: ChartResultPart;
    source?: 'tool' | 'auto';
    variant?: 'card' | 'bare';
    onFollowUp?: (prompt: string) => void;
    onRefresh?: () => void;
    refreshing?: boolean;
    onSave?: (presentation: ChartPresentation | null) => Promise<void>;
    organizationId?: string;
    interactive?: boolean;
    seriesVisibility?: { isHidden: (index: number) => boolean; toggle: (index: number) => void };
    onPointSelect?: (value: string) => void;
};

function IconHint({ label, children }: { label: string; children: ReactElement }) {
    return (
        <Tooltip>
            <TooltipTrigger render={children} />
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}

export function ChartResultCard({
    result,
    variant = 'card',
    onFollowUp,
    onSave,
    onRefresh,
    refreshing,
    organizationId,
    interactive = true,
    onPointSelect,
    seriesVisibility,
}: ChartResultCardProps) {
    const t = useTranslations('DoryUI.ChartResult');
    const locale = useLocale();
    const [view, setView] = useState<'chart' | 'data' | 'source'>('chart');
    const [hidden, setHidden] = useState<string[]>([]);
    const isHidden = (key: string, index: number) => seriesVisibility?.isHidden(index) ?? hidden.includes(key);
    const [editing, setEditing] = useState(false);
    const [exporting, setExporting] = useState(false);
    const [error, setError] = useState('');
    const cardRef = useRef<HTMLElement>(null);
    const imageRef = useRef<HTMLDivElement>(null);
    const rows = useMemo(() => chartRows(result), [result]);
    const rawRows = useMemo(() => chartRows(result, false), [result]);
    const timeRange = useMemo(() => chartTimeRange(result), [result]);
    const x = chartAxis(result);
    const series = chartSeries(result);
    const { resolvedTheme } = useTheme();
    const preset = result.options?.colorPreset;
    const palette = chartPalette(preset, resolvedTheme);
    const plot = useMemo(() => chartPlot(result, t('Count')), [result, t]);
    const colors = Object.fromEntries(
        plot.series.map((item, index) => [item.key, result.chartType === 'heatmap' ? palette[0] : (!preset && series[index]?.color) || palette[index % palette.length]]),
    );
    const config = Object.fromEntries(plot.series.map(item => [item.key, { label: item.label, color: colors[item.key] }]));
    const columns = [...new Set([x, result.chartType === 'heatmap' ? result.groupKey : undefined, ...series.map(item => item.key)].filter((key): key is string => Boolean(key)))];
    const format = result.options?.valueFormat;
    const number = (value: unknown, compact = false) => formatChartNumber(value, format, locale, compact);
    const source = useQuery({
        queryKey: ['chart-source', organizationId, result.source?.artifactId],
        enabled: view === 'source' && !result.source?.pluginSource && !result.source?.sql?.trim() && Boolean(organizationId && result.source?.artifactId),
        queryFn: ({ signal }) =>
            executeActionClient<{ title: string; connectionName?: string | null; resultSet?: { sql?: string | null } | null }>(
                'artifact.get',
                { artifactId: result.source?.artifactId },
                { organizationId, signal },
            ),
        retry: false,
    });
    const sql = result.source?.sql?.trim() ? result.source.sql : source.data?.resultSet?.sql;
    const download = (url: string, name: string) => {
        const link = document.createElement('a');
        link.href = url;
        link.download = name;
        link.click();
    };
    const exportCsv = () => {
        const url = URL.createObjectURL(new Blob([shareCsv(columns, rawRows)], { type: 'text/csv;charset=utf-8' }));
        download(url, shareFilename(result.title ?? 'Chart', 'csv', result.source?.truncated));
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const exportPng = async () => {
        if (exporting) return;
        setError('');
        flushSync(() => setExporting(true));
        try {
            const { toPng } = await import('html-to-image');
            // The export-only chart is mounted in every view, without changing the selected tab.
            await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            if (!imageRef.current) throw new Error('Chart export is unavailable.');
            const url = await toPng(imageRef.current, {
                pixelRatio: 2,
                backgroundColor: getComputedStyle(imageRef.current).backgroundColor,
                filter: node => !(node instanceof Element && node.classList.contains('recharts-tooltip-wrapper')),
            });
            download(url, shareFilename(result.title ?? 'Chart', 'png', result.source?.truncated));
        } catch {
            setError(t('DownloadError'));
        } finally {
            setExporting(false);
        }
    };
    const renderChart = () => (
        <>
            <div className="flex h-[var(--chart-editor-plot-height,20rem)] min-w-0 flex-col">
                <ChartCanvas
                    presentationOnly={!onPointSelect}
                    onApplyChartFilter={
                        onPointSelect
                            ? filters => {
                                  const first = filters[0];
                                  if (first?.kind === 'exact' && first.raw != null) onPointSelect(String(first.raw));
                              }
                            : undefined
                    }
                    formatValues
                    options={result.options}
                    chartType={result.chartType}
                    chartConfig={config}
                    chartColors={palette}
                    aggregated={{
                        ...plot,
                        ...(onPointSelect ? { data: plot.data.map(datum => ({ ...datum, __xFilter: { col: x, kind: 'exact', raw: datum.xLabel } })) } : {}),
                        series: plot.series.filter((item, index) => !isHidden(item.key, index)),
                    }}
                    effectiveGroupKey={NONE_VALUE}
                    xAxisLabel={result.options?.xAxisLabel ?? x ?? ''}
                    yAxisLabel={result.options?.yAxisLabel ?? plot.series[0]?.label ?? ''}
                    timelineSliderEnabled={false}
                    emptyMessage={null}
                />
            </div>
            <div className="mt-3 flex flex-wrap justify-center gap-2" aria-label={t('Legend')}>
                {result.chartType === 'pie'
                    ? rows.map((row, index) => (
                          <span key={index} className="flex items-center gap-2 text-xs">
                              <span className="size-2.5 shrink-0 rounded-sm ring-1 ring-foreground/10" style={{ backgroundColor: palette[index % palette.length] }} />
                              {String(row[x ?? ''])}
                          </span>
                      ))
                    : plot.series.map((item, index) => (
                          <button
                              type="button"
                              key={item.key}
                              className={`flex items-center gap-2 rounded px-2 py-1 text-xs focus-visible:outline focus-visible:outline-ring ${isHidden(item.key, index) ? 'opacity-40' : ''}`}
                              aria-pressed={!isHidden(item.key, index)}
                              onClick={() =>
                                  seriesVisibility
                                      ? seriesVisibility.toggle(index)
                                      : setHidden(previous => (previous.includes(item.key) ? previous.filter(key => key !== item.key) : [...previous, item.key]))
                              }
                          >
                              <span className="size-2.5 shrink-0 rounded-sm ring-1 ring-foreground/10" style={{ backgroundColor: colors[item.key] }} />
                              {item.label ?? item.key}
                          </button>
                      ))}
            </div>
        </>
    );

    return (
        <section ref={cardRef} aria-label={result.title ?? t('Title')} className={variant === 'bare' ? 'min-w-0' : 'my-3 min-w-0 rounded-xl border bg-background'}>
            <header className="flex min-w-0 items-center gap-2 px-3 py-2" data-chart-header>
                {interactive ? (
                    <Tooltip>
                        <TooltipTrigger render={<h3 tabIndex={0} className="!m-0 min-w-0 flex-1 truncate !text-sm font-semibold" />}>{result.title ?? t('Title')}</TooltipTrigger>
                        <TooltipContent className="max-w-sm whitespace-normal">
                            <p>{result.title ?? t('Title')}</p>
                            {result.description && <p>{result.description}</p>}
                            {timeRange && <p>{t('TimeRange', { start: timeRange[0], end: timeRange[1] })}</p>}
                        </TooltipContent>
                    </Tooltip>
                ) : (
                    <h3 className="!m-0 min-w-0 flex-1 break-words !text-base font-semibold">{result.title ?? t('Title')}</h3>
                )}
                {interactive && rows.length > 0 && (
                    <div className="flex shrink-0 items-center gap-0.5">
                        <IconHint label={t('ChartView')}>
                            <Button
                                size="icon"
                                className="size-8"
                                variant={view === 'chart' ? 'secondary' : 'ghost'}
                                aria-label={t('ChartView')}
                                aria-pressed={view === 'chart'}
                                onClick={() => setView('chart')}
                            >
                                <BarChart3 className="size-4" />
                            </Button>
                        </IconHint>
                        <IconHint label={t('DataView')}>
                            <Button
                                size="icon"
                                className="size-8"
                                variant={view === 'data' ? 'secondary' : 'ghost'}
                                aria-label={t('DataView')}
                                aria-pressed={view === 'data'}
                                onClick={() => setView('data')}
                            >
                                <Table2 className="size-4" />
                            </Button>
                        </IconHint>
                        <IconHint label={t('SourceView')}>
                            <Button
                                size="icon"
                                className="size-8"
                                variant={view === 'source' ? 'secondary' : 'ghost'}
                                aria-label={t('SourceView')}
                                aria-pressed={view === 'source'}
                                onClick={() => setView('source')}
                            >
                                <Code2 className="size-4" />
                            </Button>
                        </IconHint>
                        <DropdownMenu>
                            <IconHint label={t('Download')}>
                                <DropdownMenuTrigger render={<Button size="icon" className="size-8" variant="ghost" aria-label={t('Download')} disabled={exporting} />}>
                                    <Download className="size-4" />
                                </DropdownMenuTrigger>
                            </IconHint>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={() => void exportPng()}>{t('DownloadPng')}</DropdownMenuItem>
                                <DropdownMenuItem onClick={exportCsv}>{t('DownloadCsv')}</DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        {onRefresh && (
                            <IconHint label={t('Refresh')}>
                                <Button size="icon" className="size-8" variant="ghost" aria-label={t('Refresh')} onClick={onRefresh} disabled={refreshing}>
                                    <RefreshCw className={refreshing ? 'size-4 animate-spin' : 'size-4'} />
                                </Button>
                            </IconHint>
                        )}
                        {onSave && (
                            <IconHint label={t('Edit')}>
                                <Button size="icon" className="size-8" variant="ghost" aria-label={t('Edit')} onClick={() => setEditing(true)}>
                                    <Pencil className="size-4" />
                                </Button>
                            </IconHint>
                        )}
                    </div>
                )}
            </header>
            {error && (
                <p role="alert" className="px-4 text-sm text-destructive">
                    {error}
                </p>
            )}
            <div className="rounded-xl bg-background px-3 pb-3 text-foreground">
                {!interactive && result.description && <p className="text-sm text-muted-foreground">{result.description}</p>}
                {!interactive && timeRange && <p className="text-xs text-muted-foreground">{t('TimeRange', { start: timeRange[0], end: timeRange[1] })}</p>}
                {result.source?.truncated && <p className="mt-1 text-xs text-muted-foreground">{t('Preview')}</p>}
                {result.source?.pluginSource?.scope === 'topK' && <p className="mt-1 text-xs text-muted-foreground">{t('TopK')}</p>}
                {hasDuplicateChartX(result) && (
                    <p role="status" className="mt-2 text-sm text-muted-foreground">
                        {t('DuplicateX')}
                    </p>
                )}
                {!rows.length ? (
                    <p className="py-6 text-sm text-muted-foreground">
                        {t(
                            result.dataState === 'empty'
                                ? 'EmptyQuery'
                                : result.dataState === 'duplicate-x'
                                  ? 'DuplicateX'
                                  : result.dataState === 'invalid-fields'
                                    ? 'InvalidFields'
                                    : result.dataState === 'incomplete'
                                      ? 'Preview'
                                      : 'NoData',
                        )}
                    </p>
                ) : view === 'chart' ? (
                    renderChart()
                ) : view === 'data' ? (
                    <div className="mt-4 max-h-96 overflow-auto">
                        <table className="w-full text-sm">
                            <thead>
                                <tr>
                                    {columns.map(key => (
                                        <th key={key} className="sticky top-0 border-b bg-background p-2 text-left">
                                            {series.find(item => item.key === key)?.label ?? key}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((row, index) => (
                                    <tr key={index}>
                                        {columns.map(key => (
                                            <td key={key} className="border-b p-2 tabular-nums" title={String(rawRows[index]?.[key] ?? '—')}>
                                                {key === x || key === result.groupKey ? String(row[key] ?? '—') : number(row[key])}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <div className="pt-2 text-sm">
                        {result.source?.pluginSource ? (
                            <p className="break-words py-3 text-muted-foreground">
                                {result.source.pluginSource.driverId} · {result.source.pluginSource.method} · {result.source.artifactId}
                            </p>
                        ) : sql?.trim() ? (
                            <SmartCodeBlock copyLabel={t('CopySql')} value={sql} type="sql" showLineNumbers maxHeightClassName="max-h-80" />
                        ) : source.isFetching ? (
                            <DelayedLoader className="py-3" label={t('LoadingSource')} />
                        ) : (
                            <p role={source.error ? 'alert' : undefined} className="py-3 text-muted-foreground">
                                {t('SourceUnavailable')}
                            </p>
                        )}
                    </div>
                )}
            </div>
            {exporting && (
                <div aria-hidden="true" inert className="pointer-events-none fixed top-0 -left-[10000px]" style={{ width: Math.max(320, cardRef.current?.clientWidth ?? 640) }}>
                    <div ref={imageRef} className="bg-background p-4 text-foreground" data-chart-export>
                        <h3 className="!m-0 break-words !text-base font-semibold">{result.title ?? t('Title')}</h3>
                        {result.description && <p className="mt-1 text-sm text-muted-foreground">{result.description}</p>}
                        {timeRange && <p className="mt-1 text-xs text-muted-foreground">{t('TimeRange', { start: timeRange[0], end: timeRange[1] })}</p>}
                        {result.source?.truncated && <p className="mt-1 text-xs text-muted-foreground">{t('Preview')}</p>}
                        {result.source?.pluginSource?.scope === 'topK' && <p className="mt-1 text-xs text-muted-foreground">{t('TopK')}</p>}
                        {renderChart()}
                    </div>
                </div>
            )}
            {onFollowUp && (
                <Button size="sm" variant="ghost" onClick={() => onFollowUp(`${t('FollowUp.Prompt')}\n${result.title ?? t('Title')}\n${result.description ?? ''}`)}>
                    {t('FollowUp.Button')}
                </Button>
            )}
            {editing && onSave && <ChartEditor result={result} onClose={() => setEditing(false)} onSave={onSave} />}
        </section>
    );
}

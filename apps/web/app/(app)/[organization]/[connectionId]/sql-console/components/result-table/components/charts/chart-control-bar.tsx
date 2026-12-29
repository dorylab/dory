'use client';

import { cn } from '@/registry/new-york-v4/lib/utils';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { Switch } from '@/registry/new-york-v4/ui/switch';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from '@/registry/new-york-v4/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/registry/new-york-v4/ui/tooltip';
import { Archive, CircleDotDashed, Copy, Download, EllipsisVertical, FileImage, RotateCcw, Settings2, Pencil } from 'lucide-react';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import type { ChartState } from '@/components/charts/chart-shared';
import { chartBucketHint } from '@/components/charts/result-chart-labels';
import { useTranslations } from 'next-intl';

export function ChartControlBar(props: {
    chartState: ChartState;
    chartStateIsAuto: boolean;
    quickControls?: React.ReactNode;
    onEdit: () => void;
    bucketHint?: string | null;
    timelineSliderEnabled: boolean;
    onTimelineSliderEnabledChange: (value: boolean) => void;
    onResetAuto: () => void;
    canExportChart: boolean;
    onExportPng: () => void;
    onCopyPng: () => void;
    onExportSvg: () => void;
    onSaveArtifact?: () => void;
    saveArtifactLabel?: string;
    saveArtifactPending?: boolean;
    saveArtifactDisabled?: boolean;
    saveArtifactPlacement?: 'menu' | 'inline';
}) {
    const {
        chartState,
        chartStateIsAuto,
        quickControls,
        onEdit,
        bucketHint,
        timelineSliderEnabled,
        onTimelineSliderEnabledChange,
        onResetAuto,
        canExportChart,
        onExportPng,
        onCopyPng,
        onExportSvg,
        onSaveArtifact,
        saveArtifactLabel,
        saveArtifactPending = false,
        saveArtifactDisabled = false,
        saveArtifactPlacement = 'menu',
    } = props;

    const supportsTimelineSlider = chartState.chartType === 'line' || chartState.chartType === 'bar' || chartState.chartType === 'histogram';
    const t = useTranslations('DoryUI.ChartResult');
    const hint = chartBucketHint(bucketHint, t);
    return (
        <div className="@container/chart-control shrink-0 px-3 pb-2 pt-2">
            <div className="flex items-start gap-x-2 gap-y-2">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-2 @[720px]/chart-control:flex-nowrap">
                    {quickControls || (
                        <>
                            <Button size="sm" variant="outline" onClick={onEdit} aria-label={t('Edit')}>
                                <Pencil className="size-3.5" />
                                {t('Edit')}
                            </Button>
                            <span className="text-xs text-muted-foreground">{t(`Types.${chartState.chartType}`)}</span>
                        </>
                    )}
                </div>
                <TooltipProvider delay={150}>
                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                        {onSaveArtifact && saveArtifactPlacement === 'inline' ? (
                            <Button type="button" size="sm" className="mr-1 h-7 gap-1.5" onClick={onSaveArtifact} disabled={saveArtifactPending || saveArtifactDisabled}>
                                {saveArtifactPending ? <DelayedLoader variant="inline" className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
                                {saveArtifactLabel ?? t('SaveChart')}
                            </Button>
                        ) : null}
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <span
                                        aria-label={hint}
                                        className={cn(
                                            'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/45',
                                            bucketHint && 'text-muted-foreground/65',
                                        )}
                                        role="status"
                                    />
                                }
                            >
                                <CircleDotDashed className="h-3.5 w-3.5" />
                            </TooltipTrigger>
                            <TooltipContent side="top">{hint}</TooltipContent>
                        </Tooltip>
                        <Popover>
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <PopoverTrigger
                                            render={
                                                <Button
                                                    type="button"
                                                    size="icon"
                                                    variant="ghost"
                                                    aria-label={t('ChartSettings')}
                                                    className="h-6 w-6 cursor-pointer text-muted-foreground hover:text-foreground"
                                                />
                                            }
                                        />
                                    }
                                >
                                    <Settings2 className="h-3.5 w-3.5" />
                                </TooltipTrigger>
                                <TooltipContent side="top">{t('Settings')}</TooltipContent>
                            </Tooltip>
                            <PopoverContent align="end" className="w-[300px]">
                                {supportsTimelineSlider ? (
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="space-y-0.5">
                                            <p className="text-xs font-medium">{t('EnableTimeline')}</p>
                                            <p className="text-[11px] text-muted-foreground">{t('TimelineHelp')}</p>
                                        </div>
                                        <Switch aria-label={t('EnableTimeline')} checked={timelineSliderEnabled} onCheckedChange={onTimelineSliderEnabledChange} />
                                    </div>
                                ) : (
                                    <div className="space-y-0.5">
                                        <p className="text-xs font-medium">{t('TimelineUnavailable')}</p>
                                        <p className="text-[11px] text-muted-foreground">{t('TimelineUnsupported')}</p>
                                    </div>
                                )}
                            </PopoverContent>
                        </Popover>
                        <DropdownMenu>
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <DropdownMenuTrigger
                                            render={
                                                <Button
                                                    type="button"
                                                    size="icon"
                                                    variant="ghost"
                                                    aria-label={t('MoreActions')}
                                                    className="h-6 w-6 cursor-pointer text-muted-foreground hover:text-foreground"
                                                />
                                            }
                                        />
                                    }
                                >
                                    <EllipsisVertical className="h-3.5 w-3.5" />
                                </TooltipTrigger>
                                <TooltipContent side="top">{t('More')}</TooltipContent>
                            </Tooltip>
                            <DropdownMenuContent align="end">
                                {quickControls && (
                                    <DropdownMenuItem onClick={onEdit}>
                                        <Pencil />
                                        {t('Edit')}
                                    </DropdownMenuItem>
                                )}
                                {onSaveArtifact && saveArtifactPlacement === 'menu' ? (
                                    <DropdownMenuItem onClick={onSaveArtifact}>
                                        <Archive />
                                        {t('SaveArtifact')}
                                    </DropdownMenuItem>
                                ) : null}
                                <DropdownMenuSub>
                                    <DropdownMenuSubTrigger>
                                        <Download />
                                        {t('Download')}
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuSubContent>
                                        <DropdownMenuItem onClick={onCopyPng} disabled={!canExportChart}>
                                            <Copy />
                                            {t('CopyPng')}
                                        </DropdownMenuItem>
                                        <DropdownMenuItem onClick={onExportPng} disabled={!canExportChart}>
                                            <FileImage />
                                            PNG
                                        </DropdownMenuItem>
                                        <DropdownMenuItem onClick={onExportSvg} disabled={!canExportChart}>
                                            <FileImage />
                                            SVG
                                        </DropdownMenuItem>
                                    </DropdownMenuSubContent>
                                </DropdownMenuSub>
                                <DropdownMenuItem onClick={onResetAuto} disabled={chartStateIsAuto}>
                                    <RotateCcw />
                                    {t('ResetChart')}
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </TooltipProvider>
            </div>
        </div>
    );
}

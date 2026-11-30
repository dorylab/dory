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
import { Archive, CircleDotDashed, Copy, Download, EllipsisVertical, FileImage, Loader2, RotateCcw, Settings2, Pencil } from 'lucide-react';

import type { ChartState } from '@/components/charts/chart-shared';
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
                <TooltipProvider delayDuration={150}>
                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                        {onSaveArtifact && saveArtifactPlacement === 'inline' ? (
                            <Button type="button" size="sm" className="mr-1 h-7 gap-1.5" onClick={onSaveArtifact} disabled={saveArtifactPending || saveArtifactDisabled}>
                                {saveArtifactPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Archive className="h-3.5 w-3.5" />}
                                {saveArtifactLabel ?? 'Save chart'}
                            </Button>
                        ) : null}
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <span
                                    aria-label={bucketHint ? 'Auto-bucketed enabled' : 'Auto-bucketed disabled'}
                                    className={cn(
                                        'flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground/45',
                                        bucketHint && 'text-muted-foreground/65',
                                    )}
                                    role="status"
                                >
                                    <CircleDotDashed className="h-3.5 w-3.5" />
                                </span>
                            </TooltipTrigger>
                            <TooltipContent side="top">{bucketHint ?? 'Auto-bucketed disabled'}</TooltipContent>
                        </Tooltip>
                        <Popover>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <PopoverTrigger asChild>
                                        <Button
                                            type="button"
                                            size="icon"
                                            variant="ghost"
                                            aria-label="Chart settings"
                                            className="h-6 w-6 cursor-pointer text-muted-foreground hover:text-foreground"
                                        >
                                            <Settings2 className="h-3.5 w-3.5" />
                                        </Button>
                                    </PopoverTrigger>
                                </TooltipTrigger>
                                <TooltipContent side="top">Settings</TooltipContent>
                            </Tooltip>
                            <PopoverContent align="end" className="w-[300px]">
                                {supportsTimelineSlider ? (
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="space-y-0.5">
                                            <p className="text-xs font-medium">Enable timeline slider</p>
                                            <p className="text-[11px] text-muted-foreground">Show DataZoom timeline, Reset Zoom, and Apply Brush Filter.</p>
                                        </div>
                                        <Switch checked={timelineSliderEnabled} onCheckedChange={onTimelineSliderEnabledChange} />
                                    </div>
                                ) : (
                                    <div className="space-y-0.5">
                                        <p className="text-xs font-medium">Timeline slider unavailable</p>
                                        <p className="text-[11px] text-muted-foreground">This chart type does not support DataZoom timeline.</p>
                                    </div>
                                )}
                            </PopoverContent>
                        </Popover>
                        <DropdownMenu>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            type="button"
                                            size="icon"
                                            variant="ghost"
                                            aria-label="More chart actions"
                                            className="h-6 w-6 cursor-pointer text-muted-foreground hover:text-foreground"
                                        >
                                            <EllipsisVertical className="h-3.5 w-3.5" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                </TooltipTrigger>
                                <TooltipContent side="top">More</TooltipContent>
                            </Tooltip>
                            <DropdownMenuContent align="end">
                                {quickControls && (
                                    <DropdownMenuItem onSelect={onEdit}>
                                        <Pencil />
                                        {t('Edit')}
                                    </DropdownMenuItem>
                                )}
                                {onSaveArtifact && saveArtifactPlacement === 'menu' ? (
                                    <DropdownMenuItem onSelect={onSaveArtifact}>
                                        <Archive />
                                        Save to Artifacts
                                    </DropdownMenuItem>
                                ) : null}
                                <DropdownMenuSub>
                                    <DropdownMenuSubTrigger>
                                        <Download />
                                        Download
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuSubContent>
                                        <DropdownMenuItem onSelect={onCopyPng} disabled={!canExportChart}>
                                            <Copy />
                                            Copy PNG
                                        </DropdownMenuItem>
                                        <DropdownMenuItem onSelect={onExportPng} disabled={!canExportChart}>
                                            <FileImage />
                                            PNG
                                        </DropdownMenuItem>
                                        <DropdownMenuItem onSelect={onExportSvg} disabled={!canExportChart}>
                                            <FileImage />
                                            SVG
                                        </DropdownMenuItem>
                                    </DropdownMenuSubContent>
                                </DropdownMenuSub>
                                <DropdownMenuItem onSelect={onResetAuto} disabled={chartStateIsAuto}>
                                    <RotateCcw />
                                    Reset chart
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </TooltipProvider>
            </div>
        </div>
    );
}

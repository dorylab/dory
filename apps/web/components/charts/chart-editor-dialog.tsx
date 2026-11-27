'use client';

import { useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { ChartColumn, Eye, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/registry/new-york-v4/ui/accordion';
import { cn } from '@/registry/new-york-v4/lib/utils';
import { CHART_TYPES, CHART_PALETTES, type ChartPresentation, type ChartOptions, type ChartType } from '@dory/shared/types/chat-chart';
import { chartAxis, chartSeries } from '@dory/shared/utils/chat-chart';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Checkbox } from '@/registry/new-york-v4/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';

type Choice<Key extends string = string> = { key: Key; label: string; column?: string };
type ErrorKey = 'DuplicateX' | 'InvalidFields' | 'Preview';
type Props = {
    initial: ChartPresentation;
    columns: string[];
    numericColumns: string[];
    aggregateMetrics?: Choice[];
    preview: (draft: ChartPresentation) => ReactNode;
    validate?: (draft: ChartPresentation) => ErrorKey | undefined;
    onSave: (draft: ChartPresentation | null) => void | Promise<void>;
    onClose: () => void;
};

function FieldSelect<Key extends string>({ label, value, items, onChange }: { label: string; value?: string; items: Choice<Key>[]; onChange: (key: Key) => void }) {
    // Index values also support optional choices and SQL columns with arbitrary names.
    const index = items.findIndex(item => item.key === value);
    return (
        <div className="grid min-w-0 content-end gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{label}</span>
            <Select value={index < 0 ? '' : String(index)} onValueChange={key => onChange(items[Number(key)].key)} disabled={!items.length}>
                <SelectTrigger aria-label={label} className="w-full min-w-0 text-sm font-normal text-foreground">
                    <SelectValue placeholder={label} />
                </SelectTrigger>
                <SelectContent>
                    {items.map((item, i) => (
                        <SelectItem key={item.key} value={String(i)}>
                            {item.label}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    );
}

const choices = (keys: readonly string[]) => keys.map(key => ({ key, label: key }));
const multiSeries = (type: ChartType) => type === 'bar' || type === 'line' || type === 'area';

export function ChartEditorDialog({ initial, columns, numericColumns, aggregateMetrics, preview, validate, onSave, onClose }: Props) {
    const t = useTranslations('DoryUI.ChartResult');
    const titleRef = useRef<HTMLHeadingElement>(null);
    const [draft, setDraft] = useState(initial);
    const [showMobilePreview, setShowMobilePreview] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const type = draft.chartType;
    const axis = chartAxis(draft);
    const series = chartSeries(draft);
    const options = draft.options ?? {};
    const format = options.valueFormat ?? {};
    const groups = columns.filter(key => key !== axis);
    const multi = multiSeries(type) && !aggregateMetrics;
    const hasGroup = type === 'heatmap' || (aggregateMetrics && multiSeries(type));
    const axes = type !== 'pie' && type !== 'heatmap';
    const sortable = multiSeries(type) || type === 'pie';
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
        setDraft({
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
    function setOptions(patch: Partial<ChartOptions>) {
        setDraft({ ...draft, options: { ...options, ...patch } });
    }
    const invalid =
        !axis || !fields(type).includes(axis) || (type !== 'histogram' && !series.length) || (type === 'heatmap' && !draft.groupKey) ? 'InvalidFields' : validate?.(draft);
    async function save(reset: boolean) {
        if (!reset && invalid) {
            setError(t(invalid));
            return;
        }
        setBusy(true);
        setError('');
        try {
            await onSave(reset ? null : draft);
            onClose();
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : t('SaveError'));
        } finally {
            setBusy(false);
        }
    }
    const sort = options.sortDirection === 'none' ? 'none' : options.sortBy ? `${options.sortBy}-${options.sortDirection ?? 'asc'}` : 'auto';
    return (
        <Dialog
            open
            onOpenChange={open => {
                if (!open && !busy) onClose();
            }}
        >
            <DialogContent
                aria-describedby={undefined}
                onOpenAutoFocus={event => {
                    event.preventDefault();
                    titleRef.current?.focus();
                }}
                className="flex h-[calc(100dvh-1rem)] w-[calc(100%-1rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:w-[calc(100%-3rem)] sm:h-[min(48rem,calc(100dvh-3rem))] sm:max-w-[84rem]"
            >
                <DialogHeader className="flex-row items-center gap-2.5 border-b px-4 py-3 pr-12 sm:px-5 sm:pr-12">
                    <ChartColumn aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <DialogTitle ref={titleRef} tabIndex={-1} className="text-base outline-none">
                        {t('Edit')}
                    </DialogTitle>
                    <Button type="button" size="sm" variant="outline" className="ml-auto h-7 md:hidden" onClick={() => setShowMobilePreview(!showMobilePreview)}>
                        {showMobilePreview ? <SlidersHorizontal /> : <Eye />}
                        {t(showMobilePreview ? 'Settings' : 'PreviewChart')}
                    </Button>
                </DialogHeader>
                <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] md:grid-cols-[clamp(20rem,35%,28rem)_minmax(0,1fr)]">
                    <div className={cn('min-h-0 min-w-0 overflow-y-auto overscroll-contain px-4 md:block md:border-r md:px-5', showMobilePreview && 'hidden')}>
                        <fieldset disabled={busy} className="grid min-w-0 gap-3.5 border-b pb-5">
                            <legend className="py-4 text-sm font-medium">{t('Common')}</legend>
                            <label className="grid min-w-0 gap-1.5 text-sm">
                                {t('Title')}
                                <Input maxLength={300} value={draft.title ?? ''} onChange={e => setDraft({ ...draft, title: e.target.value })} />
                            </label>
                            <div className="grid min-w-0 grid-cols-2 gap-3">
                                <FieldSelect
                                    label={t('ChartType')}
                                    value={type}
                                    items={CHART_TYPES.map(key => ({ key, label: t(`Types.${key}`) }))}
                                    onChange={key => changeAxes(key, axis)}
                                />
                                <FieldSelect
                                    label={t(type === 'pie' ? 'Category' : type === 'histogram' ? 'BinField' : 'XAxis')}
                                    value={axis}
                                    items={choices(fields(type))}
                                    onChange={x => changeAxes(type, x)}
                                />
                            </div>
                            {hasGroup && (
                                <FieldSelect
                                    label={t(type === 'heatmap' ? 'YAxis' : 'Group')}
                                    value={draft.groupKey ?? ''}
                                    items={[...(type === 'heatmap' ? [] : [{ key: '', label: t('None') }]), ...choices(groups)]}
                                    onChange={group => mapFields(type, axis, group || undefined)}
                                />
                            )}
                            {type !== 'histogram' &&
                                (multi ? (
                                    <fieldset className="min-w-0">
                                        <legend className="mb-1.5 text-xs font-medium text-muted-foreground">{t('Metrics')}</legend>
                                        <div className="max-h-44 divide-y overflow-y-auto rounded-md border">
                                            {metricChoices.map(item => (
                                                <label key={item.key} className="flex min-w-0 cursor-pointer items-center gap-2 px-2.5 py-2 text-sm hover:bg-muted/40">
                                                    <Checkbox
                                                        checked={series.some(s => s.key === item.key)}
                                                        disabled={series.length >= 10 && !series.some(s => s.key === item.key)}
                                                        onCheckedChange={checked =>
                                                            setDraft({
                                                                ...draft,
                                                                yKeys: checked ? [...series, { key: item.key }] : series.filter(s => s.key !== item.key),
                                                                valueKey: undefined,
                                                            })
                                                        }
                                                    />
                                                    <span className="min-w-0 break-all">{item.label}</span>
                                                </label>
                                            ))}
                                        </div>
                                    </fieldset>
                                ) : (
                                    <FieldSelect
                                        label={t(type === 'scatter' ? 'YAxis' : 'Metrics')}
                                        value={series[0]?.key}
                                        items={metricChoices}
                                        onChange={key => mapFields(type, axis, draft.groupKey, [{ key }])}
                                    />
                                ))}
                        </fieldset>
                        <Accordion type="single" collapsible>
                            <AccordionItem value="more">
                                <AccordionTrigger>{t('More')}</AccordionTrigger>
                                <AccordionContent>
                                    <fieldset disabled={busy} aria-label={t('More')} className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-3.5">
                                        <label className="col-span-2 grid gap-1.5 text-sm">
                                            {t('Description')}
                                            <Input maxLength={2000} value={draft.description ?? ''} onChange={e => setDraft({ ...draft, description: e.target.value })} />
                                        </label>
                                        {axes &&
                                            (['xAxisLabel', 'yAxisLabel'] as const).map(key => (
                                                <label className="grid min-w-0 gap-1.5 text-sm" key={key}>
                                                    {t(key === 'xAxisLabel' ? 'XAxisLabel' : 'YAxisLabel')}
                                                    <Input maxLength={160} value={options[key] ?? ''} onChange={e => setOptions({ [key]: e.target.value })} />
                                                </label>
                                            ))}
                                        {sortable && (
                                            <>
                                                <FieldSelect
                                                    label={t('AxisType')}
                                                    value={options.xKeyType ?? 'auto'}
                                                    items={(['auto', 'time', 'category', 'number'] as const).map(key => ({ key, label: t(`AxisTypes.${key}`) }))}
                                                    onChange={key => setOptions({ xKeyType: key === 'time' || key === 'category' || key === 'number' ? key : undefined })}
                                                />
                                                <FieldSelect
                                                    label={t('Sort')}
                                                    value={sort}
                                                    items={(['auto', 'none', 'x-asc', 'x-desc', 'value-asc', 'value-desc'] as const).map(key => ({
                                                        key,
                                                        label: t(`Sorts.${key}`),
                                                    }))}
                                                    onChange={key => {
                                                        const [by, direction] = key.split('-');
                                                        setOptions({
                                                            sortBy: by === 'value' || by === 'x' ? by : undefined,
                                                            sortDirection: by === 'none' ? 'none' : direction === 'asc' || direction === 'desc' ? direction : undefined,
                                                        });
                                                    }}
                                                />
                                            </>
                                        )}
                                        {type !== 'histogram' &&
                                            type !== 'heatmap' &&
                                            (!aggregateMetrics || !draft.groupKey) &&
                                            series.map(item => (
                                                <label key={item.key} className="col-span-2 grid gap-1.5 text-sm">
                                                    {t('MetricLabel', { key: item.key })}
                                                    <Input
                                                        maxLength={300}
                                                        value={item.label ?? metricChoices.find(choice => choice.key === item.key)?.label ?? item.key}
                                                        onChange={e => setDraft({ ...draft, yKeys: series.map(s => (s.key === item.key ? { ...s, label: e.target.value } : s)) })}
                                                    />
                                                </label>
                                            ))}
                                        <div className="col-span-2 grid grid-cols-2 gap-3 border-t pt-3.5">
                                            {(['scale', 'precision'] as const).map(key => (
                                                <label key={key} className="grid content-end gap-1.5 text-sm">
                                                    {t(key === 'scale' ? 'Scale' : 'Precision')}
                                                    <Input
                                                        type="number"
                                                        step={key === 'scale' ? 'any' : 1}
                                                        min={key === 'scale' ? 0.000001 : 0}
                                                        max={key === 'precision' ? 12 : undefined}
                                                        placeholder={key === 'scale' ? '1' : '2'}
                                                        value={format[key] ?? ''}
                                                        onChange={e => {
                                                            const value = e.target.valueAsNumber;
                                                            if (
                                                                !e.target.value ||
                                                                (Number.isFinite(value) && (key === 'scale' ? value > 0 : Number.isInteger(value) && value >= 0 && value <= 12))
                                                            )
                                                                setOptions({ valueFormat: { ...format, [key]: e.target.value ? value : undefined } });
                                                        }}
                                                    />
                                                </label>
                                            ))}
                                            {(['prefix', 'suffix'] as const).map(key => (
                                                <label key={key} className="grid min-w-0 gap-1.5 text-sm">
                                                    {t(key === 'prefix' ? 'Prefix' : 'Suffix')}
                                                    <Input
                                                        maxLength={40}
                                                        value={format[key] ?? ''}
                                                        onChange={e => setOptions({ valueFormat: { ...format, [key]: e.target.value } })}
                                                    />
                                                </label>
                                            ))}
                                        </div>
                                        <FieldSelect
                                            label={t('Palette')}
                                            value={options.colorPreset ?? ''}
                                            items={[
                                                ...(aggregateMetrics ? [] : [{ key: '', label: t('AxisTypes.auto') }]),
                                                ...CHART_PALETTES.map(key => ({ key, label: t(`Colors.${key}`) })),
                                            ]}
                                            onChange={key => setOptions({ colorPreset: CHART_PALETTES.find(color => color === key) })}
                                        />
                                    </fieldset>
                                </AccordionContent>
                            </AccordionItem>
                        </Accordion>
                    </div>
                    <div
                        className={cn(
                            'min-h-0 min-w-0 overflow-auto bg-muted/30 p-3 [--chart-editor-plot-height:16rem] sm:p-5 md:flex md:flex-col md:[--chart-editor-plot-height:clamp(16rem,46dvh,28rem)]',
                            showMobilePreview ? 'flex flex-col' : 'hidden',
                        )}
                    >
                        <div className="my-auto w-full min-w-0 shrink-0 rounded-lg border bg-background p-1 sm:p-2">
                            {invalid ? (
                                <p role="status" className="grid min-h-48 place-items-center px-5 text-center text-sm text-muted-foreground">
                                    {t(invalid)}
                                </p>
                            ) : (
                                preview(draft)
                            )}
                        </div>
                    </div>
                </div>
                <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-background px-3 py-2.5 sm:px-5">
                    {error && (
                        <p role="alert" className="w-full text-sm text-destructive">
                            {error}
                        </p>
                    )}
                    <Button variant="ghost" className="mr-auto gap-1.5 px-2 text-muted-foreground" disabled={busy} onClick={() => void save(true)}>
                        <RotateCcw aria-hidden="true" className="size-3.5" />
                        {t('Reset')}
                    </Button>
                    <Button variant="outline" disabled={busy} onClick={onClose}>
                        {t('Cancel')}
                    </Button>
                    <Button disabled={busy} onClick={() => void save(false)}>
                        {t(busy ? 'Saving' : 'Save')}
                    </Button>
                </footer>
            </DialogContent>
        </Dialog>
    );
}

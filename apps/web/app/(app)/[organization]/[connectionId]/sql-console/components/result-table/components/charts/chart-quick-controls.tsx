'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Check, ChevronsUpDown } from 'lucide-react';
import type { ResultAutoChartMetricOption } from '@dory/analysis/core/result-chart-profile';
import { CHART_TYPES, type ChartPresentation } from '@dory/shared/types/chat-chart';
import { chartFieldMapping, multiSeries } from '@/components/charts/chart-field-mapping';
import { NONE_VALUE } from '@/components/charts/chart-shared';
import { ComboboxSubmenu, type ComboboxSubmenuGroup, type ComboboxSubmenuOption } from '@/components/ui/combobox-submenu';
import { cn } from '@/registry/new-york-v4/lib/utils';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/registry/new-york-v4/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/registry/new-york-v4/ui/select';

function ChartCombobox(props: { label: string; value: string; onValueChange: (value: string) => void; options: Array<{ value: string; label: string }>; disabled?: boolean }) {
    const { label, value, onValueChange, options, disabled = false } = props;
    const t = useTranslations('DoryUI.Select');
    const [open, setOpen] = useState(false);
    const selected = options.find(option => option.value === value) ?? null;
    const displayLabel = selected?.label ?? label;

    return (
        <div className="flex shrink-0 items-center gap-1">
            <span className="mr-1 text-[11px] font-medium text-muted-foreground/80">{label}</span>
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger asChild>
                    <Button
                        type="button"
                        variant="outline"
                        role="combobox"
                        aria-label={label}
                        aria-expanded={open}
                        size="control"
                        disabled={disabled}
                        className="min-w-[96px] max-w-40 justify-between border bg-background/50 text-muted-foreground shadow-none hover:bg-background/70"
                    >
                        <span className="truncate">{displayLabel}</span>
                        <ChevronsUpDown className="ml-2 h-3.5 w-3.5 shrink-0 opacity-80" />
                    </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-64 p-0">
                    <Command>
                        <CommandInput placeholder={t('SearchPlaceholder')} className="h-9 text-xs" />
                        <CommandList className="max-h-64">
                            <CommandEmpty>{t('Empty')}</CommandEmpty>
                            <CommandGroup>
                                {options.map(option => (
                                    <CommandItem
                                        key={option.value}
                                        value={`${option.label} ${option.value}`}
                                        onSelect={() => {
                                            onValueChange(option.value);
                                            setOpen(false);
                                        }}
                                        className="text-xs"
                                    >
                                        <span className="truncate">{option.label}</span>
                                        <Check className={cn('ml-auto h-3.5 w-3.5', value === option.value ? 'opacity-100' : 'opacity-0')} />
                                    </CommandItem>
                                ))}
                            </CommandGroup>
                        </CommandList>
                    </Command>
                </PopoverContent>
            </Popover>
        </div>
    );
}

function MetricComboboxSubmenu(props: {
    value: string;
    columnNames: string[];
    metricOptions: ResultAutoChartMetricOption[];
    onValueChange: (value: string) => void;
    disabled?: boolean;
}) {
    const { value, columnNames, metricOptions, onValueChange, disabled = false } = props;
    const t = useTranslations('DoryUI');
    const metricLabel = (option: ResultAutoChartMetricOption) => (option.kind === 'count' ? t('ChartResult.Count') : t(`ChartResult.Aggregations.${option.kind}`));
    const standaloneOptions = metricOptions
        .filter(option => !option.column)
        .map<ComboboxSubmenuOption>(option => ({
            value: option.key,
            label: metricLabel(option),
            keywords: [option.key, option.label],
        }));

    const groupOptions = columnNames
        .map<ComboboxSubmenuGroup | null>(columnName => {
            const children = metricOptions
                .filter(option => option.column === columnName)
                .map<ComboboxSubmenuOption>(option => ({
                    value: option.key,
                    label: metricLabel(option),
                    keywords: [option.key, option.label, metricLabel(option)],
                }));

            if (children.length === 0) {
                return null;
            }

            return {
                value: columnName,
                label: columnName,
                keywords: [columnName],
                children,
            };
        })
        .filter((group): group is ComboboxSubmenuGroup => Boolean(group));

    return (
        <ComboboxSubmenu
            label="Y"
            value={value}
            standaloneOptions={standaloneOptions}
            groupOptions={groupOptions}
            onValueChange={onValueChange}
            disabled={disabled}
            triggerPlaceholder="Y"
            searchPlaceholder={t('Select.SearchPlaceholder')}
            leftEmptyText={t('Select.Empty')}
            rightEmptyText={t('Select.Empty')}
            rightPlaceholderText={t('ChartResult.ChooseAggregation')}
        />
    );
}

export function ChartQuickControls({
    chart,
    columns,
    numericColumns,
    metrics,
    onChange,
}: {
    chart: ChartPresentation;
    columns: string[];
    numericColumns: string[];
    metrics: ResultAutoChartMetricOption[];
    onChange: (next: ChartPresentation) => void;
}) {
    const t = useTranslations('DoryUI.ChartResult');
    const type = chart.chartType;
    const { fields, metricChoices, changeAxes, mapFields } = chartFieldMapping(chart, chart, columns, numericColumns, metrics, onChange);
    const types = CHART_TYPES.filter(key => key === type || (fields(key).length > 0 && (key !== 'heatmap' || columns.length > 1)));
    const columnOptions = (names: string[]) => names.map(value => ({ value, label: value }));
    const groups = columnOptions(columns.filter(column => column !== chart.xKey));
    const metric = chart.yKeys?.[0]?.key ?? '';
    const changeMetric = (key: string) => mapFields(type, chart.xKey, chart.groupKey, [{ key }]);
    return (
        <>
            <div className="flex shrink-0 items-center gap-1">
                <span className="mr-1 text-[11px] font-medium text-muted-foreground/80">{t('ChartView')}</span>
                <Select
                    value={type}
                    onValueChange={value => {
                        const next = types.find(key => key === value);
                        if (next) changeAxes(next, chart.xKey);
                    }}
                >
                    <SelectTrigger
                        aria-label={t('ChartType')}
                        size="control"
                        className="min-w-[92px] justify-between border bg-background/50 text-muted-foreground shadow-none hover:bg-background/70"
                    >
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start">
                        {types.map(key => (
                            <SelectItem key={key} value={key}>
                                {t(`Types.${key}`)}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
            <ChartCombobox label="X" value={chart.xKey ?? ''} onValueChange={x => changeAxes(type, x)} options={columnOptions(fields(type))} disabled={!fields(type).length} />
            {type === 'histogram' ? (
                <div className="text-[11px] text-muted-foreground">Y = {t('Count')}</div>
            ) : type === 'scatter' ? (
                <ChartCombobox
                    label="Y"
                    value={metric}
                    onValueChange={changeMetric}
                    options={metricChoices.map(item => ({ value: item.key, label: item.label }))}
                    disabled={!metricChoices.length}
                />
            ) : (
                <MetricComboboxSubmenu value={metric} columnNames={columns} metricOptions={metrics} onValueChange={changeMetric} disabled={!metrics.length} />
            )}
            {(multiSeries(type) || type === 'heatmap') && (
                <ChartCombobox
                    label={t('GroupLabel')}
                    value={chart.groupKey ?? NONE_VALUE}
                    options={type === 'heatmap' ? groups : [{ value: NONE_VALUE, label: t('None') }, ...groups]}
                    disabled={!groups.length}
                    onValueChange={group => mapFields(type, chart.xKey, group === NONE_VALUE ? undefined : group)}
                />
            )}
        </>
    );
}

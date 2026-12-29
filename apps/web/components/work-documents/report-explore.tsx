'use client';

import { useMemo, useState } from 'react';
import type { WorkEvidence } from '@dory/shared/types/work-document';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Input } from '@/registry/new-york-v4/ui/input';
import { SelectItem } from '@/registry/new-york-v4/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { ListFilter, Calculator } from 'lucide-react';

import { dimensions, numericColumns, simulateMargin, type ReportFilter, type Scenario } from '@/lib/work-documents/report-explore';

import { ReportSelect } from './report-select';

export function ReportFilters({
    scopeLabel,
    sources,
    filters,
    onChange,
    fields: custom,
}: {
    scopeLabel: string;
    fields?: { column: string; label: string; date: boolean; values: string[] }[];
    sources: WorkEvidence[];
    filters: ReportFilter[];
    onChange: (next: ReportFilter[]) => void;
}) {
    const t = useTranslations('ReportExplore');
    const fields = useMemo(() => custom ?? dimensions(sources).map(field => ({ ...field, label: field.column })), [sources, custom]);
    if (!fields.length) return null;
    return (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-2 font-medium whitespace-nowrap text-muted-foreground">
                {scopeLabel}
                <ListFilter className="size-4" aria-label={t('filter')} />
            </span>
            {fields.map(({ column, date, values, label }) => {
                const filter = filters.find(f => f.column === column) ?? { column, values: [] };
                const update = (next: ReportFilter) => onChange([...filters.filter(f => f.column !== column), ...(next.values.length || next.from || next.through ? [next] : [])]);
                const selected = filter.values.length || filter.from || filter.through;
                return (
                    <Popover key={column}>
                        <PopoverTrigger asChild>
                            <Button size="sm" variant={selected ? 'secondary' : 'outline'} className="h-7 max-w-64 text-xs">
                                <span className="truncate">
                                    {label}
                                    {selected ? ' · ' + (date ? [filter.from, filter.through].join(' – ') : filter.values.join(', ')) : ''}
                                </span>
                            </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-64 space-y-2" align="start">
                            <div className="flex items-center justify-between gap-2">
                                <strong className="truncate text-sm">{label}</strong>
                                <Button variant="ghost" size="sm" onClick={() => update({ column, values: [] })}>
                                    {t('reset')}
                                </Button>
                            </div>
                            {date ? (
                                <div className="space-y-1 text-xs">
                                    <label>
                                        {t('from')}
                                        <Input
                                            type="date"
                                            value={filter.from ?? ''}
                                            max={filter.through || undefined}
                                            onChange={e => update({ ...filter, from: e.target.value || undefined })}
                                        />
                                    </label>
                                    <label>
                                        {t('through')}
                                        <Input
                                            type="date"
                                            value={filter.through ?? ''}
                                            min={filter.from || undefined}
                                            onChange={e => update({ ...filter, through: e.target.value || undefined })}
                                        />
                                    </label>
                                </div>
                            ) : (
                                <div className="max-h-64 overflow-y-auto">
                                    {values.map(value => (
                                        <label key={value} className="flex items-center gap-2 rounded p-1.5 text-sm hover:bg-muted">
                                            <input
                                                type="checkbox"
                                                className="accent-primary"
                                                checked={filter.values.includes(value)}
                                                onChange={e => update({ column, values: e.target.checked ? [...filter.values, value] : filter.values.filter(v => v !== value) })}
                                            />
                                            <span className="break-all">{value}</span>
                                        </label>
                                    ))}
                                </div>
                            )}
                        </PopoverContent>
                    </Popover>
                );
            })}
            {filters.length > 0 && (
                <>
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => onChange([])}>
                        {t('reset')}
                    </Button>
                    <span className="text-muted-foreground">{t('temporary')}</span>
                </>
            )}
        </div>
    );
}

export function ScenarioPanel({ source, initial, onSave }: { source: WorkEvidence; initial?: Scenario; onSave?: (config?: Scenario) => void }) {
    const t = useTranslations('ReportExplore');
    const locale = useLocale();
    const [edit, setEdit] = useState<Scenario>(initial ?? { revenue: '', cost: '', costType: 'cost' });
    const [price, setPrice] = useState(0);
    const [cost, setCost] = useState(0);
    const config = onSave ? edit : initial;
    const columns = useMemo(() => numericColumns(source), [source]);
    if (!config || (onSave && columns.length < 2 && !initial)) return null;
    const result = simulateMargin(source, config, price, cost);
    const percent = new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const amount = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const slider = (label: string, value: number, set: (n: number) => void) => (
        <label className="flex min-w-0 flex-col gap-1">
            <span className="flex justify-between gap-1">
                {label}
                <strong>
                    {value > 0 ? '+' : ''}
                    {value}%
                </strong>
            </span>
            <input type="range" className="w-full accent-primary" aria-label={label} min="-50" max="50" step="1" value={value} onChange={e => set(e.currentTarget.valueAsNumber)} />
        </label>
    );
    const selectColumn = (key: 'revenue' | 'cost') => (
        <ReportSelect
            aria-label={t(key)}
            className="h-8 min-w-0 text-xs"
            value={edit[key] ? 'field:' + edit[key] : ''}
            onValueChange={v => setEdit({ ...edit, [key]: v.slice(6) })}
        >
            <SelectItem value="__none">{t(key)}</SelectItem>
            {columns.map(column => (
                <SelectItem value={'field:' + column} key={column}>
                    {column}
                </SelectItem>
            ))}
        </ReportSelect>
    );
    return (
        <details className="mt-3 rounded-md border bg-muted/30 p-3 text-xs" open={!!initial} data-testid="report-scenario">
            <summary className="cursor-pointer font-medium">
                <Calculator className="mx-1 inline size-3.5" />
                {t('scenario')}
            </summary>
            {onSave && (
                <div className="mt-3 space-y-2">
                    <p className="text-muted-foreground">{t('additive')}</p>
                    <div className="flex flex-wrap gap-2">
                        {selectColumn('revenue')}
                        <ReportSelect
                            className="h-8 text-xs"
                            value={edit.costType}
                            aria-label={t('second')}
                            onValueChange={v => setEdit({ ...edit, costType: v === 'profit' ? 'profit' : 'cost' })}
                        >
                            <SelectItem value="cost">{t('cost')}</SelectItem>
                            <SelectItem value="profit">{t('profit')}</SelectItem>
                        </ReportSelect>
                        {selectColumn('cost')}
                        <Button size="sm" variant="outline" disabled={!result} onClick={() => onSave(edit)}>
                            {t('apply')}
                        </Button>
                        {initial && (
                            <Button size="sm" variant="ghost" onClick={() => onSave()}>
                                {t('remove')}
                            </Button>
                        )}
                    </div>
                </div>
            )}
            {result ? (
                <div className="mt-3 space-y-3 tabular-nums">
                    <div className="break-words text-muted-foreground">
                        {t('revenue')} · {config.revenue} / {t(config.costType)} · {config.cost} · {t('volume')}
                    </div>
                    <div className="grid gap-3">
                        {slider(t('price'), price, setPrice)}
                        {slider(t('costChange'), cost, setCost)}
                    </div>
                    <div className="flex flex-wrap gap-x-5 gap-y-2" aria-live="polite">
                        <div>
                            {t('actual')}
                            <strong className="block text-lg">{percent.format(result.actual)}</strong>
                        </div>
                        <div>
                            {t('margin')}
                            <strong className="block text-lg text-primary">{percent.format(result.margin)}</strong>
                        </div>
                        <div>
                            {t('simProfit')}
                            <strong className="block text-lg">{amount.format(result.profit)}</strong>
                        </div>
                    </div>
                    {!onSave && (
                        <div className="flex flex-wrap items-center gap-2 text-muted-foreground">
                            <Button
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() => {
                                    setPrice(0);
                                    setCost(0);
                                }}
                            >
                                {t('reset')}
                            </Button>
                            {t('temporary')}
                        </div>
                    )}
                </div>
            ) : (
                <div className="mt-2 text-muted-foreground">{t('unavailable')}</div>
            )}
        </details>
    );
}

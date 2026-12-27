'use client';

import { useState } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/registry/new-york-v4/ui/dialog';
import { Input } from '@/registry/new-york-v4/ui/input';
import { SelectItem } from '@/registry/new-york-v4/ui/select';
import { newTokenId } from '@dory/shared/id';
import type {
    DashboardBinding,
    DashboardFilter,
    DashboardMetric,
    DashboardPage,
    ReportLayouts,
    ReportPlacement,
    WorkDocumentContent,
    WorkVisual,
} from '@dory/shared/types/work-document';
import { ArrowUp, Eye, EyeOff, Plus, Settings2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { dashboardBindingSchema, dashboardFiltersSchema, dashboardPagesSchema, evidenceSource } from '@/lib/work-documents/report-dashboard';
import type { LayoutItem } from '@/lib/work-documents/report-layout';
import { ReportSelect } from './report-select';

export function Options({
    label,
    value,
    values,
    change,
    empty,
}: {
    label: string;
    value?: string;
    values: Array<[string, string]>;
    change: (next: string) => void;
    empty?: string;
}) {
    return (
        <div className="grid min-w-0 gap-1 text-xs">
            <span className="truncate">{label}</span>
            <ReportSelect value={value ?? ''} aria-label={label} onValueChange={change} className="h-8 w-full min-w-0 text-xs">
                {empty && <SelectItem value="__none">{empty}</SelectItem>}
                {values.map(([id, text]) => (
                    <SelectItem key={id} value={id}>
                        {text}
                    </SelectItem>
                ))}
            </ReportSelect>
        </div>
    );
}
const columnsOf = (columns: string[]): Array<[string, string]> => columns.filter(Boolean).map(column => [column, column]);
const csv = (text: string) => [
    ...new Set(
        text
            .split(',')
            .map(name => name.trim())
            .filter(Boolean),
    ),
];
type Props = { content: WorkDocumentContent; pages: DashboardPage[]; filters: DashboardFilter[] };
export function DashboardEditor({ content, pages, filters, items, onSave }: { items: LayoutItem[]; onSave: (next: ReportLayouts) => void } & Props) {
    const t = useTranslations('ReportDashboard');
    const [open, setOpen] = useState(false);
    const [tabs, setTabs] = useState(pages);
    const [fields, setFields] = useState(filters);
    const [invalid, setInvalid] = useState(false);
    const columns = [...new Set(content.evidence.flatMap(e => e.columns))];
    const setFilter = (i: number, patch: Partial<DashboardFilter>) => setFields(fields.map((item, index) => (index === i ? { ...item, ...patch } : item)));
    const save = () => {
        if (!dashboardPagesSchema.safeParse(tabs).success || !dashboardFiltersSchema.safeParse(fields).success) {
            setInvalid(true);
            return;
        }
        const placements = items.map(({ placement }) => {
            const pageId = placement.pageId ?? pages[0].id;
            return { ...placement, pageId: tabs.some(tab => tab.id === pageId) ? pageId : tabs[0].id };
        });
        onSave({ ...(content.layouts ?? { version: 1, defaultLayout: 'dashboard' }), dashboard: placements, dashboardPages: tabs, dashboardFilters: fields });
        setOpen(false);
    };
    return (
        <Dialog
            open={open}
            onOpenChange={next => {
                if (next) {
                    setTabs(pages);
                    setFields(filters);
                    setInvalid(false);
                }
                setOpen(next);
            }}
        >
            <DialogTrigger asChild>
                <Button size="sm" variant="outline" className="h-7 text-xs" data-testid="report-dashboard-config">
                    <Settings2 />
                    {t('configure')}
                </Button>
            </DialogTrigger>
            <DialogContent className="flex max-h-[90dvh] flex-col sm:max-w-3xl">
                <DialogHeader>
                    <DialogTitle>{t('configure')}</DialogTitle>
                </DialogHeader>
                <div className="min-h-0 space-y-3 overflow-y-auto px-1">
                    <h3 className="text-sm font-medium">{t('pages')}</h3>
                    {tabs.map((page, i) => (
                        <div key={page.id} className="flex items-center gap-1">
                            <Button
                                variant="ghost"
                                size="icon"
                                disabled={i === 0}
                                aria-label={t('move')}
                                onClick={() => {
                                    const order = [...tabs];
                                    order.splice(i - 1, 0, ...order.splice(i, 1));
                                    setTabs(order);
                                }}
                            >
                                <ArrowUp />
                            </Button>
                            <Input
                                aria-label={t('page')}
                                value={page.label}
                                maxLength={128}
                                onChange={event => setTabs(tabs.map(item => (item.id === page.id ? { ...page, label: event.target.value } : item)))}
                            />
                            <Button
                                variant="ghost"
                                size="icon"
                                aria-label={t('toggle')}
                                aria-pressed={!!page.hidden}
                                onClick={() => setTabs(tabs.map(item => (item.id === page.id ? { ...page, hidden: !page.hidden } : item)))}
                            >
                                {page.hidden ? <EyeOff /> : <Eye />}
                            </Button>
                            <Button
                                variant="ghost"
                                size="icon"
                                aria-label={t('remove')}
                                disabled={
                                    tabs.length === 1 || items.some(item => (item.placement.pageId ?? pages[0].id) === page.id) || fields.some(field => field.pageId === page.id)
                                }
                                onClick={() => setTabs(tabs.filter(item => item.id !== page.id))}
                            >
                                <X />
                            </Button>
                        </div>
                    ))}
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={tabs.length >= 20}
                        data-testid="report-dashboard-add-page"
                        onClick={() => setTabs([...tabs, { id: newTokenId(), label: t('page') + ' ' + (tabs.length + 1) }])}
                    >
                        <Plus />
                        {t('page')}
                    </Button>
                    <h3 className="text-sm font-medium">{t('filters')}</h3>
                    {fields.map((field, i) => (
                        <div key={field.id} className="space-y-2 rounded-lg border p-3">
                            <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                                <label className="text-xs">
                                    {t('label')}
                                    <Input value={field.label} onChange={event => setFilter(i, { label: event.target.value })} />
                                </label>
                                <Options label={t('column')} value={field.column} values={columnsOf(columns)} change={column => setFilter(i, { column })} />
                                <Options
                                    label={t('type')}
                                    value={field.kind}
                                    values={[
                                        ['category', t('category')],
                                        ['date', t('date')],
                                    ]}
                                    change={kind =>
                                        setFilter(i, { kind: kind as DashboardFilter['kind'], from: undefined, through: undefined, allowed: undefined, defaults: undefined })
                                    }
                                />
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    aria-label={t('remove')}
                                    onClick={() =>
                                        setFields(fields.filter(item => item.id !== field.id).map(item => (item.parentId === field.id ? { ...item, parentId: undefined } : item)))
                                    }
                                >
                                    <X />
                                </Button>
                            </div>
                            <div className="grid grid-cols-2 items-end gap-2 sm:grid-cols-4">
                                <Options
                                    label={t('scope')}
                                    value={field.pageId}
                                    empty={t('global')}
                                    values={tabs.map(tab => [tab.id, tab.label])}
                                    change={id => setFilter(i, { pageId: id || undefined, parentId: undefined })}
                                />
                                <Options
                                    label={t('parent')}
                                    value={field.parentId}
                                    empty={t('none')}
                                    values={fields
                                        .slice(0, i)
                                        .filter(parent => !parent.pageId || parent.pageId === field.pageId)
                                        .map(parent => [parent.id, parent.label])}
                                    change={id => setFilter(i, { parentId: id || undefined })}
                                />
                                {field.kind === 'date'
                                    ? (['from', 'through'] as const).map(key => (
                                          <label key={key} className="text-xs">
                                              {t(key)}
                                              <Input type="date" value={field[key] ?? ''} onChange={event => setFilter(i, { [key]: event.target.value || undefined })} />
                                          </label>
                                      ))
                                    : (['allowed', 'defaults'] as const).map(key => (
                                          <label key={key} className="text-xs">
                                              {t(key)}
                                              <Input defaultValue={field[key]?.join(', ')} onChange={event => setFilter(i, { [key]: csv(event.target.value) })} />
                                          </label>
                                      ))}
                            </div>
                        </div>
                    ))}
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={!columns.length || fields.length >= 20}
                        onClick={() => setFields([...fields, { id: newTokenId(), label: columns[0], column: columns[0], kind: 'category' }])}
                    >
                        <Plus />
                        {t('filter')}
                    </Button>
                </div>
                {invalid && (
                    <p role="alert" className="text-destructive text-sm">
                        {t('invalid')}
                    </p>
                )}
                <DialogFooter>
                    <Button variant="outline" onClick={() => setOpen(false)}>
                        {t('cancel')}
                    </Button>
                    <Button data-testid="report-dashboard-save-pages" onClick={save}>
                        {t('apply')}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

export function PlacementEditor({
    content,
    pages,
    filters,
    visual,
    placement,
    update,
}: Props & { visual?: WorkVisual; placement: ReportPlacement; update: (next: Partial<ReportPlacement>) => void }) {
    const t = useTranslations('ReportDashboard');
    const [settings, setSettings] = useState<DashboardBinding>({});
    const [open, setOpen] = useState(false);
    const [invalid, setInvalid] = useState(false);
    const source = visual && evidenceSource(content, visual, settings.sourceVisualId);
    const columns = source?.columns ?? [];
    const detail = visual && evidenceSource(content, visual, settings.drill?.detailVisualId ?? settings.sourceVisualId);
    const pageId = placement.pageId ?? pages[0].id;
    const metric = settings.metric;
    const mode = metric?.mode;
    const save = () => {
        if (
            !dashboardBindingSchema.safeParse(settings).success ||
            (settings.drill && settings.drill.columns.some(column => !detail?.columns.includes(column))) ||
            (metric && metric.mode !== 'count' && (!columns.includes(metric.numerator) || (metric.denominator !== undefined && !columns.includes(metric.denominator))))
        ) {
            setInvalid(true);
            return;
        }
        update({ binding: settings });
        setOpen(false);
    };
    return (
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t pt-2">
            {pages.length > 1 && <Options label={t('page')} value={pageId} values={pages.map(page => [page.id, page.label])} change={id => update({ pageId: id })} />}
            {visual && (
                <Dialog
                    open={open}
                    onOpenChange={next => {
                        if (next) {
                            setSettings(placement.binding ?? {});
                            setInvalid(false);
                        }
                        setOpen(next);
                    }}
                >
                    <DialogTrigger asChild>
                        <Button size="sm" className="h-7 text-xs" variant="outline" data-testid="report-binding-editor">
                            {t('binding')}
                        </Button>
                    </DialogTrigger>
                    <DialogContent className="flex max-h-[85dvh] flex-col">
                        <DialogHeader>
                            <DialogTitle>
                                {visual.title} · {t('binding')}
                            </DialogTitle>
                        </DialogHeader>
                        <div className="min-h-0 space-y-4 overflow-y-auto px-1">
                            <label className="block space-y-1 text-xs">
                                {t('grain')}
                                <Input
                                    data-testid="report-grain"
                                    maxLength={128}
                                    value={settings.grain ?? ''}
                                    placeholder={t('grainHint')}
                                    onChange={event => setSettings({ ...settings, grain: event.target.value || undefined })}
                                />
                            </label>
                            {visual.type === 'metric' && (
                                <div className="grid gap-2 sm:grid-cols-2">
                                    <Options
                                        label={t('metric')}
                                        empty={t('fixed')}
                                        value={mode}
                                        values={(['sum', 'count', 'ratio', 'margin'] as const).map(m => [m, t(m)])}
                                        change={m =>
                                            setSettings(
                                                m
                                                    ? { ...settings, metric: { mode: m as DashboardMetric['mode'], numerator: columns[0] ?? 'count' } }
                                                    : { ...settings, metric: undefined, sourceVisualId: undefined },
                                            )
                                        }
                                    />
                                    {metric && (
                                        <Options
                                            label={t('source')}
                                            empty={t('self')}
                                            value={settings.sourceVisualId}
                                            values={content.visuals.filter(v => v.id !== visual.id).map(v => [v.id, v.title])}
                                            change={id =>
                                                setSettings({
                                                    ...settings,
                                                    sourceVisualId: id || undefined,
                                                    filters: undefined,
                                                    metric: { mode: metric.mode, numerator: evidenceSource(content, visual, id)?.columns[0] ?? 'count' },
                                                })
                                            }
                                        />
                                    )}
                                    {metric && mode !== 'count' && (
                                        <Options
                                            label={t('numerator')}
                                            value={metric.numerator}
                                            values={columnsOf(columns)}
                                            change={numerator => setSettings({ ...settings, metric: { ...metric, numerator } })}
                                        />
                                    )}
                                    {metric && (mode === 'margin' || mode === 'ratio') && (
                                        <Options
                                            label={mode === 'margin' ? t('cost') : t('denominator')}
                                            empty={t('choose')}
                                            value={metric.denominator}
                                            values={columnsOf(columns)}
                                            change={denominator => setSettings({ ...settings, metric: { ...metric, denominator } })}
                                        />
                                    )}
                                </div>
                            )}
                            <div className="grid grid-cols-2 gap-2">
                                {filters
                                    .filter(field => !field.pageId || field.pageId === pageId)
                                    .map(field => {
                                        const selected =
                                            settings.filters?.find(item => item.filterId === field.id)?.column ??
                                            (!settings.filters && columns.includes(field.column) ? field.column : '');
                                        return (
                                            <Options
                                                key={field.id}
                                                label={field.label}
                                                value={selected}
                                                empty={t('unaffected')}
                                                values={columnsOf(columns)}
                                                change={column => {
                                                    const base =
                                                        settings.filters ??
                                                        filters.filter(f => columns.includes(f.column)).map(item => ({ filterId: item.id, column: item.column }));
                                                    setSettings({
                                                        ...settings,
                                                        filters: [...base.filter(item => item.filterId !== field.id), ...(column ? [{ filterId: field.id, column }] : [])],
                                                    });
                                                }}
                                            />
                                        );
                                    })}
                            </div>
                            <Options
                                label={t('detail')}
                                empty={t('self')}
                                value={settings.drill?.detailVisualId}
                                values={content.visuals.filter(item => item.type === 'table' && item.id !== visual.id).map(item => [item.id, item.title])}
                                change={id => setSettings({ ...settings, drill: { detailVisualId: id || undefined, columns: [] } })}
                            />
                            <div className="space-y-2">
                                <div className="text-xs">{t('drill')}</div>
                                <div className="flex flex-wrap gap-1">
                                    {detail?.columns.map(column => {
                                        const path = settings.drill?.columns ?? [];
                                        const index = path.indexOf(column);
                                        return (
                                            <Button
                                                key={column}
                                                variant={index < 0 ? 'outline' : 'secondary'}
                                                size="sm"
                                                className="h-7 text-xs"
                                                onClick={() => {
                                                    const next = index < 0 ? [...path, column] : path.filter(value => value !== column);
                                                    setSettings({ ...settings, drill: next.length ? { ...settings.drill, columns: next } : undefined });
                                                }}
                                            >
                                                {index < 0 ? '' : index + 1 + ' · '}
                                                {column}
                                            </Button>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>
                        {invalid && (
                            <p role="alert" className="text-destructive text-sm">
                                {t('invalid')}
                            </p>
                        )}
                        <DialogFooter>
                            <Button variant="outline" onClick={() => setOpen(false)}>
                                {t('cancel')}
                            </Button>
                            <Button onClick={save}>{t('apply')}</Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            )}
        </div>
    );
}

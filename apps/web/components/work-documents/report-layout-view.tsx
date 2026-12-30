'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useDraggable, useDroppable } from '@dnd-kit/core';
import type { ReportLayout, ReportLayouts, ReportPlacement, WorkDocumentContent, WorkVisual } from '@dory/shared/types/work-document';
import {
    ArrowDown,
    ArrowUp,
    ChevronLeft,
    ChevronRight,
    Eye,
    EyeOff,
    FileText,
    GripVertical,
    LayoutDashboard,
    Maximize2,
    MessageCirclePlus,
    Presentation,
    SeparatorHorizontal,
    StretchHorizontal,
} from 'lucide-react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import type { AutomationView } from '@dory/shared/types/report-automation';
import { workRequest } from '@/lib/work-documents/client';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/registry/new-york-v4/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { cn } from '@/registry/new-york-v4/lib/utils';

import { useSnapshotLayout } from './report-snapshot-context';
import { DashboardCard, dashboardTableRows, type DashboardState, reportCardClass, useDashboard, type ReaderContext } from './report-dashboard';
import { DashboardEditor, PlacementEditor } from './report-dashboard-editor';
import { SimulationEditor, SimulationPanel } from './report-simulation';
import { resolvedReport } from '@/lib/work-documents/report-core';
import {
    moveReportSlide,
    reportColumns,
    reportLayoutItems,
    reportPairRatio,
    reportRows,
    reportSlides,
    unifiedSlides,
    visibleReportItem,
    type LayoutItem,
} from '@/lib/work-documents/report-layout';

import { ScenarioPanel } from './report-explore';
import { ReportBlockView, ReportVisual } from './report-body';
import { ReportCanvasDnd } from './report-canvas-dnd';

export type ReportPrompt = (visualId: string, mode: 'ask' | 'edit', newWork?: boolean) => void;
type Actions = {
    onPrompt?: ReportPrompt;
    canEdit?: boolean;
    onSql?: (origin: { artifactId: string; componentId: string }) => void;
    onEvidence?: (id: string) => void;
};

export function VisualActions({ visual, onPrompt, canEdit, onSql, onEvidence }: Actions & { visual: WorkVisual }) {
    const t = useTranslations('ReportLayouts');
    const e = useTranslations('WorkDocuments.Evidence');
    if (!onPrompt && !onSql && !onEvidence) return null;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={
                    <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 shrink-0 text-muted-foreground"
                        title={t('actions', { name: visual.title })}
                        aria-label={t('actions', { name: visual.title })}
                        data-testid="report-visual-actions"
                    />
                }
            >
                <MessageCirclePlus className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                {onPrompt && <DropdownMenuItem onClick={() => onPrompt(visual.id, 'ask')}>{t('ask')}</DropdownMenuItem>}
                {onPrompt && canEdit && <DropdownMenuItem onClick={() => onPrompt(visual.id, 'edit')}>{t('edit')}</DropdownMenuItem>}
                {onPrompt && <DropdownMenuItem onClick={() => onPrompt(visual.id, 'ask', true)}>{t('newWork')}</DropdownMenuItem>}
                {onEvidence && <DropdownMenuItem onClick={() => onEvidence(visual.evidenceId)}>{t('evidence')}</DropdownMenuItem>}
                {onSql && <DropdownMenuItem onClick={() => onSql({ artifactId: visual.evidenceId, componentId: visual.id })}>{e('OpenWorkspace')}</DropdownMenuItem>}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

const layoutIcons = { document: FileText, dashboard: LayoutDashboard, slides: Presentation };
export function ReportLayoutPicker({ layout, onChange }: { layout: ReportLayout; onChange: (layout: ReportLayout) => void }) {
    const interactive = useWorkReportStage('P3');
    const t = useTranslations('ReportLayouts');
    return (
        <div role="group" aria-label={t('layout')} className="inline-flex flex-wrap items-center gap-0.5 rounded-md bg-muted p-0.5">
            {(['document', 'dashboard', 'slides'] as const).map(key => {
                if (!interactive && key === 'slides') return null;
                const Icon = layoutIcons[key];
                return (
                    <Button
                        type="button"
                        size="sm"
                        key={key}
                        data-testid={'report-layout-' + key}
                        variant="ghost"
                        aria-pressed={layout === key}
                        className={cn('h-7 gap-1 px-2 text-xs text-muted-foreground', layout === key && 'bg-background text-foreground shadow-xs hover:bg-background')}
                        onClick={() => onChange(key === 'slides' && layout === 'slides' ? 'document' : key)}
                    >
                        <Icon className="size-3.5" />
                        {t(key)}
                    </Button>
                );
            })}
        </div>
    );
}

function ArrangeItem({
    item,
    layout,
    first,
    last,
    move,
    update,
    children,
}: {
    item: LayoutItem;
    layout: ReportLayout;
    first: boolean;
    last: boolean;
    move: (direction: number) => void;
    update: (value: Partial<ReportPlacement>) => void;
    children: ReactNode;
}) {
    const t = useTranslations('ReportLayouts');
    const { placement, block } = item;
    const drag = useDraggable({ id: placement.id, data: { item: { kind: 'block', blockId: placement.id, title: block.title } } });
    const drop = useDroppable({ id: placement.id, data: { target: { kind: 'gap', anchorId: placement.id, position: 'before' } } });
    const width = placement.span ?? 4;
    const icon = 'size-7 shrink-0';
    return (
        <div
            ref={drop.setNodeRef}
            className={cn('h-full min-w-0 rounded-lg border bg-card text-card-foreground', drop.isOver && 'ring-2 ring-primary', drag.isDragging && 'opacity-50')}
        >
            <div className="flex flex-wrap items-center gap-0.5 border-b p-1 text-xs text-muted-foreground">
                <Button
                    ref={drag.setNodeRef}
                    {...drag.attributes}
                    {...drag.listeners}
                    size="icon"
                    variant="ghost"
                    className={cn(icon, 'touch-none cursor-grab')}
                    aria-label={t('drag')}
                    title={t('drag')}
                >
                    <GripVertical />
                </Button>
                <Button className={icon} size="icon" variant="ghost" disabled={first} aria-label={t('previous')} title={t('previous')} onClick={() => move(-1)}>
                    <ArrowUp />
                </Button>
                <Button className={icon} size="icon" variant="ghost" disabled={last} aria-label={t('next')} title={t('next')} onClick={() => move(1)}>
                    <ArrowDown />
                </Button>
                {layout !== 'document' && (
                    <Button
                        className="h-7 gap-1 px-1.5 text-xs"
                        size="sm"
                        variant="ghost"
                        title={t('resize')}
                        aria-label={t('resize')}
                        onClick={() => update({ span: width === 4 ? 1 : width === 1 ? 2 : width === 2 ? 3 : 4 })}
                    >
                        <StretchHorizontal />
                        {width}/4
                    </Button>
                )}
                {layout === 'slides' && !first && (
                    <Button
                        size="icon"
                        className={icon}
                        aria-label={t('break')}
                        title={t('break')}
                        variant={placement.breakBefore ? 'secondary' : 'ghost'}
                        aria-pressed={!!placement.breakBefore}
                        onClick={() => update({ breakBefore: !placement.breakBefore })}
                    >
                        <SeparatorHorizontal />
                    </Button>
                )}
                <Button
                    size="icon"
                    className={cn(icon, 'ml-auto')}
                    variant="ghost"
                    aria-label={t(placement.hidden ? 'show' : 'hide')}
                    title={t(placement.hidden ? 'show' : 'hide')}
                    onClick={() => update({ hidden: !placement.hidden })}
                >
                    {placement.hidden ? <EyeOff /> : <Eye />}
                </Button>
            </div>
            <div className="p-3">
                {placement.hidden ? (
                    <span className="line-clamp-2 text-sm text-muted-foreground">
                        {t('hidden')} · {block.title}
                    </span>
                ) : (
                    children
                )}
            </div>
        </div>
    );
}

type Props = Actions & {
    context?: ReaderContext;
    onEditComponent?: (visual: WorkVisual) => void;
    onExit?: () => void;
    onSimulation?: (id: string, simulation?: WorkVisual['simulation']) => void;
    layout: ReportLayout;
    content: WorkDocumentContent;
    onGroup: (id: string) => void;
    onArrange?: (next: ReportLayouts) => void;
};
export function ReportLayoutView(props: Props) {
    const t = useTranslations('ReportDashboard');
    const [initial, setInitial] = useState(() => ({ content: props.content, revision: props.context?.revision }));
    const frozen = props.context && props.layout === 'slides' && !props.onArrange && !props.context.historical && initial.revision !== props.context.revision;
    const org = useOrganizationId();
    const ui = useTranslations('ReportSlidesData');
    const locale = useLocale();
    const context = props.context;
    const presenting = !!context && props.layout === 'slides' && !props.onArrange && !context.historical && !!props.canEdit;
    const params = context ? '?documentId=' + encodeURIComponent(context.documentId) + '&revision=' + context.revision : '';
    const status = useQuery({
        queryKey: ['report-automation', org, params],
        enabled: presenting && !frozen,
        queryFn: ({ signal }) => workRequest<AutomationView>('/api/report-automation' + params, undefined, signal),
        refetchInterval: 30000,
        retry: false,
        gcTime: 0,
    });
    const [playing, setPlaying] = useState<{ content: WorkDocumentContent; capturedAt: string; documentId: string; revision: number }>();
    const load = useMutation({
        onSuccess: (data, source) => setPlaying({ ...data, documentId: source.documentId, revision: source.revision }),
        mutationFn: ({ documentId, revision }: ReaderContext) =>
            workRequest<{ content: WorkDocumentContent; capturedAt: string }>('/api/report-automation', { action: 'latest', documentId, revision }),
        gcTime: 0,
        retry: false,
    });
    // Never switch the speaker's data between slides. Only an explicit selection
    // replaces it, and the evidence links for the authored version stay separate.
    const latest = presenting && !status.isError ? status.data?.latest : undefined;
    const batch = presenting && (latest || frozen) && playing?.documentId === context.documentId && playing.revision === initial.revision ? playing : undefined;
    const changed = latest && latest.capturedAt !== batch?.capturedAt;
    const banner = (frozen || latest) && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border p-2 text-xs" role="status">
            {batch && <span>{ui('live', { date: new Date(batch.capturedAt).toLocaleString(locale) })}</span>}
            {frozen ? (
                <>
                    <span>{t('changed')}</span>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                            setPlaying(undefined);
                            load.reset();
                            setInitial({ content: props.content, revision: props.context?.revision });
                        }}
                    >
                        {t('latest')}
                    </Button>
                </>
            ) : (
                <>
                    {changed && context && (
                        <>
                            <span>{ui('change')}</span>
                            <Button size="sm" variant="outline" disabled={load.isPending} onClick={() => load.mutate(context)}>
                                {ui('open')}
                            </Button>
                        </>
                    )}
                    {batch && (
                        <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                                setPlaying(undefined);
                                load.reset();
                            }}
                        >
                            {ui('saved')}
                        </Button>
                    )}
                    {load.isError && <span className="text-destructive">{load.error.message}</span>}
                </>
            )}
        </div>
    );
    const overrides = frozen || batch ? { content: batch?.content ?? initial.content, onPrompt: undefined, onSql: undefined, onEvidence: undefined, onGroup: () => {} } : {};
    return (
        <LayoutContent
            {...props}
            {...overrides}
            context={frozen && context ? { ...context, revision: initial.revision ?? context.revision } : context}
            batch={batch?.capturedAt}
            banner={banner}
        />
    );
}

function LayoutContent({
    content,
    layout,
    onArrange,
    onGroup,
    onEditComponent,
    context,
    onSimulation,
    onExit,
    banner,
    batch,
    ...actions
}: Props & { banner?: ReactNode; batch?: string }) {
    const t = useTranslations('ReportLayouts');
    const dashboardT = useTranslations('ReportDashboard');
    const [page, setPage] = useState(0);
    const presenting = layout === 'slides' && !onArrange;
    const legacyDashboard = presenting && content.layouts?.defaultLayout === 'dashboard' && !content.layouts.slides;
    const unified = !!content.layouts?.unified || legacyDashboard;
    const usesDashboard = unified || layout === 'dashboard';
    const [capture, setCapture] = useState<{ state: DashboardState; batch?: string }>();
    const stage = useRef<HTMLDivElement>(null);
    const result = useMemo(() => {
        try {
            const prepared = resolvedReport(content);
            const { items, definitions } = reportLayoutItems(prepared, legacyDashboard ? 'dashboard' : layout);
            return { prepared, items, definitions };
        } catch {
            return null;
        }
    }, [content, layout, legacyDashboard]);
    const reader = useDashboard(
        result?.prepared ?? content,
        usesDashboard && result ? result.items : [],
        usesDashboard && !onArrange ? (context ?? (onEditComponent ? 'preview' : undefined)) : undefined,
        !!batch,
    );
    // The reader and presenter stay mounted together. Capture the exact filters and query
    // results in memory; late responses can update the reader but never a running presentation.
    const hold = presenting && unified;
    const valid = capture && capture.batch === batch && capture.state.authorization === reader.authorization;
    if (hold && !valid) {
        setCapture({ state: reader, batch });
        setPage(0);
    }
    if (!hold && capture) {
        setCapture(undefined);
        setPage(0);
    }
    const dashboard = hold && valid ? capture.state : reader;
    useSnapshotLayout(content, context?.revision, {
        batch,
        presentationPageId: presenting && unified ? dashboard.activeTab?.id : undefined,
        filters: usesDashboard && dashboard.interactive ? dashboard.all : [],
        unavailableIds: dashboard.unavailableIds,
    });
    if (!result)
        return (
            <p role="alert" className="text-sm text-destructive">
                {t('invalid')}
            </p>
        );
    const { prepared, items, definitions } = result;
    const pages = !unified
        ? reportSlides(items)
        : !onArrange && !presenting
          ? []
          : unifiedSlides(onArrange ? items.filter(item => visibleReportItem(content, layout, item.placement)) : dashboard.currentItems, item =>
                dashboardTableRows(item, dashboard),
            );
    const current = Math.max(0, Math.min(page, pages.length - 1));
    const visible = onArrange ? items : presenting ? (pages[current] ?? []) : usesDashboard ? dashboard.currentItems : items.filter(item => !item.placement.hidden);
    const config = content.layouts ?? { version: 1, defaultLayout: 'document' };
    const save = (placements: ReportPlacement[]) => onArrange?.({ ...config, [layout]: placements });
    const move = (from: number, to: number) => {
        if (from < 0 || to < 0 || from === to || to >= items.length) return;
        const list = items.map(i => i.placement);
        list.splice(to, 0, ...list.splice(from, 1));
        save(list);
    };
    const resetPositions = () => {
        const automatic = reportLayoutItems({ ...prepared, layouts: { ...config, [layout]: undefined } }, layout);
        const positions = new Map(items.map(({ placement }) => [placement.id, placement]));
        const arranged = new Set(automatic.items.map(item => item.placement.id));
        automatic.items.push(...items.filter(item => item.block.visualId && !arranged.has(item.placement.id)));
        save(
            automatic.items.map(({ placement }) => {
                const { pageId, binding, scenario, hidden } = positions.get(placement.id) ?? {};
                return { ...placement, pageId, binding, scenario, hidden: hidden ?? placement.hidden };
            }),
        );
    };
    const rows = new Map(reportRows(visible, !!onArrange).flatMap(row => row.map(item => [item.placement.id, row] as const)));
    const grid = (
        <div
            className={cn('report-layout-grid', unified && 'report-unified', layout === 'document' && 'report-layout-stack', presenting && 'report-slide')}
            data-testid="work-markdown"
        >
            {!visible.length && <div className="col-span-full p-6 text-center text-sm text-muted-foreground">{t('empty')}</div>}
            {visible.map(({ block, placement }, i) => {
                const visual = block.visualId ? prepared.visuals.find(v => v.id === block.visualId) : undefined;
                const evidence = visual && prepared.evidence.find(e => e.artifactId === visual.evidenceId);
                const buttons = visual && !onArrange && (
                    <div className="absolute top-0 right-0 z-10">
                        <VisualActions visual={visual} {...actions} />
                    </div>
                );
                const update = (patch: Partial<ReportPlacement>) => save(items.map((item, index) => (index === i ? { ...placement, ...patch } : item.placement)));
                const element =
                    visual && evidence ? (
                        usesDashboard && !onArrange ? (
                            <DashboardCard
                                key={JSON.stringify([dashboard.active, evidence.artifactId])}
                                item={visible[i]}
                                presenting={presenting}
                                state={dashboard}
                                visual={visual}
                                actions={buttons}
                                onEditComponent={onEditComponent}
                            />
                        ) : (
                            <div className="relative">
                                {buttons}
                                <ReportVisual
                                    placementId={placement.id}
                                    tableOffset={visible[i].tableOffset}
                                    content={prepared}
                                    visual={visual}
                                    evidence={evidence}
                                    compact={presenting || !!onArrange}
                                />
                                {dashboard.interactive && (onArrange || placement.scenario) && (
                                    <ScenarioPanel
                                        key={JSON.stringify(placement.scenario)}
                                        source={evidence}
                                        initial={placement.scenario}
                                        onSave={onArrange ? scenario => update({ scenario }) : undefined}
                                    />
                                )}
                                {dashboard.interactive && visual.simulation && !onArrange && <SimulationPanel config={visual.simulation} source={evidence} />}
                                {dashboard.interactive && onArrange && onSimulation && (
                                    <SimulationEditor source={evidence} initial={visual.simulation} onSave={next => onSimulation(visual.id, next)} />
                                )}
                            </div>
                        )
                    ) : (
                        <ReportBlockView content={prepared} block={block} definitions={definitions} onEvidenceGroup={onGroup} />
                    );
                const row = rows.get(placement.id)!;
                const first = row[0] === visible[i];
                const ratio = unified && reportPairRatio(row);
                return (
                    <section
                        key={placement.id}
                        data-layout-block={placement.id}
                        data-span={placement.span ?? 4}
                        data-columns={reportColumns(visible[i])}
                        data-row-start={first}
                        data-report-pair={ratio ? ((ratio === '3-2') === first ? 'wide' : 'narrow') : undefined}
                        style={unified ? ({ '--report-columns': reportColumns(visible[i]) } as CSSProperties) : undefined}
                        className={!onArrange && !!visual && layout !== 'document' ? reportCardClass : 'min-w-0'}
                    >
                        {onArrange ? (
                            <ArrangeItem layout={layout} item={items[i]} first={i === 0} last={i === items.length - 1} move={d => move(i, i + d)} update={update}>
                                {element}
                                {dashboard.interactive && layout === 'dashboard' && (
                                    <PlacementEditor content={prepared} visual={visual} pages={dashboard.pages} filters={dashboard.filters} placement={placement} update={update} />
                                )}
                            </ArrangeItem>
                        ) : (
                            element
                        )}
                    </section>
                );
            })}
        </div>
    );
    if (onArrange)
        return (
            <>
                <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{t('hint')}</span>
                    {dashboard.interactive && layout === 'dashboard' && (
                        <DashboardEditor content={prepared} pages={dashboard.pages} filters={dashboard.filters} items={items} onSave={onArrange} />
                    )}
                    <Button variant="outline" size="sm" className="ml-auto h-7 text-xs" onClick={resetPositions}>
                        {t('auto')}
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={config.defaultLayout === layout}
                        onClick={() => onArrange({ ...config, defaultLayout: layout })}
                    >
                        {t(config.defaultLayout === layout ? 'default' : 'makeDefault')}
                    </Button>
                </div>
                {layout === 'slides' && pages.length > 1 && (
                    <ol className="mb-4 flex flex-wrap gap-2 text-xs" data-testid="report-slide-order">
                        {pages.map((slide, index) => (
                            <li className="flex min-w-0 items-center rounded-md border px-1" key={slide[0].placement.id}>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="size-6"
                                    aria-label={t('previous')}
                                    disabled={!index}
                                    onClick={() => save(moveReportSlide(items, index, index - 1))}
                                >
                                    <ChevronLeft />
                                </Button>
                                <span className="max-w-40 truncate">
                                    {index + 1} · {slide[0].block.title}
                                </span>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="size-6"
                                    aria-label={t('next')}
                                    disabled={index === pages.length - 1}
                                    onClick={() => save(moveReportSlide(items, index, index + 1))}
                                >
                                    <ChevronRight />
                                </Button>
                            </li>
                        ))}
                    </ol>
                )}
                <ReportCanvasDnd
                    onStart={() => {}}
                    onCancel={() => {}}
                    onEnd={(item, target) => {
                        if (item.kind === 'block' && target?.kind === 'gap')
                            move(
                                items.findIndex(b => b.placement.id === item.blockId),
                                items.findIndex(b => b.placement.id === target.anchorId),
                            );
                    }}
                >
                    {grid}
                </ReportCanvasDnd>
            </>
        );
    if (!presenting)
        return (
            <>
                {usesDashboard && dashboard.toolbar()}
                {grid}
            </>
        );
    return (
        <div
            ref={stage}
            data-testid="report-slides"
            tabIndex={0}
            aria-label={t('slides')}
            className="rounded-xl border bg-background p-2 focus-visible:ring-2 focus-visible:ring-ring fullscreen:overflow-auto"
            onKeyDown={event => {
                if ((event.target as HTMLElement).closest('input,textarea,[role="combobox"],[contenteditable]')) return;
                if (event.key === 'Escape' && !document.fullscreenElement) {
                    onExit?.();
                    return;
                }
                if (event.key === 'Home') setPage(0);
                if (event.key === 'End') setPage(Math.max(0, pages.length - 1));
                if (event.key === 'ArrowLeft' || event.key === 'PageUp') setPage(Math.max(0, current - 1));
                if (event.key === 'ArrowRight' || event.key === 'PageDown' || (event.key === ' ' && event.target === event.currentTarget))
                    setPage(Math.min(pages.length - 1, current + 1));
                if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageDown', 'PageUp'].includes(event.key) || (event.key === ' ' && event.target === event.currentTarget))
                    event.preventDefault();
            }}
        >
            {banner}
            {grid}
            {visible.some(item => item.block.source.length > 550 || item.block.kind === 'table') && <p className="my-1 text-xs text-muted-foreground">{dashboardT('overflow')}</p>}
            <div className="flex flex-wrap items-center justify-center gap-2 border-t pt-2 text-xs tabular-nums">
                <Button size="icon" variant="ghost" aria-label={t('previousPage')} disabled={!current} onClick={() => setPage(current - 1)}>
                    <ChevronLeft />
                </Button>
                <span aria-live="polite">
                    {pages.length ? current + 1 : 0} / {pages.length}
                </span>
                <Button size="icon" variant="ghost" aria-label={t('nextPage')} disabled={current + 1 >= pages.length} onClick={() => setPage(current + 1)}>
                    <ChevronRight />
                </Button>
                <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t('fullscreen')}
                    onClick={() => {
                        void (document.fullscreenElement ? document.exitFullscreen() : stage.current?.requestFullscreen())?.catch(() => stage.current?.focus());
                    }}
                >
                    <Maximize2 />
                </Button>
                {onExit && (
                    <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 text-xs"
                        onClick={() => {
                            if (document.fullscreenElement) void document.exitFullscreen();
                            onExit?.();
                        }}
                    >
                        {dashboardT('exit')}
                    </Button>
                )}
            </div>
        </div>
    );
}

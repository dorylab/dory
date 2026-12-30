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
    GripVertical,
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

import { rememberVisualContext } from '@/lib/chat-context/report-target';
import { DashboardCard, dashboardTableRows, reportCardClass, useDashboard, type DashboardState, type ReaderContext, type VisualSelection } from './report-dashboard';
import { DashboardEditor, PlacementEditor } from './report-dashboard-editor';
import { SimulationEditor, SimulationPanel } from './report-simulation';
import { resolvedReport } from '@/lib/work-documents/report-core';
import {
    joinReportRow,
    reportColumns,
    reportLayoutItems,
    reportRows,
    reportPairRatio,
    reportSlides,
    reportWidth,
    unifiedSlides,
    visibleReportItem,
    type LayoutItem,
} from '@/lib/work-documents/report-layout';

import { ScenarioPanel } from './report-explore';
import { ReportBlockView, ReportVisual } from './report-body';
import { ReportCanvasDnd } from './report-canvas-dnd';
import { useSnapshotLayout } from './report-snapshot-context';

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

export function ReportLayoutPicker({ layout, onChange }: { layout: ReportLayout; onChange: (layout: ReportLayout) => void }) {
    const interactive = useWorkReportStage('P3');
    const t = useTranslations('ReportLayouts');
    if (!interactive) return null;
    const presenting = layout === 'slides';
    return (
        <Button
            type="button"
            size="sm"
            data-testid="report-layout-slides"
            variant={presenting ? 'secondary' : 'ghost'}
            aria-pressed={presenting}
            className="h-7 gap-1 px-2 text-xs"
            onClick={() => onChange(presenting ? 'dashboard' : 'slides')}
        >
            <Presentation className="size-3.5" />
            {t('slides')}
        </Button>
    );
}

/** Only commit on release, so pointer motion does not create dozens of draft changes. */
function ResizeHandle({ columns, resize }: { columns: number; resize: (columns: number) => void }) {
    const t = useTranslations('ReportLayouts');
    const start = useRef<{ x: number; width: number } | null>(null);
    const [preview, setPreview] = useState<number>();
    const widthAt = (x: number) => {
        const origin = start.current;
        return origin ? Math.max(3, Math.min(12, columns + Math.round(((x - origin.x) * 12) / origin.width))) : columns;
    };
    return (
        <div
            role="slider"
            aria-label={t('resize')}
            aria-valuemin={3}
            aria-valuemax={12}
            aria-valuenow={preview ?? columns}
            tabIndex={0}
            data-testid="report-resize"
            className="absolute -right-2 top-10 z-10 flex h-16 w-4 touch-none cursor-col-resize items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-ring"
            onPointerDown={event => {
                if (event.button !== 0) return;
                const width = event.currentTarget.closest('.report-layout-grid')?.getBoundingClientRect().width;
                if (!width) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                start.current = { x: event.clientX, width };
                setPreview(columns);
            }}
            onPointerMove={event => {
                if (start.current) setPreview(widthAt(event.clientX));
            }}
            onPointerUp={event => {
                if (start.current && widthAt(event.clientX) !== columns) resize(widthAt(event.clientX));
                start.current = null;
                setPreview(undefined);
            }}
            onLostPointerCapture={() => {
                start.current = null;
                setPreview(undefined);
            }}
            onKeyDown={event => {
                if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                    event.preventDefault();
                    resize(columns + (event.key === 'ArrowRight' ? 1 : -1));
                }
            }}
        >
            <span className="h-9 w-1 rounded bg-muted-foreground/50" />
            {preview !== undefined && <span className="absolute rounded border bg-popover px-1 text-xs text-popover-foreground">{preview}/12</span>}
        </div>
    );
}

function ArrangeItem({
    item,
    resize,
    onBreak,
    breakBefore,
    first,
    last,
    move,
    update,
    children,
}: {
    item: LayoutItem;
    resize?: (columns: number) => void;
    onBreak?: () => void;
    breakBefore: boolean;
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
    const width = reportColumns(item);
    const icon = 'size-7 shrink-0';
    return (
        <div
            ref={drop.setNodeRef}
            className={cn(
                'relative h-full min-w-0 rounded-lg border bg-card text-card-foreground',
                breakBefore && 'border-t-2 border-t-primary',
                drop.isOver && 'ring-2 ring-primary',
                drag.isDragging && 'opacity-50',
            )}
        >
            {resize && <ResizeHandle columns={width} resize={resize} />}
            {resize && drop.isOver && !drag.isDragging && (
                <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-20 flex justify-between">
                    <div className="w-1/4 rounded-l-lg border-r border-dashed border-primary bg-primary/10" />
                    <div className="w-1/4 rounded-r-lg border-l border-dashed border-primary bg-primary/10" />
                </div>
            )}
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
                {resize && (
                    <Button
                        className="h-7 gap-1 px-1.5 text-xs"
                        size="sm"
                        variant="ghost"
                        title={t('resize')}
                        aria-label={t('resize')}
                        onClick={() => update(reportWidth([3, 4, 5, 6, 7, 8, 9, 12].find(size => size > width) ?? 3))}
                    >
                        <StretchHorizontal />
                        {width}/12
                    </Button>
                )}
                {onBreak && (
                    <Button
                        size="icon"
                        className={icon}
                        aria-label={t('break')}
                        title={t('break')}
                        data-testid="report-break-before"
                        variant={breakBefore ? 'secondary' : 'ghost'}
                        aria-pressed={breakBefore}
                        onClick={onBreak}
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
    actionDocumentId?: string;
    context?: ReaderContext;
    onExit?: () => void;
    onSimulation?: (id: string, simulation?: WorkVisual['simulation']) => void;
    layout: ReportLayout;
    content: WorkDocumentContent;
    onGroup: (id: string) => void;
    onArrange?: (next: ReportLayouts) => void;
    onEditComponent?: (visual: WorkVisual) => void;
};
export function ReportLayoutView(props: Props) {
    const t = useTranslations('ReportDashboard');
    const [initial, setInitial] = useState(() => ({ content: props.content, revision: props.context?.revision }));
    if (props.layout !== 'slides' && (initial.revision !== props.context?.revision || initial.content !== props.content)) {
        setInitial({ content: props.content, revision: props.context?.revision });
    }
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
    if (!presenting && playing) setPlaying(undefined);
    const batch = presenting && playing?.documentId === context.documentId && playing.revision === initial.revision ? playing : undefined;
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
    context,
    onSimulation,
    onEditComponent,
    actionDocumentId,
    onExit,
    batch,
    banner,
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
    const starts = new Map(pages.flatMap((slide, index) => (slide[0]?.tableOffset ? [] : [[slide[0].placement.id, index + 1] as const])));
    const current = Math.max(0, Math.min(page, pages.length - 1));
    const visible = onArrange ? items : presenting ? (pages[current] ?? []) : usesDashboard ? dashboard.currentItems : items.filter(item => !item.placement.hidden);
    const gridRows = reportRows(visible, Boolean(onArrange));
    const rows = new Map(gridRows.flatMap(row => row.map(item => [item.placement.id, row] as const)));
    const config = content.layouts ?? { version: 1, defaultLayout: 'document' };
    const save = (placements: ReportPlacement[]) => onArrange?.({ ...config, [unified ? 'dashboard' : layout]: placements });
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
                const { pageId, binding, scenario, hidden, breakBefore } = positions.get(placement.id) ?? {};
                return { ...placement, pageId, binding, scenario, breakBefore, hidden: hidden ?? placement.hidden };
            }),
        );
    };
    const groupPairs = (cells: ReactNode[]) => {
        if (!unified) return cells;
        let offset = 0;
        return gridRows.flatMap<ReactNode>(row => {
            const children = cells.slice(offset, offset + row.length);
            offset += row.length;
            const ratio = reportPairRatio(row);
            return ratio
                ? [
                      <div key={'pair-' + row[0].placement.id} data-report-ratio={ratio}>
                          {children}
                      </div>,
                  ]
                : children;
        });
    };
    const grid = (
        <div
            className={cn('report-layout-grid', unified && 'report-unified', !unified && layout === 'document' && 'report-layout-stack', presenting && 'report-slide')}
            data-testid="work-markdown"
        >
            {!visible.length && <div className="col-span-full p-6 text-center text-sm text-muted-foreground">{t('empty')}</div>}
            {groupPairs(
                visible.map(({ block, placement }, i) => {
                    const visual = block.visualId ? prepared.visuals.find(v => v.id === block.visualId) : undefined;
                    const evidence = visual && prepared.evidence.find(e => e.artifactId === visual.evidenceId);
                    const buttons = (selection?: VisualSelection) =>
                        visual &&
                        !presenting && (
                            <div className={cn('absolute z-10', onEditComponent ? 'top-2 right-14' : 'top-0 right-0')}>
                                <VisualActions
                                    visual={visual}
                                    {...actions}
                                    onPrompt={
                                        actions.onPrompt &&
                                        ((id, mode, newWork) => {
                                            const documentId = context?.documentId ?? actionDocumentId;
                                            if (documentId) rememberVisualContext(documentId, id, { ...selection, placementId: placement.id });
                                            actions.onPrompt?.(id, mode, newWork);
                                        })
                                    }
                                />
                            </div>
                        );
                    const row = rows.get(placement.id)!;
                    const rowStart = row[0].placement.id === placement.id;
                    const breakBefore = row.some(item => item.placement.breakBefore);
                    const toggleBreak = () => save(items.map(item => (row.includes(item) ? { ...item.placement, breakBefore: row[0] === item && !breakBefore } : item.placement)));
                    const resize = (columns: number) => {
                        const next = row[row.indexOf(visible[i]) + 1];
                        const target = Math.max(3, Math.min(12, columns));
                        const remaining = next && reportColumns(visible[i]) + reportColumns(next) - target;
                        save(
                            items.map(item =>
                                item.placement.id === placement.id
                                    ? { ...placement, ...reportWidth(target) }
                                    : item === next && remaining !== undefined && remaining >= 3
                                      ? { ...item.placement, ...reportWidth(remaining) }
                                      : item.placement,
                            ),
                        );
                    };
                    const update = (patch: Partial<ReportPlacement>) => save(items.map((item, index) => (index === i ? { ...placement, ...patch } : item.placement)));
                    const element =
                        visual && evidence ? (
                            usesDashboard && !onArrange ? (
                                <DashboardCard
                                    key={JSON.stringify([dashboard.active, evidence.artifactId])}
                                    item={visible[i]}
                                    state={dashboard}
                                    visual={visual}
                                    presenting={presenting}
                                    onEditComponent={onEditComponent}
                                    actions={presenting ? undefined : buttons}
                                />
                            ) : (
                                <div className="relative">
                                    {buttons()}
                                    <ReportVisual
                                        placementId={placement.id}
                                        content={prepared}
                                        visual={visual}
                                        evidence={evidence}
                                        compact={presenting || !!onArrange}
                                        onEditComponent={onEditComponent ? () => onEditComponent(visual) : undefined}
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
                    return (
                        <section
                            key={placement.id}
                            data-layout-block={placement.id}
                            data-span={placement.span ?? 4}
                            data-row-start={rowStart}
                            data-columns={reportColumns(visible[i])}
                            style={unified ? ({ '--report-columns': reportColumns(visible[i]) } as CSSProperties) : undefined}
                            className={!onArrange && !!visual && layout !== 'document' ? reportCardClass : 'min-w-0'}
                        >
                            {onArrange ? (
                                <ArrangeItem
                                    resize={visual ? resize : undefined}
                                    breakBefore={rowStart && breakBefore}
                                    onBreak={dashboard.interactive && i !== 0 && rowStart && !placement.hidden ? toggleBreak : undefined}
                                    item={items[i]}
                                    first={i === 0}
                                    last={i === items.length - 1}
                                    move={d => move(i, i + d)}
                                    update={update}
                                >
                                    {dashboard.interactive && starts.has(placement.id) && (
                                        <p className="mb-2 text-xs text-muted-foreground" data-testid="report-page-start">
                                            {t('slides')} · {starts.get(placement.id)}
                                        </p>
                                    )}
                                    {element}
                                    {dashboard.interactive && layout === 'dashboard' && (
                                        <PlacementEditor
                                            content={prepared}
                                            visual={visual}
                                            pages={dashboard.pages}
                                            filters={dashboard.filters}
                                            placement={placement}
                                            update={update}
                                        />
                                    )}
                                </ArrangeItem>
                            ) : (
                                element
                            )}
                        </section>
                    );
                }),
            )}
        </div>
    );
    if (onArrange)
        return (
            <>
                <div className="mb-4 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{t('unifiedHint')}</span>
                    {dashboard.interactive && layout === 'dashboard' && (
                        <DashboardEditor content={prepared} pages={dashboard.pages} filters={dashboard.filters} items={items} onSave={onArrange} />
                    )}
                    <Button variant="outline" size="sm" className="ml-auto h-7 text-xs" onClick={resetPositions}>
                        {t('auto')}
                    </Button>
                </div>
                <ReportCanvasDnd
                    onStart={() => {}}
                    onCancel={() => {}}
                    onEnd={(item, target, edge) => {
                        if (item.kind !== 'block' || target?.kind !== 'gap') return;
                        const joined = edge && joinReportRow(items, item.blockId, target.anchorId, edge);
                        if (joined) save(joined);
                        else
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
            {unified && dashboard.active.length > 0 && (
                <p data-testid="report-presentation-filters" className="px-3 pt-1 text-xs text-muted-foreground">
                    {dashboard.active
                        .map(filter =>
                            [dashboard.config.find(field => field.id === filter.column)?.label ?? filter.column, ...filter.values, filter.from, filter.through]
                                .filter(Boolean)
                                .join(' · '),
                        )
                        .join(' / ')}
                </p>
            )}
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

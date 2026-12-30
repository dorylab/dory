'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { SmartCodeBlock } from '@/components/@dory/ui/code-block/code-block';
import { useMemo, useState, type ReactNode } from 'react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/registry/new-york-v4/ui/dialog';
import { newTokenId } from '@dory/shared/id';
import type { DashboardBinding, WorkDocumentContent, WorkEvidence, WorkVisual } from '@dory/shared/types/work-document';
import { useQueries } from '@tanstack/react-query';
import { ChevronRight, Database, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useOrganizationId, useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import type { ExploreReportInput } from '@/lib/actions/server/domains/report/explore';
import {
    dashboardDateRange,
    dashboardOptions,
    dashboardPages,
    dashboardFilters,
    defaultFilters,
    matchingRows,
    mappedFilters,
    matchesDrillDimension,
    projectDashboardVisual,
    visiblePage,
} from '@/lib/work-documents/report-dashboard';
import { completeRows, type ReportFilter } from '@/lib/work-documents/report-explore';
import type { LayoutItem } from '@/lib/work-documents/report-layout';
import { snapshotTableRows } from '@/lib/work-documents/report-snapshot';

import { ReportComponentEdit, ReportVisual } from './report-body';
import { ReportFilters } from './report-explore';
import { ScenarioPanel } from './report-explore';
import { SimulationPanel } from './report-simulation';
import { useSnapshotTables } from './report-snapshot-context';

export type ReaderContext = { documentId: string; revision: number; ownerId: string; historical: boolean };
type ReaderRequest = { authorization: string; source: WorkEvidence; input: ExploreReportInput };
type SourceState = { value: WorkEvidence; loading: boolean; error: boolean; unsupported?: boolean; mode?: ExploreReportInput['mode'] };

export function useDashboard(content: WorkDocumentContent, items: LayoutItem[], reader?: ReaderContext | 'preview', refreshed = false) {
    // Editing can drill into the local snapshot, but must never issue a query
    // against a different, previously saved revision.
    const context = reader === 'preview' ? undefined : reader;
    const tables = useSnapshotTables();
    const t = useTranslations('ReportDashboard');
    const organizationId = useOrganizationId();
    const access = useCurrentOrganizationAccess();
    const rights = access.isError ? undefined : access.data?.permissions;
    // A background refetch of unchanged access must not discard a reader's
    // results. A different principal, grant, source scope or report must.
    const [readerId] = useState(() => newTokenId());
    const authorization = JSON.stringify([
        readerId,
        organizationId,
        context?.documentId,
        context?.ownerId,
        context?.revision,
        context?.historical,
        access.data?.userId,
        access.data?.role,
        access.data?.source,
        access.data?.sourceScope,
        rights,
    ]);
    const interactive = useWorkReportStage('P3');
    const canRead = Boolean(interactive && reader && rights?.report?.read && rights?.connection.read && rights?.data?.read);
    const canQuery = Boolean(canRead && context && rights?.sql?.read && !context.historical);
    const [requests, setRequests] = useState<ReaderRequest[]>([]);
    const [confirm, setConfirm] = useState<ReaderRequest | null>(null);
    // Drop the intent as well as the rows. Restoring access must not re-run
    // a previous query or bring back a pending confirmation.
    if (requests.some(item => item.authorization !== authorization)) setRequests([]);
    if (confirm && confirm.authorization !== authorization) setConfirm(null);
    const [tab, setTab] = useState<string>();
    const [selection, setSelection] = useState<ReportFilter[]>();
    const pages = dashboardPages(content, t('overview'));
    const visibleTabs = pages.filter(page => !page.hidden);
    const activeTab = visibleTabs.find(page => page.id === tab) ?? visibleTabs[0];
    const visible = useMemo(() => items.filter(({ placement }) => !placement.hidden && visiblePage(content, placement)), [items, content]);
    const firstPage = pages[0].id;
    const currentItems = useMemo(() => visible.filter(({ placement }) => (placement.pageId ?? firstPage) === activeTab?.id), [visible, firstPage, activeTab?.id]);
    const visibleIds = new Set(visible.map(item => item.block.visualId));
    const ownPlacement = (id: string) => visible.find(({ block, placement }) => block.visualId === id && !placement.binding?.sourceVisualId)?.placement;
    const visualSource = (id?: string) => {
        const visual = content.visuals.find(item => item.id === id);
        if (!visual || !visibleIds.has(visual.id)) return;
        return content.evidence.find(item => item.artifactId === visual.evidenceId);
    };
    const pending = canRead ? requests.filter(request => request.authorization === authorization && (request.input.mode === 'retained' || canQuery)) : [];
    const results = useQueries({
        queries: pending.map(({ input }) => ({
            queryKey: ['report-explore', authorization, input],
            queryFn: ({ signal }: { signal: AbortSignal }) =>
                executeActionClient<{ rows: WorkEvidence['rows']; capturedAt: string }>('report.explore', input, { organizationId, signal }),
            retry: false as const,
            staleTime: Infinity,
            gcTime: 0,
            refetchOnWindowFocus: false,
        })),
    });
    const state = (source: WorkEvidence, chosen?: ReportFilter[]): SourceState => {
        // An explicitly selected refresh batch owns its rows. Keep the original reader's
        // temporary queries subscribed so returning from the presentation restores them.
        if (refreshed) return { value: source, loading: false, error: false };
        const i = pending.findIndex(
            request =>
                request.source.artifactId === source.artifactId &&
                (request.input.mode === 'retained' || !chosen || JSON.stringify(chosen) === JSON.stringify(request.input.filters)),
        );
        const result = results[i];
        if (!result) return { value: source, loading: false, error: false };
        const loaded = result.data;
        return {
            value: loaded ? { ...source, ...loaded, rowCount: loaded.rows.length, truncated: false } : source,
            loading: result.isPending,
            error: result.isError,
            unsupported: !!result.error && 'status' in result.error && result.error.status === 422,
            mode: pending[i].input.mode,
        };
    };
    const bindings = visible.flatMap(({ block, placement }) => {
        const source = visualSource(placement.binding?.sourceVisualId ?? block.visualId);
        if (!source) return [];
        const result = state(source);
        return [{ source: result.mode === 'requery' ? source : result.value, original: source, binding: placement.binding }];
    });
    const filters = dashboardFilters(
        content,
        bindings.map(item => item.source),
    );
    const savedFilters = bindings.some(item => item.source !== item.original)
        ? dashboardFilters(
              content,
              bindings.map(item => item.original),
          )
        : filters;
    const config = filters.filter(item => !item.pageId || item.pageId === activeTab?.id);
    const all = selection ?? defaultFilters(filters);
    const active = all.filter(item => config.some(field => field.id === item.column));
    const apply = (next: ReaderRequest) => setRequests(previous => [...previous.filter(item => item.source.artifactId !== next.source.artifactId), next]);
    const clear = (source: WorkEvidence) => setRequests(previous => previous.filter(item => item.source.artifactId !== source.artifactId));
    const resetLive = () => {
        setRequests(previous => previous.filter(item => item.input.mode === 'retained'));
        setConfirm(null);
    };
    const fields = (local: boolean) => {
        const list = config.filter(field => !!field.pageId === local);
        if (!list.length) return null;
        const selected = active.filter(item => list.some(field => field.id === item.column));
        return (
            <div data-testid={local ? 'report-page-filters' : 'report-global-filters'}>
                <ReportFilters
                    scopeLabel={t(local ? 'page' : 'global')}
                    sources={[]}
                    filters={selected}
                    fields={list.map(field => ({
                        label: field.label,
                        column: field.id,
                        date: field.kind === 'date',
                        values: field.kind === 'date' ? [] : dashboardOptions(field, config, active, bindings),
                    }))}
                    onChange={next => {
                        const updated = new Set(
                            list
                                .filter(field => JSON.stringify(next.find(item => item.column === field.id)) !== JSON.stringify(selected.find(item => item.column === field.id)))
                                .map(item => item.id),
                        );
                        const reset = new Set<string>();
                        for (const field of filters) if (field.parentId && (reset.has(field.parentId) || updated.has(field.parentId))) reset.add(field.id);
                        setSelection([...all.filter(item => !list.some(field => field.id === item.column)), ...next].filter(item => !reset.has(item.column)));
                        resetLive();
                    }}
                />
            </div>
        );
    };
    const toolbar = () => (
        <>
            {visibleTabs.length > 1 && (
                <nav className="mb-3 flex flex-wrap gap-1 border-b pb-1" aria-label={t('pages')}>
                    {visibleTabs.map(page => (
                        <Button
                            data-testid="report-page"
                            key={page.id}
                            size="sm"
                            className="max-w-full truncate"
                            aria-pressed={activeTab?.id === page.id}
                            variant={activeTab?.id === page.id ? 'secondary' : 'ghost'}
                            onClick={() => {
                                setTab(page.id);
                                resetLive();
                            }}
                        >
                            {page.label}
                        </Button>
                    ))}
                </nav>
            )}
            {interactive && fields(false)}
            {interactive && fields(true)}
            {confirm && confirm.authorization === authorization && (
                <Dialog
                    open
                    onOpenChange={open => {
                        if (!open) setConfirm(null);
                    }}
                >
                    <DialogContent className="max-h-[80dvh] overflow-y-auto">
                        <DialogHeader>
                            <DialogTitle>{t('rerun')}</DialogTitle>
                            <DialogDescription>{t('confirm')}</DialogDescription>
                        </DialogHeader>
                        <p className="text-sm">{[confirm.source.connectionName, confirm.source.sourceDatabaseName, confirm.source.title].filter(Boolean).join(' · ')}</p>
                        <SmartCodeBlock type="sql" value={confirm.source.sql ?? ''} />
                        {confirm.input.filters.map(filter => (
                            <p key={filter.column} className="break-words text-xs">
                                {filter.column} · {filter.values.length ? filter.values.join(', ') : [filter.from, filter.through].join(' – ')}
                            </p>
                        ))}
                        <DialogFooter>
                            <Button variant="outline" onClick={() => setConfirm(null)}>
                                {t('cancel')}
                            </Button>
                            <Button
                                disabled={!canQuery}
                                onClick={() => {
                                    apply(confirm);
                                    setConfirm(null);
                                }}
                            >
                                {t('rerun')}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            )}
        </>
    );
    const controls = (visualId: string, source: WorkEvidence, chosen: ReportFilter[], placementId?: string) => {
        if (!context || !canRead || !source.snapshotId) return null;
        const current = state(source, chosen);
        const prepare = (mode: ExploreReportInput['mode']) => ({
            source,
            authorization,
            input: {
                documentId: context.documentId,
                revision: context.revision,
                componentId: visualId,
                placementId,
                artifactId: source.artifactId,
                snapshotId: source.snapshotId!,
                mode,
                filters: mode === 'retained' ? [] : chosen,
            },
        });
        const partial = !completeRows(source);
        const available = mappedFilters(source, savedFilters, active, visible.find(item => item.placement.id === placementId)?.placement.binding);
        const known = JSON.stringify(available) === JSON.stringify(chosen);
        const rerun = canQuery && chosen.length > 0 && source.sql && source.connectionId && known && !current.unsupported;
        const snapshotOnly = chosen.length > 0 && (!source.sql || !source.connectionId || current.unsupported || !known);
        if (!partial && !rerun && !current.mode && !snapshotOnly) return null;
        return (
            <div className="my-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {snapshotOnly && <span>{t('snapshotOnly')}</span>}
                {current.loading && <Loader2 className="size-3 animate-spin" />}
                {current.error && (
                    <span role="alert" className="text-destructive">
                        {t('failure')}
                    </span>
                )}
                {!current.mode && partial && (
                    <Button data-testid="report-load-full" className="h-7 text-xs" size="sm" variant="outline" onClick={() => apply(prepare('retained'))}>
                        <Database />
                        {t('load')}
                    </Button>
                )}
                {!current.loading && rerun && current.mode !== 'requery' && (
                    <Button className="h-7 text-xs" size="sm" variant="outline" onClick={() => setConfirm(prepare('requery'))}>
                        {t('rerun')}
                    </Button>
                )}
                {current.mode && (
                    <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => clear(source)}>
                        {t(current.loading ? 'cancel' : 'restore')}
                    </Button>
                )}
                {current.mode === 'requery' && !current.loading && !current.error && t('temporary')}
            </div>
        );
    };
    // Requeries are only in the reader's memory. The server cannot recreate them
    // from the saved report or safely substitute its original, unfiltered rows.
    const unavailableIds = visible.flatMap(({ block, placement }) => {
        if (!interactive && (placement.binding?.sourceVisualId || placement.binding?.metric)) return [placement.id];
        const source = visualSource(placement.binding?.sourceVisualId ?? block.visualId);
        return source && state(source).mode ? [placement.id] : [];
    });
    return { content, authorization, activeTab, interactive, pages, filters, currentItems, active, all, tables, unavailableIds, config, toolbar, controls, state, visualSource, ownPlacement, canRead };
}
export type DashboardState = ReturnType<typeof useDashboard>;
export type VisualSelection = { pageId?: string; filters?: ReportFilter[]; point?: { column: string; value: string } };
export const reportCardClass = 'min-w-0 rounded-lg border bg-card p-4 text-card-foreground shadow-xs';

function Drilldown({ source, path, columns, setPath }: { source: WorkEvidence; path: string[]; columns: string[]; setPath: (values: string[]) => void }) {
    const t = useTranslations('ReportDashboard');
    const level = columns[path.length];
    const rows = useMemo(
        () =>
            matchingRows(
                source,
                path.map((value, i) => ({ column: columns[i], values: [value] })),
            ),
        [source, path, columns],
    );
    const options = [...new Set(rows?.flatMap(row => (row[level] == null ? [] : [String(row[level])])))].sort();
    if (!rows || !columns.length) return null;
    return (
        <div className="mt-2 space-y-2 border-t pt-2 text-xs" data-testid="report-drill">
            <div className="flex flex-wrap items-center gap-1">
                <Button size="sm" variant="ghost" className="h-6 px-1 text-xs" onClick={() => setPath([])}>
                    {t('drill')}
                </Button>
                {path.map((value, index) => (
                    <Button key={index} variant="ghost" size="sm" className="h-6 px-1 text-xs" onClick={() => setPath(path.slice(0, index + 1))}>
                        <ChevronRight />
                        {value}
                    </Button>
                ))}
            </div>
            {level ? (
                <div className="flex max-h-28 flex-wrap items-center gap-1 overflow-auto">
                    <span className="text-muted-foreground">{level}</span>
                    {options.slice(0, 100).map(value => (
                        <Button key={value} className="h-6 max-w-full truncate px-1.5 text-xs" size="sm" variant="outline" onClick={() => setPath([...path, value])}>
                            {value}
                        </Button>
                    ))}
                    {options.length > 100 && t('limit')}
                </div>
            ) : (
                <ReportVisual
                    visual={{ id: 'detail', type: 'table', title: t('rows', { count: rows.length }), evidenceId: source.artifactId }}
                    evidence={{ ...source, rows, rowCount: rows.length }}
                />
            )}
        </div>
    );
}
function dashboardProjection(item: LayoutItem, visual: WorkVisual, state: DashboardState) {
    const binding: DashboardBinding | undefined = item.placement.binding;
    const sourceId = binding?.sourceVisualId ?? visual.id;
    const original = state.visualSource(sourceId);
    if (!original) return;
    const chosen = mappedFilters(original, state.config, state.active, binding);
    const loaded = state.state(original, chosen);
    const source = loaded.value;
    const projected = projectDashboardVisual(visual, source, binding, state.config, state.active, loaded.mode === 'requery' && original.rowCount !== 1);
    const unavailable = projected.status === 'missing' || projected.status === 'empty' || projected.status === 'partial';
    return { binding, sourceId, original, chosen, loaded, source, projected, unavailable };
}

export function dashboardTableRows(item: LayoutItem, state: DashboardState) {
    const visual = state.content.visuals.find(candidate => candidate.id === item.block.visualId);
    if (visual?.type !== 'table') return 0;
    const result = dashboardProjection(item, visual, state);
    if (!result || result.unavailable || result.loaded.loading || result.loaded.error) return 0;
    const view = state.tables?.find(table => table.id === item.placement.id);
    return view?.search ? snapshotTableRows(result.projected.source, view).length : result.projected.source.rows.length;
}

export function DashboardCard({
    item,
    visual,
    state,
    actions,
    presenting,
    onEditComponent,
}: {
    item: LayoutItem;
    visual: WorkVisual;
    state: DashboardState;
    actions?: (context: VisualSelection) => ReactNode;
    presenting?: boolean;
    onEditComponent?: (visual: WorkVisual) => void;
}) {
    const t = useTranslations('ReportDashboard');
    const explore = useTranslations('ReportExplore');
    const [path, setPath] = useState<string[]>([]);
    const [point, setPoint] = useState<string>();
    const edit = onEditComponent && <ReportComponentEdit inline visual={visual} onEdit={() => onEditComponent(visual)} />;
    if (!state.interactive) {
        const evidence = state.visualSource(visual.id);
        return evidence ? (
            <div className="group relative min-w-0">
                {edit}
                {actions?.({})}
                <ReportVisual placementId={item.placement.id} visual={visual} evidence={evidence} />
            </div>
        ) : (
            <p className="text-muted-foreground text-sm">{t('missing')}</p>
        );
    }
    const projection = dashboardProjection(item, visual, state);
    if (!projection)
        return (
            <div className="group relative min-w-0 text-sm text-muted-foreground">
                {edit}
                {t('missing')}
            </div>
        );
    const { binding, sourceId, original, chosen, loaded, source, projected, unavailable } = projection;
    const filteredRows = projected.status === 'filtered' ? matchingRows(source, chosen) : null;
    const underlying = filteredRows ? { ...source, rows: filteredRows, rowCount: filteredRows.length } : source;
    const detailId = binding?.drill?.detailVisualId ?? sourceId;
    const detail = state.visualSource(detailId);
    const detailPlacement = detailId === sourceId ? item.placement : state.ownPlacement(detailId);
    const detailFilters = detail && detailId !== sourceId ? mappedFilters(detail, state.config, state.active, detailPlacement?.binding) : chosen;
    const detailState = detail && state.state(detail, detailFilters);
    const available = detailState?.value;
    const detailRows = available && detailFilters.length === state.active.length ? matchingRows(available, detailFilters) : null;
    const drill = binding?.drill?.columns ?? [];
    const canDrill =
        state.canRead &&
        !!drill.length &&
        detailPlacement &&
        available &&
        !!detailRows &&
        drill.every(column => available.columns.includes(column)) &&
        !detailState?.loading &&
        !detailState?.error;
    const drillData = canDrill && available && detailRows ? { ...available, rows: detailRows, rowCount: detailRows.length } : undefined;
    const range = dashboardDateRange(underlying, projected.status === 'filtered' && chosen.length > 0);
    const pointDrill =
        drillData &&
        matchesDrillDimension(state.config, { source, column: visual.chart?.xKey, binding }, { source: drillData, column: drill[0], binding: detailPlacement?.binding });
    return (
        <div className="group relative min-w-0">
            {edit}
            {actions?.({
                filters: projected.status === 'filtered' ? chosen : [],
                pageId: state.activeTab?.id,
                point: point !== undefined && visual.chart?.xKey ? { column: visual.chart.xKey, value: point } : undefined,
            })}
            {!presenting && state.controls(sourceId, original, chosen, item.placement.id)}
            {projected.unaffected || projected.status === 'unbound' ? <p className="mb-1 pr-8 text-xs text-muted-foreground">{explore('unbound')}</p> : null}
            {loaded.loading || loaded.error || unavailable ? (
                <div role="status" className="space-y-2 py-5 text-sm">
                    <p className="font-medium">{visual.title}</p>
                    <p className="text-muted-foreground">
                        {loaded.error
                            ? t('failure')
                            : loaded.loading
                              ? t('loading')
                              : projected.status === 'partial'
                                ? t('preview')
                                : projected.status === 'empty'
                                  ? t('empty')
                                  : t('missing')}
                    </p>
                </div>
            ) : (
                <>
                    <ReportVisual
                        placementId={item.placement.id}
                        content={state.content}
                        visual={projected.visual}
                        evidence={projected.source}
                        compact={presenting}
                        tableOffset={item.tableOffset}
                        onPointSelect={
                            !presenting && (pointDrill || (actions && visual.chart?.xKey))
                                ? value => {
                                      setPoint(value);
                                      if (pointDrill) setPath([value]);
                                  }
                                : undefined
                        }
                    />
                    {!pointDrill && point !== undefined && (
                        <Button size="sm" variant="secondary" className="h-6 max-w-full truncate text-xs" onClick={() => setPoint(undefined)}>
                            {visual.chart?.xKey} · {point} ×
                        </Button>
                    )}
                    {!presenting && (
                        <>
                            {(range.length > 0 || binding?.grain || drillData) && (
                                <p className="mt-1 text-xs break-words text-muted-foreground">
                                    {[range.join(' – '), binding?.grain && t('grain') + ' · ' + binding.grain, drillData && t('drill') + ' · ' + drill.join(' → ')]
                                        .filter(Boolean)
                                        .join(' · ')}
                                </p>
                            )}
                            {drill.length > 0 && detail && detailId !== sourceId && detailPlacement && state.controls(detailId, detail, detailFilters, detailPlacement.id)}
                            {drillData ? (
                                <Drilldown
                                    source={drillData}
                                    columns={drill}
                                    path={path}
                                    setPath={next => {
                                        setPath(next);
                                        if (pointDrill) setPoint(next[0]);
                                    }}
                                />
                            ) : (
                                drill.length > 0 && <p className="text-xs text-muted-foreground">{t('noDetail')}</p>
                            )}
                            {(item.placement.scenario || visual.simulation) &&
                                (sourceId !== visual.id || projected.unaffected || projected.status === 'unbound' ? (
                                    <p className="text-muted-foreground text-xs">{t('missing')}</p>
                                ) : (
                                    <>
                                        {item.placement.scenario && <ScenarioPanel key={source.capturedAt} source={underlying} initial={item.placement.scenario} />}
                                        {visual.simulation && <SimulationPanel key={source.capturedAt} source={underlying} config={visual.simulation} />}
                                    </>
                                ))}
                        </>
                    )}
                </>
            )}
        </div>
    );
}

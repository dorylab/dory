'use client';

import React, { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, MoreHorizontal } from 'lucide-react';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { SqlResults, SqlResultView, SqlResultTablePane, SqlResultChartPane } from '@/components/sql-workspace/sql-result-view';

import { InspectorPanel } from './vtable/InspectorPanel';
import { MemorySuggestionCard } from '@/components/knowledge/memory-suggestion';
import { useQueryState } from 'nuqs';
import { matchesMemoryRun, memoryNoticeAtom } from '../../memory-run';
import { activeTabIdAtom, currentConnectionAtom } from '@/shared/stores/app.store';
import { runningTabsAtom, sessionIdByTabAtom } from '../../sql-console.store';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useSqlConsoleResultStore } from '@/lib/client/sql-console-result-store';
import { MetaState } from '@dory/shared/types/sql-console';
import { Toolbar } from './Toolbar';
import type { ExecMeta } from './Toolbar';
import { OverviewItem, ResultRow } from './types';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { OverviewTable } from './OverviewTable';
import { currentSessionMetaAtom } from './stores/result-table.atoms';
import { chartStateRevisionAtom, chartStatesByKeyAtom, resultChartStateKey, viewModesByTabAtom } from './components/charts/stores/chart-state.atoms';
import { makeSetUserPickedAtom, makeActiveSetAtom, makeAutoSetActiveSetAtom, makeSetActiveSetAtom, makeUserPickedAtom } from './stores/active-set.atoms';
import { useAutoJumpToLastResult } from './hooks/useAutoJumpToLastResult';
import { SQLErrorAlert } from './components/SQLErrorAlert';
import { VTableSearchBar } from './components/TableSearchBar';
import { useLocale, useTranslations } from 'next-intl';
import { saveTextDownload } from '@getdory/app-protocol';
import { useSqlSource } from '@/components/app-workspace/sql-source';
import { pluginResultDownload } from '@/lib/apps/sql-result-download';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/registry/new-york-v4/ui/dropdown-menu';
import { Button } from '@/registry/new-york-v4/ui/button';
import { useVTableFilters, VTableFilters } from './vtable/VTableFilters';
import type { ColumnFilter, VTableRemoteSource, VTableInspectorPayload as InspectorPayload } from './vtable/type';
import { getSessionStorageKey, sqlWorkspaceScopeAtom } from '../../workspace-scope';
import type { ResultSetMeta, ResultSetViewState } from '@/lib/client/type';
import { isQueryHistoryRestoredSession } from '../../query-history-result-restore';
import { resolveResultLoadingMode, shouldShowResultMetadataLoading } from './result-loading-mode';
import { executeActionClient } from '@/lib/actions/client';
import { useCurrentOrganizationAccess, useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { toast } from 'sonner';
/* =================================== constants =================================== */

const OVERVIEW_SET = -1;
const EMPTY_RESULTS: ResultRow[] = [];
type ResultSessionStatus = 'running' | 'success' | 'error' | 'canceled';
type ResultSetSummaryMeta = {
    sessionId: string;
    setIndex: number;
    sqlText: string;
    title?: string | null;
    status: ResultSessionStatus;
    startedAt?: number | null;
    finishedAt?: number | null;
    durationMs?: number | null;
    rowCount?: number | null;
    affectedRows?: number | null;
    errorMessage?: string | null;
    errorCode?: string | null;
    limited?: boolean;
    limit?: number | null;
    byteSize?: number | null;
    artifactStore?: string | null;
    storageFormat?: 'parquet' | 'json' | null;
    dataAvailability?: string | null;
    createdAt?: number | null;
    expiresAt?: number | null;
};
type CurrentSessionMeta = Partial<ResultSetMeta> & { columns: ResultSetMeta['columns'] };
type SessionUiSnapshot = {
    indices?: number[];
    setsMeta?: ResultSetSummaryMeta[];
    sessionMetaBySet?: Record<number, CurrentSessionMeta>;
    meta?: MetaState;
    sessionStatus?: ResultSessionStatus | null;
};
type ResultTablePaneSnapshot = {
    sessionId: string;
    setIndex: number;
    results: Array<{ rowData: Record<string, unknown> }>;
    columnMetas: NonNullable<CurrentSessionMeta['columns']>;
    remoteSource: VTableRemoteSource | null;
    storageKey: string;
    activeFilters: ColumnFilter[];
    initialSort: { column: string; direction: 'asc' | 'desc' } | null;
    selectedRowIndexes: number[];
    serverSideOperations: boolean;
};
type ResultTableProps = {
    tabId?: string;
    isActiveTab?: boolean;
    onActiveResultChange?: (tabId: string, result: Partial<ResultSetMeta> | null) => void;
    onOpenCopilot?: () => void;
};

function serializeViewFilters(filters: ColumnFilter[]): NonNullable<ResultSetViewState['filters']> {
    return filters.map(filter => ({
        column: filter.col,
        op: filter.op,
        value:
            filter.kind === 'range'
                ? {
                      from: filter.value,
                      to: filter.valueTo,
                      rangeValueType: filter.rangeValueType,
                  }
                : {
                      value: filter.value,
                      caseSensitive: filter.caseSensitive ?? false,
                  },
    }));
}

function deserializeViewFilters(filters: ResultSetViewState['filters']): ColumnFilter[] {
    return (filters ?? []).map(filter => {
        const payload = filter.value;
        if (filter.op === 'range' && payload && typeof payload === 'object') {
            const range = payload as { from?: unknown; to?: unknown; rangeValueType?: unknown };
            return {
                col: String(filter.column),
                kind: 'range',
                op: 'range',
                value: range.from == null ? undefined : String(range.from),
                valueTo: range.to == null ? undefined : String(range.to),
                rangeValueType: range.rangeValueType === 'date' ? 'date' : 'number',
            };
        }

        const scalar = payload && typeof payload === 'object' ? (payload as { value?: unknown; caseSensitive?: unknown }) : null;
        const rawValue = scalar ? scalar.value : payload;
        const isNumeric =
            typeof rawValue === 'number' ||
            (typeof rawValue === 'string' &&
                rawValue.trim() !== '' &&
                Number.isFinite(Number(rawValue)) &&
                !['contains', 'equals', 'startsWith', 'endsWith', 'empty', 'notEmpty', 'regex'].includes(filter.op));

        return {
            col: String(filter.column),
            kind: isNumeric ? 'number' : 'string',
            op: filter.op as ColumnFilter['op'],
            value: rawValue == null ? undefined : String(rawValue),
            caseSensitive: scalar?.caseSensitive === true,
        };
    });
}

function areNumberArraysEqual(left: number[] | undefined, right: number[] | undefined) {
    if (left === right) return true;
    if (!left || !right) return !left && !right;
    if (left.length !== right.length) return false;
    return left.every((value, index) => value === right[index]);
}

/* =================================== component =================================== */

export function ResultTable({ tabId: tabIdProp, isActiveTab: isActiveTabProp, onActiveResultChange, onOpenCopilot }: ResultTableProps = {}) {
    const t = useTranslations('SqlConsole');
    const plugin = useSqlSource();
    const locale = useLocale();
    const snapshotText = useTranslations('SnapshotConsole');
    const organizationId = useOrganizationId();
    const access = useCurrentOrganizationAccess();
    const [knowledgeMode] = useQueryState('knowledgeMode');
    const currentConnection = useAtomValue(currentConnectionAtom);
    const [memoryNotice, setMemoryNotice] = useAtom(memoryNoticeAtom);
    const [viewModesByKey, setViewModesByKey] = useAtom(viewModesByTabAtom);
    const [inspectorOpen, setInspectorOpen] = useState(false);
    const [inspectorMode, setInspectorMode] = useState<'cell' | 'row' | null>(null);
    const [inspectorPayload, setInspectorPayload] = useState<InspectorPayload>(null);
    const [rowViewMode, setRowViewMode] = useState<'table' | 'json'>('table');
    const [inspectorWidth, setInspectorWidth] = useState(360);
    const [meta, setMeta] = useState<MetaState>({});
    const [sessionMetas, setSessionMetas] = useState<CurrentSessionMeta>({ columns: [] });
    const setCurrentSessionMeta = useSetAtom(currentSessionMetaAtom);

    const runningTabs = useAtomValue(runningTabsAtom);

    // Atoms
    const activeTabId = useAtomValue(activeTabIdAtom);
    const tabId = tabIdProp ?? activeTabId;
    const isActiveTab = isActiveTabProp ?? tabId === activeTabId;
    const sessionIdByTab = useAtomValue(sessionIdByTabAtom);
    const sessionIdFromAtom = tabId ? sessionIdByTab[tabId] : undefined;
    const workspaceScope = useAtomValue(sqlWorkspaceScopeAtom);
    const sessionId =
        sessionIdFromAtom || (!plugin && tabId && typeof window !== 'undefined' ? (localStorage.getItem(getSessionStorageKey(tabId, workspaceScope)) ?? undefined) : undefined);

    useEffect(() => {
        if (tabId === activeTabId) {
            setCurrentSessionMeta(sessionMetas);
        }
    }, [activeTabId, sessionMetas, setCurrentSessionMeta, tabId]);

    const { dbReady, listResultSetIndices, listResultSetsMeta, readResultSetRows, exportResultSet, readResultSetChart, dataVersion, getSession, updateResultSetViewState } =
        useSqlConsoleResultStore();

    // Session status
    const [sessionStatus, setSessionStatus] = useState<'running' | 'success' | 'error' | 'canceled' | null>(null);
    const lastSessionRef = useRef<string | null>(null);
    const sessionUiCacheRef = useRef<Record<string, SessionUiSnapshot>>({});

    const [indices, setIndices] = useState<number[]>([]);
    const prevStatusRef = useRef<'running' | 'success' | 'error' | 'canceled' | null | undefined>(null);

    const readActiveSetAtom = useMemo(() => makeActiveSetAtom(tabId, sessionId), [tabId, sessionId]);
    const manualSetAtom = useMemo(() => makeSetActiveSetAtom(tabId, sessionId), [tabId, sessionId]);
    const autoSetAtom = useMemo(() => makeAutoSetActiveSetAtom(tabId, sessionId), [tabId, sessionId]);

    const activeSet = useAtomValue(readActiveSetAtom);
    const setActiveSet = useSetAtom(manualSetAtom);
    const autoSetActiveSet = useSetAtom(autoSetAtom);

    const userPickedAtom = useMemo(() => makeUserPickedAtom(tabId, sessionId), [tabId, sessionId]);
    const userPicked = useAtomValue(userPickedAtom);

    useAutoJumpToLastResult({
        tabId,
        sessionId,
        indices,
        sessionStatus, // 'running' | 'success' | 'error' | 'canceled' | null

        userPicked,
        autoSetActiveSet: v => autoSetActiveSet(v),
        getCurrentActiveSet: () => (typeof activeSet === 'number' ? activeSet : undefined),
    });

    const lastTabIdRef = useRef<string | null>(null);

    const [results, setResults] = useState<ResultRow[]>([]);

    const storageKey = useMemo(() => (tabId && sessionId ? `${tabId}:${sessionId}#${activeSet}` : 'unknown'), [tabId, sessionId, activeSet]);
    const viewModeKey = tabId && sessionId && activeSet >= 0 ? resultChartStateKey(tabId, sessionId, activeSet) : 'unknown';
    const currentViewMode = viewModesByKey[viewModeKey] === 'charts' ? 'charts' : 'table';
    const chartVisible = currentViewMode === 'charts' && isActiveTab && activeSet >= 0 && sessionMetas.sessionId === sessionId && sessionMetas.setIndex === activeSet;

    const noSessionId = !sessionId;
    const isResult = activeSet >= 0;

    const limited = !!sessionMetas?.limited;
    const shouldShowLimitNotice = isResult && limited;
    const storageLimitApplied =
        Array.isArray(sessionMetas?.warnings) && sessionMetas.warnings.some(warning => typeof warning === 'string' && warning.includes('Workspace storage limit'));
    const expectedRowCount = typeof sessionMetas?.rowCount === 'number' ? sessionMetas.rowCount : null;
    const remoteResultSetId = typeof sessionMetas?.resultSetId === 'string' && sessionMetas.resultSetId ? sessionMetas.resultSetId : null;
    const streamedPreviewResults = useMemo<ResultRow[]>(
        () =>
            (sessionMetas.previewRows ?? []).map((rowData, index) => ({
                tabId,
                rid: index,
                rowData,
            })),
        [sessionMetas.previewRows, tabId],
    );
    const resultLoadingMode = resolveResultLoadingMode({
        status: sessionMetas.status,
        dataAvailability: sessionMetas.dataAvailability,
        rowCount: expectedRowCount,
        previewRowCount: streamedPreviewResults.length,
    });
    const isRemoteFullResult = Boolean(remoteResultSetId) && resultLoadingMode.shouldUseRemoteFullResult;
    const shouldPrefetchRemoteResult = Boolean(remoteResultSetId) && resultLoadingMode.shouldPrefetchRemoteResult;
    const localResults = streamedPreviewResults.length > 0 ? streamedPreviewResults : results;
    const remoteRowCount = expectedRowCount ?? 0;

    const [query, setQuery] = useState('');
    const [sortState, setSortState] = useState<{ column: string; direction: 'asc' | 'desc' } | null>(null);
    const [selectedRowIndexes, setSelectedRowIndexes] = useState<number[]>([]);
    const [hydratedViewStateKey, setHydratedViewStateKey] = useState<string | null>(null);
    const persistedViewStateRef = useRef<string | null>(null);
    const [chartStatesByKey, setChartStatesByKey] = useAtom(chartStatesByKeyAtom);
    const [chartStateVersionByTab, setChartStateVersionByTab] = useAtom(chartStateRevisionAtom);
    const [tablePaneSnapshotsBySet, setTablePaneSnapshotsBySet] = useState<Record<number, ResultTablePaneSnapshot>>({});
    const [remoteEffectiveRowCountBySet, setRemoteEffectiveRowCountBySet] = useState<Record<number, number | null>>({});
    const remoteEffectiveRowCount = activeSet >= 0 ? (remoteEffectiveRowCountBySet[activeSet] ?? null) : null;
    const rowCount = shouldPrefetchRemoteResult ? (remoteEffectiveRowCount ?? remoteRowCount) : localResults.length;
    const showEmpty = shouldPrefetchRemoteResult ? rowCount === 0 : localResults.length === 0;

    const setUserPickedFalse = useSetAtom(useMemo(() => makeSetUserPickedAtom(tabId, sessionId), [tabId, sessionId]));

    const [setsMeta, setSetsMeta] = useState<ResultSetSummaryMeta[]>([]);
    const [loadedResultMetaSessionId, setLoadedResultMetaSessionId] = useState<string | null>(null);

    const cacheSessionUi = useCallback((cacheSessionId: string, snapshot: Partial<SessionUiSnapshot>) => {
        sessionUiCacheRef.current[cacheSessionId] = {
            ...(sessionUiCacheRef.current[cacheSessionId] ?? {}),
            ...snapshot,
        };
    }, []);

    const cacheSessionMeta = useCallback((cacheSessionId: string, setIndex: number, sessionMeta: CurrentSessionMeta) => {
        const previous = sessionUiCacheRef.current[cacheSessionId] ?? {};
        sessionUiCacheRef.current[cacheSessionId] = {
            ...previous,
            sessionMetaBySet: {
                ...(previous.sessionMetaBySet ?? {}),
                [setIndex]: sessionMeta,
            },
        };
    }, []);

    useEffect(() => {
        const prev = prevStatusRef.current;
        const now = sessionStatus;
        if (prev !== 'running' && now === 'running') {
            setUserPickedFalse(false);
        }
        prevStatusRef.current = now;
    }, [sessionStatus, setUserPickedFalse]);

    useEffect(() => {
        if (!dbReady || !sessionId) {
            setSessionMetas({ columns: [] });
            return;
        }

        let canceled = false;
        (async () => {
            const metas = await listResultSetsMeta(sessionId);
            const currentSessionMeta = metas?.find(m => m.sessionId === sessionId && m.setIndex === activeSet) ?? { columns: [] };
            if (!canceled) {
                cacheSessionMeta(sessionId, activeSet, currentSessionMeta);
                setSessionMetas(currentSessionMeta);
            }
        })();

        return () => {
            canceled = true;
        };
    }, [dbReady, sessionId, dataVersion, activeSet, cacheSessionMeta, listResultSetsMeta, setSessionMetas]);

    const filteredResults = useMemo(() => {
        if (isRemoteFullResult) return [];
        const hasGlobal = query.trim().length > 0;
        const gq = query.trim().toLowerCase();
        if (!hasGlobal) return localResults;

        return localResults.filter(row => {
            if (hasGlobal) {
                let hit = false;
                for (const c of (sessionMetas.columns ?? []).map((x: { name?: string }) => x.name)) {
                    if (!c) continue;
                    const v = row.rowData?.[c];
                    const s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
                    if (s.toLowerCase().includes(gq)) {
                        hit = true;
                        break;
                    }
                }
                if (!hit) return false;
            }
            return true;
        });
    }, [isRemoteFullResult, localResults, sessionMetas, query]);

    const {
        activeFilters,
        filteredResults: columnFilteredResults,
        setColumnFilter,
        removeFilter,
        clearAllFilters,
        replaceFilters,
    } = useVTableFilters({
        results: filteredResults,
        storageKey,
        disableStorage: true,
    });
    const hasActiveResultOperations = query.trim().length > 0 || activeFilters.length > 0;

    const remoteOperations = useMemo(
        () => ({
            sorts: sortState ? [sortState] : undefined,
            filters: activeFilters.length > 0 ? activeFilters : undefined,
            search: query.trim() ? { text: query.trim() } : undefined,
        }),
        [activeFilters, query, sortState],
    );
    const remoteOperationKey = useMemo(() => JSON.stringify(remoteOperations), [remoteOperations]);

    useEffect(() => {
        if (activeSet < 0) return;
        setRemoteEffectiveRowCountBySet(prev => {
            if (prev[activeSet] == null) return prev;
            return {
                ...prev,
                [activeSet]: null,
            };
        });
    }, [activeSet, remoteOperationKey, remoteResultSetId, remoteRowCount]);

    const remoteSource = useMemo(() => {
        if (!remoteResultSetId || !shouldPrefetchRemoteResult || remoteRowCount <= 0) return null;
        return {
            cacheKey: `${remoteResultSetId}:${sessionMetas.dataAvailability ?? 'unknown'}:${remoteOperationKey}`,
            sourceId: remoteResultSetId,
            rowCount: remoteEffectiveRowCount ?? remoteRowCount,
            pageSize: 5000,
            initialRows: hasActiveResultOperations ? undefined : streamedPreviewResults,
            getRows: async (offset: number, limit: number, signal?: AbortSignal) => {
                const response = await readResultSetRows({
                    resultSetId: remoteResultSetId,
                    offset,
                    limit,
                    sorts: remoteOperations.sorts,
                    filters: remoteOperations.filters,
                    search: remoteOperations.search,
                    signal,
                });
                const ready = response.dataAvailability === 'full';
                if (ready && typeof response.rowCount === 'number') {
                    setRemoteEffectiveRowCountBySet(prev => ({
                        ...prev,
                        [activeSet]: response.rowCount,
                    }));
                }
                return {
                    ready,
                    rows: response.rows.map((row, index) => ({
                        tabId,
                        rid: offset + index,
                        rowData: row,
                    })),
                };
            },
        };
    }, [
        activeSet,
        hasActiveResultOperations,
        readResultSetRows,
        remoteEffectiveRowCount,
        remoteOperationKey,
        remoteOperations,
        remoteResultSetId,
        remoteRowCount,
        sessionMetas.dataAvailability,
        shouldPrefetchRemoteResult,
        streamedPreviewResults,
        tabId,
    ]);

    useEffect(() => {
        if (!sessionId || activeSet < 0) return;
        if (sessionMetas.sessionId !== sessionId || sessionMetas.setIndex !== activeSet) return;
        if (hydratedViewStateKey !== `${sessionId}:${activeSet}`) return;

        const nextSnapshot: ResultTablePaneSnapshot = {
            sessionId,
            setIndex: activeSet,
            results: isRemoteFullResult ? EMPTY_RESULTS : columnFilteredResults,
            columnMetas: sessionMetas.columns ?? [],
            remoteSource,
            storageKey,
            activeFilters,
            initialSort: sortState,
            selectedRowIndexes,
            serverSideOperations: isRemoteFullResult,
        };

        setTablePaneSnapshotsBySet(prev => {
            const current = prev[activeSet];
            if (
                current?.sessionId === nextSnapshot.sessionId &&
                current.results === nextSnapshot.results &&
                current.columnMetas === nextSnapshot.columnMetas &&
                current.remoteSource === nextSnapshot.remoteSource &&
                current.storageKey === nextSnapshot.storageKey &&
                current.activeFilters === nextSnapshot.activeFilters &&
                current.initialSort === nextSnapshot.initialSort &&
                current.selectedRowIndexes === nextSnapshot.selectedRowIndexes &&
                current.serverSideOperations === nextSnapshot.serverSideOperations
            ) {
                return prev;
            }

            return {
                ...prev,
                [activeSet]: nextSnapshot,
            };
        });
    }, [
        activeFilters,
        activeSet,
        columnFilteredResults,
        hydratedViewStateKey,
        isRemoteFullResult,
        remoteSource,
        selectedRowIndexes,
        sessionId,
        sessionMetas.columns,
        sessionMetas.sessionId,
        sessionMetas.setIndex,
        sortState,
        storageKey,
    ]);

    useEffect(() => {
        if (!sessionId || activeSet < 0) {
            setHydratedViewStateKey(null);
            setQuery('');
            setSortState(null);
            setSelectedRowIndexes([]);
            replaceFilters([]);
            return;
        }

        // Wait for metadata belonging to this result set before marking its view state as hydrated.
        if (sessionMetas.sessionId !== sessionId || sessionMetas.setIndex !== activeSet) {
            return;
        }

        const viewStateKey = `${sessionId}:${activeSet}`;
        if (hydratedViewStateKey === viewStateKey) {
            return;
        }

        setHydratedViewStateKey(viewStateKey);
        const viewState = (sessionMetas.viewState ?? null) as ResultSetViewState | null;
        persistedViewStateRef.current = JSON.stringify({
            searchText: viewState?.searchText ?? undefined,
            sorts: viewState?.sorts?.[0] ? [viewState.sorts[0]] : undefined,
            filters: viewState?.filters ?? undefined,
            hiddenColumns: [],
            pinnedColumns: [],
            selectedRowIndexes: viewState?.selectedRowIndexes?.length ? viewState.selectedRowIndexes : undefined,
        });

        setQuery(viewState?.searchText ?? '');
        setSortState(viewState?.sorts?.[0] ?? null);
        setSelectedRowIndexes(viewState?.selectedRowIndexes ?? []);
        replaceFilters(deserializeViewFilters(viewState?.filters));
    }, [activeSet, hydratedViewStateKey, replaceFilters, sessionId, sessionMetas.sessionId, sessionMetas.setIndex, sessionMetas.viewState]);

    const chartResultId = isRemoteFullResult && sessionMetas.sessionId === sessionId && sessionMetas.setIndex === activeSet ? remoteResultSetId : null;
    const needsChartSample = Boolean(chartResultId && chartVisible && !sessionMetas.stats?.autoChartProfile?.columnProfiles.length && !streamedPreviewResults.length);
    const savedChartSample = useQuery({
        queryKey: ['result-chart-sample', organizationId, chartResultId],
        enabled: needsChartSample,
        staleTime: Infinity,
        retry: false,
        queryFn: ({ signal }) => readResultSetRows({ resultSetId: chartResultId!, limit: 50, signal }),
    });
    const chartSamplePending = needsChartSample && savedChartSample.isPending;
    const chartSample = useMemo(() => savedChartSample.data?.rows?.map(rowData => ({ rowData })) ?? streamedPreviewResults, [savedChartSample.data?.rows, streamedPreviewResults]);
    const remoteChartSource = useMemo<ComponentProps<typeof SqlResultChartPane>['remoteSource']>(() => {
        if (!chartResultId) return null;
        return {
            cacheKey: JSON.stringify([organizationId, chartResultId, remoteOperations.filters, remoteOperations.search]),
            readChart: (state, signal) =>
                readResultSetChart({
                    resultSetId: chartResultId,
                    xKey: state.xKey,
                    yKey: state.yKey,
                    groupKey: state.groupKey,
                    chartType: state.chartType,
                    timeAxis: state.timeAxis,
                    filters: remoteOperations.filters,
                    search: remoteOperations.search,
                    signal,
                }),
        };
    }, [organizationId, chartResultId, readResultSetChart, remoteOperations.filters, remoteOperations.search]);

    useEffect(() => {
        if (!sessionId || activeSet < 0) {
            return;
        }

        const timeoutId = window.setTimeout(() => {
            const nextViewState = {
                searchText: query || undefined,
                sorts: sortState ? [sortState] : undefined,
                filters: activeFilters.length > 0 ? serializeViewFilters(activeFilters) : undefined,
                hiddenColumns: [],
                pinnedColumns: [],
                selectedRowIndexes: selectedRowIndexes.length > 0 ? selectedRowIndexes : undefined,
            };
            const serialized = JSON.stringify(nextViewState);
            if (persistedViewStateRef.current === serialized) {
                return;
            }
            persistedViewStateRef.current = serialized;
            void updateResultSetViewState(sessionId, activeSet, nextViewState);
        }, 250);

        return () => {
            window.clearTimeout(timeoutId);
        };
    }, [activeFilters, activeSet, query, selectedRowIndexes, sessionId, sortState, updateResultSetViewState]);

    const stats = useMemo(
        () => ({
            filteredCount: isRemoteFullResult ? rowCount : columnFilteredResults.length,
            totalCount: isRemoteFullResult ? remoteRowCount : localResults.length,
        }),
        [columnFilteredResults.length, isRemoteFullResult, localResults.length, remoteRowCount, rowCount],
    );
    const shouldShowWholeResultEmpty = showEmpty && !hasActiveResultOperations;
    const shouldShowFilteredEmpty = showEmpty && hasActiveResultOperations;

    const onStatsChange = useCallback(() => {}, []);
    const handleSelectedRowIndexesChange = useCallback((next: number[]) => {
        setSelectedRowIndexes(prev => {
            if (areNumberArraysEqual(prev, next)) {
                return prev;
            }
            return next;
        });
    }, []);

    /* ---------- Reset on Tab switch ---------- */
    useEffect(() => {
        if (!tabId) return;
        if (lastTabIdRef.current !== tabId) {
            lastTabIdRef.current = tabId;
        }
    }, [tabId]);

    /* ---------- Refresh result-set indices (0..n-1) ---------- */
    useEffect(() => {
        let canceled = false;
        (async () => {
            if (!dbReady || !sessionId) return;
            try {
                const arr = await listResultSetIndices(sessionId);
                if (canceled) return;
                const next = Array.isArray(arr) ? Array.from(new Set(arr.filter(n => Number.isFinite(n) && n >= 0))).sort((a, b) => a - b) : [];
                cacheSessionUi(sessionId, { indices: next });
                setIndices(next);

                if (activeSet >= 0 && !next.includes(activeSet)) {
                    setActiveSet(OVERVIEW_SET);
                }
            } catch {}
        })();
        return () => {
            canceled = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dbReady, sessionId, dataVersion, cacheSessionUi]);

    /* ---------- Pull session status ---------- */
    useEffect(() => {
        let canceled = false;
        (async () => {
            if (!dbReady || !sessionId) {
                if (!canceled) setSessionStatus(null);
                return;
            }
            const sess = await getSession(sessionId);
            if (!canceled) {
                const nextStatus = sess?.status === 'running' || sess?.status === 'success' || sess?.status === 'error' || sess?.status === 'canceled' ? sess.status : null;
                cacheSessionUi(sessionId, { sessionStatus: nextStatus });
                setSessionStatus(nextStatus);
            }
        })();
        return () => {
            canceled = true;
        };
    }, [dbReady, sessionId, dataVersion, getSession, cacheSessionUi]);

    /* ---------- Reset on session change ---------- */
    useEffect(() => {
        if (!sessionId) {
            lastSessionRef.current = null;
            setLoadedResultMetaSessionId(null);
            setResults([]);
            setIndices([]);
            setSetsMeta([]);
            setMeta({});
            setSessionStatus(null);
            setTablePaneSnapshotsBySet({});
            setRemoteEffectiveRowCountBySet({});
            return;
        }
        if (lastSessionRef.current !== sessionId) {
            lastSessionRef.current = sessionId;

            setResults([]);
            setTablePaneSnapshotsBySet({});
            setRemoteEffectiveRowCountBySet({});

            const cached = sessionUiCacheRef.current[sessionId];
            if (cached) {
                setLoadedResultMetaSessionId(cached.setsMeta ? sessionId : null);
                setIndices(cached.indices ?? []);
                setSetsMeta(cached.setsMeta ?? []);
                setSessionMetas(cached.sessionMetaBySet?.[activeSet] ?? { columns: [] });
                setMeta(cached.meta ?? {});
                setSessionStatus(cached.sessionStatus ?? null);
                return;
            }

            setIndices([]);
            setSetsMeta([]);
            setLoadedResultMetaSessionId(null);
            setSessionMetas({ columns: [] });
            setMeta({});
            setSessionStatus(null);
        }
    }, [activeSet, sessionId, setSessionMetas]);

    useEffect(() => {
        if (!sessionId || activeSet < 0) {
            return;
        }

        const cachedSessionMeta = sessionUiCacheRef.current[sessionId]?.sessionMetaBySet?.[activeSet];
        if (cachedSessionMeta) {
            setSessionMetas(cachedSessionMeta);
        }
    }, [activeSet, sessionId, setSessionMetas]);

    useEffect(() => {
        if (!sessionId || !tabId) {
            setResults([]);
            return;
        }

        if (activeSet < 0) {
            setResults([]);
            return;
        }

        if (isRemoteFullResult) {
            setResults([]);
            return;
        }

        // Browser storage is no longer a result data source. Without a server resultSetId,
        // the SQL text can remain selected but the result area must stay empty.
        setResults([]);
    }, [tabId, sessionId, activeSet, dataVersion, isRemoteFullResult]);

    /* ---------- Hydrate session-level meta & keep cache in sync ---------- */
    useEffect(() => {
        let canceled = false;
        (async () => {
            if (!dbReady || !sessionId) {
                if (!canceled) setMeta({});
                return;
            }
            try {
                const sess = await getSession(sessionId);
                if (canceled) return;

                const startedRaw = sess?.startedAt;
                const finishedRaw = sess?.finishedAt;
                const startedAt = startedRaw ? new Date(startedRaw) : undefined;
                const finishedAt = finishedRaw ? new Date(finishedRaw) : undefined;

                const durationMs = sess?.durationMs ?? (startedAt && finishedAt ? finishedAt.getTime() - startedAt.getTime() : undefined);

                setMeta(prev => {
                    const next = {
                        ...prev,
                        startedAt,
                        finishedAt,
                        durationMs,
                        source: isQueryHistoryRestoredSession(tabId, sessionId) ? 'query-history' : (sess?.source ?? undefined),
                        syncing: false,
                    };
                    cacheSessionUi(sessionId, { meta: next });
                    return next;
                });
            } catch {}
        })();
        return () => {
            canceled = true;
        };
    }, [dbReady, sessionId, dataVersion, getSession, tabId, activeSet, sessionStatus, cacheSessionUi]);

    useEffect(() => {
        let canceled = false;
        (async () => {
            if (!dbReady || !sessionId) return;
            try {
                const metas = await listResultSetsMeta(sessionId);
                if (canceled) return;
                if (!metas) return;
                const nextSetsMeta: ResultSetSummaryMeta[] = metas.map(m => {
                    const status: ResultSessionStatus = m.status === 'running' ? 'running' : m.status === 'error' ? 'error' : 'success';
                    return {
                        sessionId: m.sessionId,
                        setIndex: m.setIndex,
                        sqlText: m.sqlText ?? '',
                        title: m.title,
                        status,
                        startedAt: m.startedAt ?? null,
                        finishedAt: m.finishedAt ?? null,
                        durationMs: m.durationMs ?? null,
                        rowCount: m.rowCount ?? null,
                        affectedRows: m.affectedRows ?? null,
                        errorMessage: m.errorMessage ?? null,
                        errorCode: m.errorCode ?? null,
                        limited: m.limited ?? false,
                        limit: m.limit ?? null,
                        byteSize: m.byteSize ?? null,
                        artifactStore: m.artifactStore ?? null,
                        storageFormat: m.storageFormat ?? null,
                        dataAvailability: m.dataAvailability ?? null,
                        createdAt: m.createdAt ?? null,
                        expiresAt: m.expiresAt ?? null,
                    };
                });
                setSetsMeta(nextSetsMeta);

                const next = metas.map(m => m.setIndex).sort((a, b) => a - b);
                cacheSessionUi(sessionId, {
                    indices: next,
                    setsMeta: nextSetsMeta,
                });
                setIndices(next);

                if (activeSet === OVERVIEW_SET && !userPicked && next.length > 0) {
                    autoSetActiveSet(next[next.length - 1]!);
                } else if (activeSet >= 0 && !next.includes(activeSet)) {
                    setActiveSet(OVERVIEW_SET);
                }
            } catch {
                // The metadata request has settled; render the confirmed empty/error state.
            } finally {
                if (!canceled) setLoadedResultMetaSessionId(sessionId);
            }
        })();
        return () => {
            canceled = true;
        };
    }, [activeSet, autoSetActiveSet, dbReady, sessionId, dataVersion, listResultSetsMeta, cacheSessionUi, setActiveSet, userPicked]);

    const overviewItems: OverviewItem[] = useMemo(() => {
        if (!sessionId) return [];

        const scopedMeta = (setsMeta ?? []).filter(m => m.sessionId === sessionId);

        const items: OverviewItem[] = scopedMeta.map(m => {
            const status = (m.status as 'success' | 'error' | 'canceled') ?? 'success';
            return {
                id: `${m.sessionId}:${m.setIndex}`,
                setIndex: m.setIndex,
                title: m.title ?? undefined,
                sql: m.sqlText || `/* Result ${m.setIndex + 1} */`,
                status,
                startedAt: m.startedAt ?? undefined,
                finishedAt: m.finishedAt ?? undefined,
                durationMs: m.durationMs ?? undefined,
                errorMessage: m.errorMessage ?? undefined,
                rowsReturned: typeof m.rowCount === 'number' ? m.rowCount : undefined,
                rowsAffected: typeof m.affectedRows === 'number' ? m.affectedRows : undefined,
                byteSize: typeof m.byteSize === 'number' ? m.byteSize : undefined,
                artifactStore: m.artifactStore ?? undefined,
                storageFormat: m.storageFormat ?? undefined,
                dataAvailability: m.dataAvailability ?? undefined,
                createdAt: m.createdAt ?? undefined,
                expiresAt: m.expiresAt ?? undefined,
            };
        });

        const known = new Set(items.map(i => i.setIndex));

        const safeIndices = sessionId ? (indices ?? []) : [];

        const extras: OverviewItem[] = safeIndices
            .filter((i: number) => !known.has(i))
            .map((i: number) => ({
                id: `${sessionId}:${i}`,
                setIndex: i,
                sql: `/* Result ${i + 1} */`,
                status: sessionStatus === 'running' ? 'running' : sessionStatus === 'error' ? 'error' : sessionStatus === 'canceled' ? 'canceled' : 'success',
            }));

        return [...items, ...extras].sort((a, b) => a.setIndex - b.setIndex);
    }, [sessionId, setsMeta, indices, sessionStatus]);

    const execMetaBySet: Record<number, ExecMeta> = useMemo(() => {
        const map: Record<number, ExecMeta> = {};
        for (const i of indices) {
            const isActive = i === activeSet;
            const m = setsMeta.find(x => x.setIndex === i);

            const runningRemote = m?.status === 'running' || runningTabs[tabId] === 'running';
            const runningLocal = false;

            map[i] = {
                runningRemote,
                runningLocal,
                executionMs: m?.durationMs ?? undefined,
                rowsReturned: typeof m?.rowCount === 'number' ? m!.rowCount! : undefined,
                rowsAffected: typeof m?.affectedRows === 'number' ? m!.affectedRows! : undefined,
                byteSize: typeof m?.byteSize === 'number' ? m.byteSize : undefined,
                sqlText: m?.sqlText ?? undefined,
                limitApplied: m?.limited ?? false,
                limitValue: typeof m?.limit === 'number' ? m.limit : undefined,
                truncated: isActive ? !!meta.truncated : false,
                startedAt: m?.startedAt ?? undefined,
                finishedAt: m?.finishedAt ?? undefined,
                errorMessage: m?.errorMessage ?? undefined,
                errorCode: m?.errorCode ?? undefined,
                source: typeof meta.source === 'string' ? meta.source : undefined,
            };
        }
        return map;
    }, [activeSet, indices, setsMeta, runningTabs, tabId, meta.truncated, meta.source]);

    useEffect(() => {
        if (!onActiveResultChange || !tabId) return;
        const selected = setsMeta.find(set => set.sessionId === sessionId && set.setIndex === activeSet);
        const detail = sessionMetas.sessionId === sessionId && sessionMetas.setIndex === activeSet ? sessionMetas : null;
        onActiveResultChange(
            tabId,
            selected
                ? {
                      ...detail,
                      sessionId: selected.sessionId,
                      setIndex: selected.setIndex,
                      sqlText: selected.sqlText,
                      title: selected.title ?? null,
                      status: selected.status === 'error' ? 'error' : selected.status === 'running' ? 'running' : 'success',
                      errorMessage: selected.errorMessage,
                      startedAt: selected.startedAt,
                      finishedAt: selected.finishedAt,
                  }
                : detail,
        );
    }, [activeSet, onActiveResultChange, sessionId, sessionMetas, setsMeta, tabId]);

    /* ---------- actions ---------- */

    function downloadInline(format: 'csv' | 'json') {
        if (!plugin || !tabId || !sessionId || sessionMetas.sessionId !== sessionId) return;
        try {
            const file = pluginResultDownload(format, {
                columns: (sessionMetas.columns ?? []).map(column => column.name),
                rows: columnFilteredResults.map(row => row.rowData),
                sources: plugin.snapshot?.pinned(tabId),
                more: limited,
                ms: sessionMetas.durationMs,
            });
            saveTextDownload(file, locale);
        } catch (error) {
            if (!(error instanceof Error && error.message === 'CANCELLED')) toast.error(snapshotText('downloadError'));
        }
    }

    const handleDownloadCsv = useCallback(async () => {
        if (remoteResultSetId) {
            const created = await exportResultSet({
                resultSetId: remoteResultSetId,
                format: 'csv',
                sorts: remoteOperations.sorts,
                filters: remoteOperations.filters,
                search: remoteOperations.search,
            });
            window.location.href = created.downloadUrl;
            return;
        }
    }, [exportResultSet, remoteOperations.filters, remoteOperations.search, remoteOperations.sorts, remoteResultSetId]);

    /* ---------- render ---------- */

    if (!tabId) {
        return <div className="h-full flex items-center justify-center text-sm text-muted-foreground bg-card">{t('Results.SelectTab')}</div>;
    }

    const isLiveExecution = runningTabs[tabId] === 'running' || sessionStatus === 'running';
    const isResultMetadataLoading = shouldShowResultMetadataLoading({
        sessionId,
        loadedSessionId: loadedResultMetaSessionId,
        hasCachedMetadata: Boolean(sessionId && sessionUiCacheRef.current[sessionId]?.setsMeta),
        activeSet,
        activeMetaSessionId: sessionMetas.sessionId,
        activeMetaSetIndex: sessionMetas.setIndex,
        isLiveExecution,
    });
    const isRestoringPersistedResult = isResultMetadataLoading && !isLiveExecution;

    function renderResult() {
        if (noSessionId) {
            const emptyResultMessage = workspaceScope.workspaceMode === 'agent' ? t('Results.AgentRunQueryFirst') : t('Results.RunQueryFirst');
            return <div className="h-full flex items-center justify-center px-4 text-center text-sm bg-card text-muted-foreground">{emptyResultMessage}</div>;
        }
        if (isResultMetadataLoading) {
            return (
                <div className="flex h-full items-center justify-center bg-card text-sm text-muted-foreground">
                    <DelayedLoader label={t(isRestoringPersistedResult ? 'Results.RestoringResults' : 'Results.LoadingResults')} />
                </div>
            );
        }
        const hasRenderableRows = activeSet >= 0 && (isRemoteFullResult ? rowCount > 0 : localResults.length > 0);
        const hasRenderableResult = activeSet >= 0 && (hasRenderableRows || execMetaBySet?.[activeSet]?.errorMessage);
        if (isLiveExecution && !hasRenderableResult) {
            return (
                <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
                    <Badge variant="outline" className="gap-1">
                        <DelayedLoader variant="inline" className="size-3.5" />
                        {t('Results.WaitingForResults')}
                    </Badge>
                </div>
            );
        }
        // if (showLocalLoading) {
        //     return (
        //         <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
        //             <Badge variant="outline" className="gap-1">
        //                 <RefreshCw className="h-3.5 w-3.5 animate-spin" />
        //                 Prepare to display...
        //             </Badge>
        //         </div>
        //     );
        // }

        if (activeSet === OVERVIEW_SET) {
            return (
                <OverviewTable
                    items={overviewItems}
                    onOpenResultBySetIndex={i => {
                        setActiveSet(i);
                    }}
                />
            );
        }
        if (execMetaBySet?.[activeSet]?.errorMessage) {
            return (
                <SQLErrorAlert message={execMetaBySet?.[activeSet]?.errorMessage} errorCode={execMetaBySet?.[activeSet]?.errorCode} tabId={tabId} onOpenCopilot={onOpenCopilot} />
            );
        }
        if (shouldShowWholeResultEmpty) {
            return <div className="h-full bg-card flex items-center justify-center text-sm text-muted-foreground">{t('Results.NoResults')}</div>;
        }
        return (
            <SqlResultView
                view={currentViewMode}
                onViewChange={value => {
                    setViewModesByKey(prev => {
                        if (prev[viewModeKey] === value) return prev;
                        return {
                            ...prev,
                            [viewModeKey]: value,
                        };
                    });
                }}
                filters={
                    <>
                        <VTableSearchBar
                            query={query}
                            className="w-80 max-w-full"
                            onQueryChange={setQuery}
                            onClearQuery={() => setQuery('')}
                            filteredCount={stats.filteredCount}
                            totalCount={stats.totalCount}
                        />
                        <VTableFilters
                            activeFilters={activeFilters}
                            columnsRaw={sessionMetas.columns ?? []}
                            onUpsertFilter={setColumnFilter}
                            onRemoveFilter={removeFilter}
                            onClearAllFilters={clearAllFilters}
                            className="border-0 bg-transparent px-0 py-0"
                        />
                    </>
                }
                actions={
                    <>
                        {isResult && currentViewMode === 'table' && (
                            <DropdownMenu>
                                <DropdownMenuTrigger
                                    render={
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-7 w-7 mr-1 cursor-pointer"
                                            title={t('Results.DownloadCsvTitle')}
                                            aria-label={t('Results.DownloadCsvTitle')}
                                        />
                                    }
                                >
                                    <MoreHorizontal className="h-3.5 w-3.5" />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                    <DropdownMenuItem
                                        onClick={() => (plugin ? downloadInline('csv') : void handleDownloadCsv())}
                                        disabled={plugin ? !columnFilteredResults.length : rowCount <= 0}
                                        className="cursor-pointer"
                                    >
                                        <Download />
                                        CSV
                                    </DropdownMenuItem>
                                    {plugin && (
                                        <DropdownMenuItem onClick={() => downloadInline('json')} className="cursor-pointer">
                                            <Download />
                                            JSON
                                        </DropdownMenuItem>
                                    )}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}
                    </>
                }
                tables={
                    <>
                        {Object.values(tablePaneSnapshotsBySet).map(snapshot => {
                            const visible =
                                currentViewMode === 'table' &&
                                snapshot.setIndex === activeSet &&
                                sessionMetas.sessionId === snapshot.sessionId &&
                                sessionMetas.setIndex === snapshot.setIndex &&
                                hydratedViewStateKey === `${snapshot.sessionId}:${snapshot.setIndex}`;
                            const paneActiveFilters = visible ? activeFilters : snapshot.activeFilters;

                            return (
                                <SqlResultTablePane
                                    key={`${snapshot.sessionId}:${snapshot.setIndex}`}
                                    visible={visible}
                                    testId={`result-set-table-${snapshot.setIndex}`}
                                    results={visible ? (isRemoteFullResult ? EMPTY_RESULTS : columnFilteredResults) : snapshot.results}
                                    columnMetas={visible ? (sessionMetas.columns ?? []) : snapshot.columnMetas}
                                    remoteSource={visible ? remoteSource : snapshot.remoteSource}
                                    storageKey={visible ? storageKey : snapshot.storageKey}
                                    onStatsChange={onStatsChange}
                                    setInspectorOpen={visible ? setInspectorOpen : undefined}
                                    setInspectorMode={visible ? setInspectorMode : undefined}
                                    setInspectorPayload={visible ? setInspectorPayload : undefined}
                                    activeFilters={paneActiveFilters}
                                    onUpsertFilter={visible ? setColumnFilter : undefined}
                                    onRemoveFilter={visible ? removeFilter : undefined}
                                    onClearAllFilters={visible ? clearAllFilters : undefined}
                                    showFiltersBar={false}
                                    initialSort={visible ? sortState : snapshot.initialSort}
                                    selectedRowIndexes={visible ? selectedRowIndexes : snapshot.selectedRowIndexes}
                                    isActive={visible && isActiveTab}
                                    serverSideOperations={visible ? isRemoteFullResult : snapshot.serverSideOperations}
                                    onSortChange={visible ? setSortState : undefined}
                                    onSelectedRowIndexesChange={visible ? handleSelectedRowIndexesChange : undefined}
                                />
                            );
                        })}
                    </>
                }
                charts={
                    <>
                        {chartSamplePending && <DelayedLoader className="m-auto p-2" label={t('Results.LoadingResults')} />}
                        {chartVisible && needsChartSample && savedChartSample.error && (
                            <p role="alert" className="m-auto text-sm">
                                {savedChartSample.error.message}
                            </p>
                        )}
                        {chartVisible && !chartSamplePending && !(needsChartSample && savedChartSample.error) && (
                            <SqlResultChartPane
                                quickEdit
                                visible
                                key={`${viewModeKey}:${chartStateVersionByTab[viewModeKey] ?? 0}`}
                                rows={isRemoteFullResult ? chartSample : columnFilteredResults}
                                columnsRaw={savedChartSample.data?.columns ?? sessionMetas.columns}
                                resultStats={sessionMetas.stats}
                                remoteSource={remoteChartSource}
                                truncated={!isRemoteFullResult && Boolean(execMetaBySet[activeSet]?.truncated)}
                                stateKey={viewModeKey}
                                initialState={chartStatesByKey[viewModeKey]}
                                onResetState={() => {
                                    setChartStatesByKey(prev => {
                                        if (!prev[viewModeKey]) {
                                            return prev;
                                        }

                                        const next = { ...prev };
                                        delete next[viewModeKey];
                                        return next;
                                    });
                                    setChartStateVersionByTab(prev => ({
                                        ...prev,
                                        [viewModeKey]: (prev[viewModeKey] ?? 0) + 1,
                                    }));
                                }}
                                onCommitState={state => setChartStatesByKey(prev => ({ ...prev, [viewModeKey]: state }))}
                                onSaveArtifact={
                                    remoteResultSetId
                                        ? nextState => {
                                              void executeActionClient<{ id: string }>(
                                                  'artifact.chart.create',
                                                  {
                                                      sourceArtifactId: `artifact_${remoteResultSetId}`,
                                                      title: nextState.title?.trim().slice(0, 160) || undefined,
                                                      chartState: nextState,
                                                  },
                                                  { organizationId },
                                              )
                                                  .then(() => toast.success('Chart saved to Artifacts.'))
                                                  .catch(error => toast.error(error instanceof Error ? error.message : 'Failed to save chart.'));
                                          }
                                        : undefined
                                }
                                onApplyFilters={(filters, options) => {
                                    if (!options?.append) {
                                        clearAllFilters();
                                    }

                                    filters.forEach(filter => {
                                        setColumnFilter(filter);
                                    });
                                }}
                            />
                        )}
                    </>
                }
                inspector={
                    <InspectorPanel
                        open={inspectorOpen}
                        setOpen={setInspectorOpen}
                        mode={inspectorMode}
                        payload={inspectorPayload}
                        rowViewMode={rowViewMode}
                        setRowViewMode={setRowViewMode}
                        inspectorWidth={inspectorWidth}
                        setInspectorWidth={setInspectorWidth}
                    />
                }
                empty={
                    shouldShowFilteredEmpty ? (
                        <div className="absolute inset-0 z-20 flex items-center justify-center bg-card text-sm text-muted-foreground">{t('Results.NoResults')}</div>
                    ) : undefined
                }
            />
        );
    }

    const showMemory =
        memoryNotice &&
        access.isSuccess &&
        !plugin &&
        knowledgeMode !== 'none' &&
        workspaceScope.workspaceMode === 'human' &&
        isActiveTab &&
        sessionStatus === 'success' &&
        runningTabs[tabId] === 'success' &&
        sessionMetas.sessionId === sessionId &&
        sessionMetas.setIndex === activeSet &&
        execMetaBySet[activeSet]?.source === 'sql-console' &&
        matchesMemoryRun(memoryNotice, {
            organizationId,
            userId: access.data.userId,
            connectionId: workspaceScope.connectionId ?? currentConnection?.connection?.id,
            tabId,
            sessionId: sessionIdFromAtom,
            setIndex: activeSet,
        });
    return (
        <SqlResults
            tabs={<Toolbar indices={indices} titles={Object.fromEntries(setsMeta.map(set => [set.setIndex, set.title]))} activeSet={activeSet} onSetActiveSet={setActiveSet} />}
            notice={
                storageLimitApplied || showMemory ? (
                    <>
                        {storageLimitApplied && <div className="border-b bg-muted/50 px-3 py-2 text-xs text-muted-foreground">{t('Results.StorageLimitPreviewOnly')}</div>}
                        {showMemory && memoryNotice && (
                            <MemorySuggestionCard
                                key={memoryNotice.sessionId}
                                source="sql"
                                suggestion={memoryNotice.suggestion}
                                onClose={() => setMemoryNotice(active => (active === memoryNotice ? null : active))}
                            />
                        )}
                    </>
                ) : undefined
            }
            meta={execMetaBySet?.[activeSet]}
            showStatus={isResult}
            limited={shouldShowLimitNotice}
        >
            {renderResult()}
        </SqlResults>
    );
}

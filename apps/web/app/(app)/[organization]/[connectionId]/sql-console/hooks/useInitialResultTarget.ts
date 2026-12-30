'use client';

import { useReportUpdates } from '@/components/work-documents/report-update-context';
import { useEffect, useRef } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';

import { notifySqlConsoleResultDataUpdated } from '@/lib/client/sql-console-result-store';
import type { UITabPayload } from '@dory/shared/types/tabs';
import { sessionIdByTabAtom } from '../sql-console.store';
import { resolveInitialResultTargetTabId, type SqlWorkspaceInitialResultTarget } from '../initial-result-target';
import { markQueryHistoryRestoredSession } from '../query-history-result-restore';
import { chartStateRevisionAtom, chartStatesByKeyAtom, resultChartStateKey, viewModesByTabAtom } from '../components/result-table/components/charts/stores/chart-state.atoms';
import { upsertActiveSetAtom } from '../components/result-table/stores/active-set.atoms';
import { getSessionStorageKey, type SqlWorkspaceScope } from '../workspace-scope';

export function useInitialResultTarget({
    target,
    tabs,
    areTabsHydrated,
    isLoading,
    addTab,
    setActiveTabId,
    workspaceScope,
}: {
    target?: SqlWorkspaceInitialResultTarget | null;
    tabs: UITabPayload[];
    areTabsHydrated: boolean;
    isLoading: boolean;
    addTab: (payload?: { tabName?: string; content?: string; activate?: boolean }) => Promise<string>;
    setActiveTabId: (tabId: string) => void;
    workspaceScope: SqlWorkspaceScope;
}) {
    const report = useReportUpdates();
    const setChartRevision = useSetAtom(chartStateRevisionAtom);
    const setCharts = useSetAtom(chartStatesByKeyAtom),
        setViews = useSetAtom(viewModesByTabAtom);
    const sessionIdMap = useAtomValue(sessionIdByTabAtom);
    const setSessionIdMap = useSetAtom(sessionIdByTabAtom);
    const setActiveSet = useSetAtom(upsertActiveSetAtom);
    const restoringRef = useRef<string | null>(null);
    const restoredRef = useRef<string | null>(null);
    const tabsRef = useRef(tabs);
    tabsRef.current = tabs;
    const targetKey = target ? `${target.tabId}:${target.sessionId}:${target.setIndex}` : report?.sourceQueries.length ? `report:${report.workId}` : null;

    useEffect(() => {
        if (!targetKey || !areTabsHydrated || isLoading || restoredRef.current === targetKey || restoringRef.current === targetKey) return;

        restoringRef.current = targetKey;
        const restore = async (target: SqlWorkspaceInitialResultTarget, activate: boolean, artifactId?: string) => {
            const existingTabId = resolveInitialResultTargetTabId(tabsRef.current, sessionIdMap, target);
            const resolvedTabId = existingTabId ?? (await addTab({ tabName: target.title, content: target.sql ?? '', activate }));

            if (resolvedTabId !== target.tabId) report?.onRestoreTab(target.tabId, resolvedTabId, artifactId);
            const key = resultChartStateKey(resolvedTabId, target.sessionId, target.setIndex);
            if (report && !target.chart) setViews(previous => ({ ...previous, [key]: 'table' }));
            if (target.chart) {
                setChartRevision(previous => ({ ...previous, [key]: (previous[key] ?? 0) + 1 }));
                setCharts(previous => ({ ...previous, [key]: target.chart! }));
                setViews(previous => ({ ...previous, [key]: 'charts' }));
            }
            if (activate) setActiveTabId(resolvedTabId);
            setSessionIdMap(previous => ({ ...previous, [resolvedTabId]: target.sessionId }));
            setActiveSet({
                tabId: resolvedTabId,
                sessionId: target.sessionId,
                activeSet: target.setIndex,
                userPicked: true,
            });
            try {
                localStorage.setItem(getSessionStorageKey(resolvedTabId, workspaceScope), target.sessionId);
                markQueryHistoryRestoredSession(resolvedTabId, target.sessionId);
            } catch {
                // Browser storage is only a restoration optimization.
            }
        };

        const initialize = async () => {
            if (target) await restore(target, true);
            else if (report) {
                // The toolbar has no explicit result. Seed an empty Console without
                // executing SQL, or reconnect previously restored tabs without changing focus.
                const empty = !tabsRef.current.some(tab => tab.tabType === 'sql' && tab.content?.trim());
                for (const [index, query] of report.sourceQueries.entries()) {
                    if (empty) await restore({ ...query, strictSql: true }, index === 0, query.artifactId);
                    else {
                        const id = resolveInitialResultTargetTabId(tabsRef.current, sessionIdMap, { ...query, strictSql: true });
                        if (id && id !== query.tabId) report.onRestoreTab(query.tabId, id, query.artifactId);
                    }
                }
            }
            notifySqlConsoleResultDataUpdated();
            restoredRef.current = targetKey;
        };

        void initialize()
            .catch(error => {
                console.error('[useInitialResultTarget] failed to restore Artifact result', error);
            })
            .finally(() => {
                if (restoringRef.current === targetKey) restoringRef.current = null;
            });
    }, [
        report,
        setChartRevision,
        setCharts,
        setViews,
        addTab,
        areTabsHydrated,
        isLoading,
        sessionIdMap,
        setActiveSet,
        setActiveTabId,
        setSessionIdMap,
        target,
        targetKey,
        workspaceScope,
    ]);
}

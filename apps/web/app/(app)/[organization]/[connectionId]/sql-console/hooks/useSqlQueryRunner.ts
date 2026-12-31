'use client';

import type { MemorySuggestion } from '@dory/shared/types/knowledge-memory';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { refreshCandidates } from '@/components/knowledge/candidate-client';
import { useQueryState } from 'nuqs';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { appliedDraftsAtom, eligibleMemoryRun, memoryNoticeAtom, proofForExecution, type MemoryRun } from '../memory-run';
import { useSqlSource } from '@/components/app-workspace/sql-source';
import { sqlSourceResult } from '@/lib/apps/sql-source';
import { useAppError } from '@/lib/apps/client';
import { useReportUpdates } from '@/components/work-documents/report-update-context';
import { normalizeSqlConsoleResultSnapshot, type SqlConsoleResultUpdatePayload } from '@/lib/client/sql-console-result-snapshot';
import { useCallback, useMemo, useRef, useEffect } from 'react';
import { useStore, useAtom, useAtomValue, useSetAtom } from 'jotai';
import { executeActionClient } from '@/lib/actions/client';
import { notifySqlConsoleResultDataUpdated } from '@/lib/client/sql-console-result-store';
import { runSqlQueryStream, type QueryExecutePayload } from '@/lib/client/sql-console-query-stream';
import { fetchTablePreview } from '../../../components/table-browser/lib/fetch-table-preview';
import { SQLTab } from '@dory/shared/types/tabs';
import { QUERY_HISTORY_UPDATED_EVENT, runningTabsAtom, sessionIdByTabAtom } from '../sql-console.store';
import { SQLEditorHandle } from '../components/sql-editor';
import { useTranslations } from 'next-intl';
import { activeTabIdAtom, columnsCacheAtom, currentConnectionAtom, schemaMetadataRefreshAtom } from '@/shared/stores/app.store';
import { getSessionStorageKey, normalizeSqlWorkspaceScope, type SqlWorkspaceScope } from '../workspace-scope';
import { clearQueryHistoryRestoredSession } from '../query-history-result-restore';

type QueryResultSetSummary = {
    sqlOp?: unknown;
    status?: unknown;
};

function genSessionId() {
    const randomUUID = globalThis.crypto?.randomUUID;
    return typeof randomUUID === 'function' ? randomUUID.call(globalThis.crypto) : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function hasSuccessfulSchemaChange(payload: unknown) {
    const queryResultSets = payload && typeof payload === 'object' && 'queryResultSets' in payload ? (payload as { queryResultSets?: unknown }).queryResultSets : null;
    const resultSets = Array.isArray(queryResultSets) ? (queryResultSets as QueryResultSetSummary[]) : [];
    return resultSets.some(resultSet => resultSet?.status === 'success' && resultSet?.sqlOp === 'DDL');
}

function isQueryExecutePayload(value: unknown): value is QueryExecutePayload {
    if (!value || typeof value !== 'object') return false;
    const payload = value as Partial<QueryExecutePayload>;
    return Boolean(payload.session && typeof payload.session === 'object' && Array.isArray(payload.queryResultSets) && Array.isArray(payload.results));
}

function notifyQueryHistoryUpdated(connectionId?: string | null) {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent(QUERY_HISTORY_UPDATED_EVENT, { detail: { connectionId: connectionId ?? null } }));
}

export function useSqlQueryRunner({
    activeDatabase,
    activeSchema,
    userId,
    prepareTab,
    workspaceScope,
}: {
    activeDatabase: string | null | undefined;
    activeSchema?: string | null;
    userId: string | undefined;
    prepareTab: (tabId: string, content: string) => Promise<unknown>;
    workspaceScope?: SqlWorkspaceScope;
}) {
    const report = useReportUpdates();
    const plugin = useSqlSource();
    const store = useStore();
    const organizationId = useOrganizationId();
    const [knowledgeMode] = useQueryState('knowledgeMode');
    const cache = useQueryClient();
    const { mutate: suggestMemory } = useMutation({
        retry: false,
        networkMode: 'always',
        gcTime: 0,
        mutationFn: ({ run, sqlDraftProof }: { run: MemoryRun; sqlDraftProof?: string }) =>
            executeActionClient<MemorySuggestion | null>(
                'knowledge.suggestMemory',
                { connectionId: run.connectionId, sessionId: run.sessionId, setIndex: 0, sqlDraftProof },
                { organizationId: run.organizationId, currentConnectionId: run.connectionId },
            ),
        onSuccess: (suggestion, { run, sqlDraftProof }) => {
            if (suggestion?.candidateId) void refreshCandidates(cache, run.organizationId, run.userId);
            if (
                !suggestion ||
                (sqlDraftProof && store.get(appliedDraftsAtom)[run.tabId]?.proof !== sqlDraftProof) ||
                suggestion.connectionId !== run.connectionId ||
                store.get(activeTabIdAtom) !== run.tabId ||
                store.get(sessionIdByTabAtom)[run.tabId] !== run.sessionId
            )
                return;
            store.set(memoryNoticeAtom, { ...run, suggestion });
        },
    });
    const errorLabel = useAppError();
    const userReady = !!userId || !!plugin;
    const t = useTranslations('SqlConsole');
    const currentConnection = useAtomValue(currentConnectionAtom);
    const setSchemaMetadataRefresh = useSetAtom(schemaMetadataRefreshAtom);
    const setColumnsCache = useSetAtom(columnsCacheAtom);
    const normalizedWorkspaceScope = useMemo(() => normalizeSqlWorkspaceScope(workspaceScope), [workspaceScope]);

    const editorRef = useRef<SQLEditorHandle | null>(null);
    const abortControllersRef = useRef<Record<string, AbortController | undefined>>({});
    const [sessionIdMap, setSessionIdMap] = useAtom(sessionIdByTabAtom);
    const [runningTabs, setRunningTabs] = useAtom(runningTabsAtom);

    const pluginSession = plugin?.sessionId;
    useEffect(() => {
        if (!pluginSession) return;
        const controllers = abortControllersRef.current;
        return () => {
            for (const controller of Object.values(controllers)) controller?.abort();
        };
    }, [pluginSession]);

    const runQuery = useCallback(
        async (tab: SQLTab, options?: { sqlOverride?: string; databaseOverride?: string | null; limit?: number | null }) => {
            if (!tab || !userReady) return;

            const tabId = tab.tabId;
            const sql = editorRef.current?.getValue(tabId) ?? (tab.tabType === 'sql' ? (tab.content ?? '') : '');
            const sqlText = (options?.sqlOverride ?? (tab.tabType === 'sql' ? (sql ?? '') : '')).trim();
            const draft = store.get(appliedDraftsAtom)[tabId];
            const sqlDraftProof = proofForExecution(draft, sql, sqlText, activeSchema);
            let database: string | null = null;

            if (options?.databaseOverride) {
                database = options.databaseOverride;
            } else if (tab.tabType === 'table' && tab.databaseName) {
                database = tab.databaseName;
            } else if (activeDatabase) {
                database = activeDatabase;
            }

            if (tab.tabType === 'sql' && !sqlText) return;
            if (tab.tabType === 'table' && (!database || !tab.tableName || !tab.connectionId)) return;
            const tableName = tab.tabType === 'table' ? tab.tableName : undefined;

            const stopOnError = false;
            const source = tab.tabType === 'table' ? 'data-preview' : 'sql-console';
            const queryConnectionId = tab.connectionId ?? normalizedWorkspaceScope.connectionId ?? currentConnection?.connection?.id ?? null;

            if (tab.tabType === 'sql') report?.onRunStart(tabId);
            store.set(memoryNoticeAtom, null);
            setRunningTabs(p => ({ ...p, [tabId]: 'running' }));
            const controller = new AbortController();
            abortControllersRef.current[tabId] = controller;

            const sessionId = (plugin ? 'plugin:' : '') + genSessionId();
            setSessionIdMap(p => ({ ...p, [tabId]: sessionId }));
            try {
                const key = getSessionStorageKey(tabId, { ...normalizedWorkspaceScope, connectionId: queryConnectionId });
                if (plugin) localStorage.removeItem(key);
                else localStorage.setItem(key, sessionId);
                clearQueryHistoryRestoredSession(tabId);
            } catch {
                // ignore
            }

            try {
                let payload: QueryExecutePayload | null = null;
                let streamFinished = false;
                if (plugin) {
                    const sources = plugin.snapshot?.pinned(tabId);
                    const input = { sessionId, tabId, connectionId: plugin.connectionId, database, sqlText, startedAt: Date.now() };
                    // Keep only the latest result per open tab. Inline rows never go through window events or server persistence.
                    const publish = (update: SqlConsoleResultUpdatePayload) => {
                        const snapshot = normalizeSqlConsoleResultSnapshot(update);
                        const sessions = store.get(sessionIdByTabAtom);
                        if (!snapshot || sessions[tabId] !== sessionId) return;
                        const active = new Set(Object.values(sessions));
                        store.set(plugin.results, previous => ({
                            ...Object.fromEntries(Object.entries(previous).filter(([id]) => active.has(id))),
                            [sessionId]: snapshot,
                        }));
                    };
                    publish({ session: { ...input, status: 'running' }, queryResultSets: [], meta: { plannedResultSets: [{ setIndex: 0, sqlText }] } });
                    try {
                        if (queryConnectionId !== plugin.connectionId || tab.tabType !== 'sql') throw Error('INVALID_REQUEST');
                        const result = await plugin.execute(sqlText, database, options?.limit, controller.signal, tabId);
                        payload = sqlSourceResult(input, result);
                    } catch (error) {
                        payload = sqlSourceResult(input, undefined, errorLabel(controller.signal.aborted ? 'CANCELLED' : error), controller.signal.aborted);
                    }
                    if (abortControllersRef.current[tabId] !== controller) return;
                    const { status, durationMs } = payload.session;
                    if (status !== 'running')
                        store.set(plugin.history, items =>
                            [
                                {
                                    id: sessionId,
                                    sources,
                                    sql_text: sqlText,
                                    status,
                                    subtitle: database ?? undefined,
                                    duration_ms: durationMs,
                                    created_at: new Date(input.startedAt).toISOString(),
                                },
                                ...items,
                            ].slice(0, 50),
                        );
                    publish(payload);
                } else if (tab.tabType === 'table') {
                    const res = await fetchTablePreview({
                        connectionId: tab.connectionId,
                        databaseName: database as string,
                        tableName: tableName as string,
                        limit: tab.dataView?.limit,
                        sessionId,
                        tabId,
                        source,
                        signal: controller.signal,
                    });
                    payload = isQueryExecutePayload(res.data) ? res.data : null;
                    notifySqlConsoleResultDataUpdated(payload);
                } else {
                    await prepareTab(tabId, sql);
                    await runSqlQueryStream({
                        input: {
                            sql: sqlText,
                            ...(report ? { reportWorkId: report.workId } : {}),
                            database,
                            schema: database === activeDatabase ? activeSchema : undefined,
                            limit: options?.limit,
                            stopOnError,
                            sessionId,
                            userId,
                            tabId,
                            source,
                            connectionId: queryConnectionId ?? undefined,
                        },
                        currentConnectionId: queryConnectionId,
                        signal: controller.signal,
                        onEvent: async event => {
                            if (event.type === 'error') {
                                throw Object.assign(new Error(event.payload.message), {
                                    code: event.payload.code,
                                });
                            }

                            if ('payload' in event && event.payload && 'session' in event.payload) {
                                payload = event.payload;
                                streamFinished = event.type === 'session-finished';
                                if (event.type === 'session-started' || event.type === 'result-completed' || event.type === 'session-finished') {
                                    notifySqlConsoleResultDataUpdated(event.payload);
                                }
                            }
                        },
                    });
                }

                if (!payload || !payload.session) {
                    throw new Error(t('Errors.InvalidSessionData'));
                }
                const finalPayload = payload;

                if (tab.tabType === 'sql' && hasSuccessfulSchemaChange(finalPayload)) {
                    setSchemaMetadataRefresh(prev => ({
                        connectionId: queryConnectionId,
                        database,
                        version: prev.version + 1,
                    }));
                    setColumnsCache({});
                }

                const finalStatus =
                    finalPayload.session.status === 'error' || finalPayload.session.status === 'canceled' || finalPayload.session.status === 'success'
                        ? finalPayload.session.status
                        : 'success';

                setRunningTabs(p => ({
                    ...p,
                    [tabId]: finalStatus,
                }));
                if (report && finalPayload.session.status === 'success' && !controller.signal.aborted && abortControllersRef.current[tabId] === controller && sql.includes(sqlText))
                    report.onExecution(finalPayload, sql, sqlText === sql.trim() ? sql : sqlText);
                notifyQueryHistoryUpdated(queryConnectionId);
                // Wait for EOF so a failed stream cannot prompt and the audit row is committed.
                if (
                    !plugin &&
                    !report &&
                    normalizedWorkspaceScope.workspaceMode === 'human' &&
                    knowledgeMode !== 'none' &&
                    userId &&
                    queryConnectionId &&
                    !controller.signal.aborted &&
                    abortControllersRef.current[tabId] === controller &&
                    store.get(activeTabIdAtom) === tabId &&
                    store.get(sessionIdByTabAtom)[tabId] === sessionId
                ) {
                    const run = { organizationId, userId, connectionId: queryConnectionId, tabId, sessionId };
                    if (sqlDraftProof && store.get(appliedDraftsAtom)[tabId] === draft && eligibleMemoryRun(run, finalPayload, streamFinished))
                        suggestMemory({ run, sqlDraftProof });
                }
            } catch (e: unknown) {
                console.error('[SQLConsoleClient.runQuery] error:', e);
                if (e instanceof Error && e.name === 'AbortError') {
                    setRunningTabs(p => ({ ...p, [tabId]: 'canceled' }));
                    notifyQueryHistoryUpdated(queryConnectionId);
                } else {
                    setRunningTabs(p => ({ ...p, [tabId]: 'error' }));
                    notifyQueryHistoryUpdated(queryConnectionId);
                }
            } finally {
                const stored = abortControllersRef.current[tabId];
                if (stored && stored === controller) {
                    delete abortControllersRef.current[tabId];
                }
            }
        },
        [
            store,
            organizationId,
            knowledgeMode,
            suggestMemory,
            plugin,
            errorLabel,
            report,
            userReady,
            activeDatabase,
            activeSchema,
            setRunningTabs,
            setSessionIdMap,
            setSchemaMetadataRefresh,
            setColumnsCache,
            userId,
            prepareTab,
            t,
            currentConnection?.connection?.id,
            normalizedWorkspaceScope,
        ],
    );

    const cancelQuery = useCallback(
        (tab: SQLTab) => {
            if (!tab) return;
            const tabId = tab.tabId;

            const controller = abortControllersRef.current[tabId];
            if (controller) {
                controller.abort();
            }

            if (plugin) return;
            let sessionId = sessionIdMap[tabId];
            if (!sessionId) {
                try {
                    sessionId =
                        (localStorage.getItem(
                            getSessionStorageKey(tabId, {
                                ...normalizedWorkspaceScope,
                                connectionId: tab.connectionId ?? normalizedWorkspaceScope.connectionId ?? currentConnection?.connection?.id ?? null,
                            }),
                        ) as string) ?? undefined;
                } catch {
                    // ignore
                }
            }

            if (!sessionId) {
                return;
            }

            executeActionClient('query.cancel', { sessionId }).catch(error => {
                console.error('[SQLConsoleClient.cancelQuery] cancel API failed', error);
            });
        },
        [currentConnection?.connection?.id, normalizedWorkspaceScope, sessionIdMap, plugin],
    );

    return {
        editorRef,
        runQuery,
        cancelQuery,
        runningTabs,
        dbReady: true,
        userReady,
    };
}

'use client';

import { useDriverQueries } from '../saved-queries/use-driver-queries';
import { useDatabaseAtom, useSqlSource } from '@/components/app-workspace/sql-source';
import { useOrganizationId, useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { useQueryState } from 'nuqs';
import { GitFork } from 'lucide-react';
import { Button } from '@/registry/new-york-v4/ui/button';
import { ExecutionPlanPanel, useExecutionPlan } from './execution-plan';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { usePathname, useSearchParams } from 'next/navigation';
import { Group, Panel, Separator, type Layout } from 'react-resizable-panels';
import { useInlineSqlControls } from './use-inline-sql-controls';
import { editorSelectionByTabAtom } from '../../sql-console.store';

import { ResultTable } from '../result-table/result-table';
import { buildEditorResultLayoutScopeKey, useSqlEditorLayout } from '../../hooks/use-sql-editor-layout';
import { SqlQueryPane, SqlQueryToolbar, SqlRunOptions, SqlSaveAction } from '@/components/sql-workspace/sql-query-pane';
import CopilotPanel from '../copilot-panel';
import { SaveSqlDialog } from './save-sql-dialog';
import type { ResultSetMeta } from '@/lib/client/type';
import type { SqlModeProps } from './types';
import { authClient } from '@/lib/auth-client';
import { executeActionClient } from '@/lib/actions/client';
import { AuthLinkSheet } from '@/components/auth/auth-link-sheet';
import { requiresAccountForSavedQueries } from '@/lib/auth/local-user';
import { useTranslations } from 'next-intl';
import { normalizeSqlEditorSettings, SQL_EDITOR_QUERY_LIMIT_NO_LIMIT_VALUE, sqlEditorSettingsAtom } from '@/shared/stores/sql-editor-settings.store';
import { activeSchemaAtom, currentConnectionAtom } from '@/shared/stores/app.store';
import type { SavedQueryItem } from '../saved-queries/saved-queries-sidebar';
import { useRouteConnectionId } from '../../hooks/useRouteConnectionId';
import { useTables } from '@/hooks/use-tables';
import { hasSelectLimit, type SelectLimitDialect } from '@dory/shared/utils/enforce-select-limit';

export function SqlMode({
    tabs,
    activeTab,
    activeTabId,
    setActiveTabId,
    addTab,
    updateTab,
    editorRef,
    runQuery,
    cancelQuery,
    runningTabs,
    showChatbot,
    chatWidth,
    setChatWidth,
    onCloseChatbot,
    reserveRightRail = true,
    workspaceActive,
    onOpenCopilot,
    source,
}: SqlModeProps) {
    const plugin = useSqlSource();
    const library = useDriverQueries();
    const permissions = useOrganizationPermissions();
    const canRunSql = Boolean(permissions?.sql.read || permissions?.sql.write);
    const t = useTranslations('SqlConsole');
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const { data: session } = authClient.useSession();
    const globalDatabase = useAtomValue(useDatabaseAtom());
    const activeDatabase = source?.database ?? globalDatabase;
    const { tables } = useTables(activeDatabase, source?.connectionId);
    const selectionByTab = useAtomValue(editorSelectionByTabAtom);
    const globalSchema = useAtomValue(activeSchemaAtom);
    const activeSchema = source ? source.schema : globalSchema;
    const [editorSettings, setEditorSettings] = useAtom(sqlEditorSettingsAtom);
    const [saveDialogOpen, setSaveDialogOpen] = useState(false);
    const [authSheetOpen, setAuthSheetOpen] = useState(false);
    const [savedQueries, setSavedQueries] = useState<SavedQueryItem[]>([]);
    const [activeResult, setActiveResult] = useState<{ tabId: string; result: Partial<ResultSetMeta> | null }>();
    const handleActiveResultChange = useCallback((tabId: string, result: Partial<ResultSetMeta> | null) => setActiveResult({ tabId, result }), []);
    const [queryLimit, setQueryLimit] = useState(editorSettings.queryLimit);
    const selection = activeTab?.tabId ? selectionByTab[activeTab.tabId] : null;
    const hasSelection = !!selection && selection.end > selection.start;
    const isRunning = runningTabs[activeTab?.tabId ?? ''] === 'running';
    const canSave = activeTab?.tabType === 'sql' && (!plugin || library.ready);
    const defaultSaveTitle = useMemo(() => activeTab?.tabName ?? t('Tabs.NewQuery'), [activeTab?.tabName, t]);
    const currentConnection = useAtomValue(currentConnectionAtom);
    const routeConnectionId = useRouteConnectionId();
    const connectionId = source?.connectionId ?? plugin?.connectionId ?? routeConnectionId ?? currentConnection?.connection?.id ?? null;
    const currentRouteConnection = source ? source.connection?.connection : currentConnection?.connection?.id === connectionId ? currentConnection.connection : null;
    const organizationId = useOrganizationId();
    const [identityId] = useQueryState('identityId');
    const planText = useTranslations('ExecutionPlan');
    const plan = useExecutionPlan(JSON.stringify([organizationId, connectionId, identityId, activeDatabase, activeTabId, workspaceActive]));
    const canExplain = Boolean(
        !plugin &&
        !source &&
        connectionId &&
        currentRouteConnection?.type === 'mysql' &&
        activeTab?.tabType === 'sql' &&
        (!activeTab.connectionId || activeTab.connectionId === connectionId) &&
        permissions?.sql.read &&
        permissions.data.read &&
        permissions.connection.read &&
        permissions.workspace.read,
    );
    const planState = canExplain && workspaceActive ? plan.state : null;
    const handleExplain = () => {
        if (!canExplain || !workspaceActive || !connectionId || !activeTab) return;
        const input = editorRef.current?.getPlanInput(activeTab.tabId);
        if (!input) return;
        void plan.start({ ...input, connectionId, organizationId, database: activeDatabase || undefined, identityId: identityId ?? undefined });
    };
    const limitDialect: SelectLimitDialect = currentRouteConnection?.type === 'sqlserver' ? 'sqlserver' : currentRouteConnection?.type === 'oracle' ? 'oracle' : 'default';
    const editorResultLayoutScopeKey = useMemo(
        () =>
            buildEditorResultLayoutScopeKey({
                tabId: activeTab?.tabType === 'sql' ? activeTab.tabId : activeTabId,
                connectionId,
                workId: activeTab?.workId ?? null,
            }),
        [activeTab, activeTabId, connectionId],
    );
    const editorLayout = useSqlEditorLayout(editorResultLayoutScopeKey);
    const handleRunQuery = () => {
        if (!activeTab || isRunning || !canRunSql) return;
        if (planState) plan.close();
        const options = limitDialect === 'sqlserver' || limitDialect === 'oracle' || !hasSqlLimit ? { limit: queryLimit } : undefined;
        runQuery(activeTab, options);
    };
    const handleLimitChange = (value: string) => {
        if (value === SQL_EDITOR_QUERY_LIMIT_NO_LIMIT_VALUE) {
            setQueryLimit(null);
            setEditorSettings(prev => normalizeSqlEditorSettings({ ...prev, queryLimit: null }));
            return;
        }
        const next = Number(value);
        if (!Number.isFinite(next)) return;
        setQueryLimit(next);
        setEditorSettings(prev => normalizeSqlEditorSettings({ ...prev, queryLimit: next }));
    };
    const activeSqlTabId = activeTab?.tabType === 'sql' ? activeTab.tabId : undefined;
    const activeSqlContent = activeTab?.tabType === 'sql' ? (activeTab.content ?? '') : '';
    const getSqlText = useCallback(() => editorRef.current?.getValue(activeSqlTabId) ?? activeSqlContent, [activeSqlContent, activeSqlTabId, editorRef]);
    const currentSqlText = getSqlText().trim();
    const hasSqlLimit = hasSelectLimit(currentSqlText, limitDialect);
    const runLabel = hasSelection ? t('Toolbar.RunSelected') : t('Toolbar.Run');
    const queryLimitLabel = queryLimit === null ? 'No limit' : String(queryLimit);
    const runLabelWithLimit = hasSqlLimit ? `${runLabel} ( Limit: SQL )` : `${runLabel} ( Limit: ${queryLimitLabel} )`;
    const isSaved = !!currentSqlText && (plugin ? library.items.filter(q => q.database === activeDatabase) : savedQueries).some(q => q.sqlText.trim() === currentSqlText);
    const requiresSignIn = requiresAccountForSavedQueries(session?.user);
    const callbackURL = useMemo(() => {
        const query = searchParams?.toString();
        return query ? `${pathname}?${query}` : pathname || '/';
    }, [pathname, searchParams]);
    const inline = useInlineSqlControls({
        activeTab,
        editorRef,
        getSqlText,
        selection,
        workspaceActive,
        connectionId,
        connectionType: currentConnection?.connection?.type,
        activeDatabase,
        activeSchema,
        tables,
        onInsert: (tabId, content) => updateTab(tabId, { content }, { immediate: true }),
    });
    const requestSave = useCallback(() => {
        if (!canSave) return;
        editorRef.current?.flushSave();
        if (requiresSignIn) {
            setAuthSheetOpen(true);
            return;
        }
        setSaveDialogOpen(true);
    }, [canSave, editorRef, requiresSignIn]);

    const fetchSavedQueries = useCallback(async () => {
        if (plugin || !connectionId) {
            setSavedQueries([]);
            return;
        }
        try {
            const data = await executeActionClient<{ savedQueries: SavedQueryItem[] }>('savedQuery.list', { connectionId }, { currentConnectionId: connectionId });
            setSavedQueries(data.savedQueries ?? []);
        } catch {
            // ignore
        }
    }, [connectionId, plugin]);

    useEffect(() => {
        fetchSavedQueries();
    }, [fetchSavedQueries]);

    useEffect(() => {
        setQueryLimit(editorSettings.queryLimit);
    }, [editorSettings.queryLimit]);

    useEffect(() => {
        const handler = () => {
            fetchSavedQueries();
        };
        window.addEventListener('saved-queries-updated', handler);
        return () => {
            window.removeEventListener('saved-queries-updated', handler);
        };
    }, [fetchSavedQueries]);

    useEffect(() => {
        const handler = (event: KeyboardEvent) => {
            if (!workspaceActive) return;
            const isSave = event.key.toLowerCase() === 's';
            const hasModifier = event.metaKey || event.ctrlKey;
            if (!isSave || !hasModifier) return;
            event.preventDefault();
            requestSave();
        };
        window.addEventListener('keydown', handler);
        return () => {
            window.removeEventListener('keydown', handler);
        };
    }, [requestSave, workspaceActive]);

    return (
        <div className={['flex flex-1 flex-col min-h-0', reserveRightRail ? 'mr-10' : ''].join(' ')}>
            <Group
                orientation="horizontal"
                className="h-full min-h-0"
                onLayoutChange={(layout: Layout) => {
                    const copilotSize = layout['copilot-panel'];
                    if (copilotSize !== undefined && copilotSize > 5) setChatWidth(copilotSize);
                }}
            >
                <Panel id="main-panel" defaultSize={`${showChatbot ? 100 - chatWidth : 100}%`} minSize="40%" className="min-h-0">
                    <SqlQueryPane
                        toolbar={
                            <SqlQueryToolbar
                                runLabel={runLabelWithLimit}
                                disabled={!canRunSql}
                                running={isRunning}
                                onRun={handleRunQuery}
                                onCancel={activeTab ? () => cancelQuery(activeTab) : undefined}
                                cancelLabel={t('Toolbar.Stop')}
                                {...inline.toolbar}
                                runOptions={
                                    <SqlRunOptions
                                        disabled={isRunning || !canRunSql}
                                        onRun={handleRunQuery}
                                        runLabel={runLabelWithLimit}
                                        queryLimit={queryLimit}
                                        onLimitChange={handleLimitChange}
                                    />
                                }
                                primaryActions={
                                    canExplain && (
                                        <Button variant="outline" size="sm" disabled={!workspaceActive || isRunning || planState?.status === 'running'} onClick={handleExplain}>
                                            <GitFork className="size-4" />
                                            {planText('Title')}
                                        </Button>
                                    )
                                }
                                actions={<SqlSaveAction saved={isSaved} disabled={!canSave} onSave={requestSave} />}
                            />
                        }
                        layout={editorLayout}
                        editor={{
                            ref: editorRef,
                            tabs: tabs,
                            activeTab: activeTab,
                            workspaceActive: workspaceActive,
                            sourceContext: plugin
                                ? { connectionId: plugin.connectionId, database: activeDatabase }
                                : source
                                  ? { connectionId: source.connectionId, dialect: currentRouteConnection?.type, database: activeDatabase }
                                  : undefined,
                            updateTab: updateTab,
                            onRunQuery: handleRunQuery,
                            onNewTab: () => void addTab({ activate: true }),
                            ...inline.editor,
                        }}
                        results={
                            <>
                                {tabs
                                    .filter(tab => tab.tabType === 'sql')
                                    .map(tab => {
                                        const isActiveResult = tab.tabId === activeTabId;
                                        return (
                                            <div
                                                key={tab.tabId}
                                                aria-hidden={!isActiveResult || Boolean(planState)}
                                                inert={!isActiveResult || Boolean(planState)}
                                                className={[
                                                    'absolute inset-0 flex h-full min-h-0 flex-col',
                                                    isActiveResult ? 'z-10 opacity-100' : 'z-0 opacity-0 pointer-events-none',
                                                ].join(' ')}
                                            >
                                                <ResultTable
                                                    tabId={tab.tabId}
                                                    isActiveTab={workspaceActive && isActiveResult}
                                                    onActiveResultChange={isActiveResult ? handleActiveResultChange : undefined}
                                                    onOpenCopilot={onOpenCopilot}
                                                />
                                            </div>
                                        );
                                    })}
                                {planState && <ExecutionPlanPanel state={planState} onCancel={plan.cancel} onClose={plan.close} />}
                            </>
                        }
                    />
                </Panel>

                {showChatbot && <Separator className="w-1.5 bg-border transition-colors" />}

                {showChatbot && (
                    <Panel id="copilot-panel" defaultSize={`${chatWidth}%`} minSize="30%" className="min-h-0">
                        <div className="flex h-full flex-col min-h-0 border-l bg-card">
                            <CopilotPanel
                                source={source}
                                result={activeResult?.tabId === activeTabId ? (activeResult?.result ?? null) : null}
                                tabs={tabs}
                                activeTabId={activeTabId}
                                activeTab={activeTab}
                                updateTab={updateTab}
                                addTab={addTab}
                                setActiveTabId={setActiveTabId}
                                onClose={onCloseChatbot}
                                editorRef={editorRef}
                            />
                        </div>
                    </Panel>
                )}
            </Group>
            <SaveSqlDialog
                open={saveDialogOpen}
                onOpenChange={setSaveDialogOpen}
                defaultTitle={defaultSaveTitle}
                getSqlText={getSqlText}
                connectionId={connectionId ?? undefined}
                onLocalSave={plugin ? ({ title, description, sql }) => library.save({ title, description, sqlText: sql, database: activeDatabase }) : undefined}
                onSaved={fetchSavedQueries}
            />
            <AuthLinkSheet open={authSheetOpen} onOpenChange={setAuthSheetOpen} callbackURL={callbackURL} />
        </div>
    );
}

'use client';

import { useDriverQueries } from './components/saved-queries/use-driver-queries';
import { QuerySummary } from './components/saved-queries/query-sidebar';
import { useSqlSource, useDatabaseAtom } from '@/components/app-workspace/sql-source';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { Group, Panel, Separator as PanelSeparator, type Layout } from 'react-resizable-panels';
import { Sparkles, Trash2 } from 'lucide-react';

import { cn } from '@dory/web-utils';
import type { SQLTab } from '@dory/shared/types/tabs';
import { TableImportDialogHost, useTableImportDialog } from '@/components/table-context-menu/table-import-dialog-host';
import type { TableContextTarget } from '@/components/table-context-menu/types';
import { executeActionClient } from '@/lib/actions/client';
import { consumeSqlConsoleTableHandoff } from '@/lib/client/sql-console-handoff';
import { Button } from '@/registry/new-york-v4/ui/button';
import { parseAsString, useQueryState } from 'nuqs';
import { useTranslations } from 'next-intl';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/registry/new-york-v4/ui/alert-dialog';
import { copilotPanelOpenAtom, copilotPanelWidthAtom, editorSelectionByTabAtom, inlineSqlAskByTabAtom, sessionIdByTabAtom } from './sql-console.store';
import { appliedDraftsAtom } from './memory-run';

import { SQLConsoleSidebar } from '../../components/sql-console-sidebar/sql-console-sidebar';
import type { RenameTablePayload } from '../../components/sql-console-sidebar/types';
import { SavedQueriesSidebar, type SavedQueryItem } from './components/saved-queries/saved-queries-sidebar';
import SQLTabEmpty from './components/tabs/tab-empty';
import { SQLTabs } from './components/tabs';
import { SqlConsoleOverlayHost } from './components/sql-console-overlay';
import { SqlMode } from './components/copilot-modes/sql-mode';
import { TableMode } from './components/copilot-modes/table-mode';
import { SnapshotControls, SnapshotTables, SnapshotQueries } from './snapshot-workspace';
import { useSqlConsoleClient } from './hooks/useSqlConsoleClient';
import { applyRenamedTableName, buildQueryTableSql } from './table-action-sql';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/registry/new-york-v4/ui/tabs';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { notifySqlConsoleResultDataUpdated } from '@/lib/client/sql-console-result-store';
import { getSessionStorageKey, humanSqlWorkspaceScope, normalizeSqlWorkspaceScope, sqlWorkspaceScopeAtom, type SqlWorkspaceScope } from './workspace-scope';
import { clearQueryHistoryRestoredSession, getQueryHistoryRestorableSessionId, markQueryHistoryRestoredSession } from './query-history-result-restore';
import type { SqlWorkspaceInitialResultTarget } from './initial-result-target';

const INITIAL_LAYOUT = {
    horizontal: {
        total: 100,
        default: [20, 80] as [number, number],
        leftPanel: {
            min: 15,
            max: 40,
        },
        middlePanel: {
            min: 40,
        },
    },
    copilot: {
        defaultWidth: 30,
        minWidth: 10,
        maxWidth: 50,
    },
    tabs: {
        defaultHeaderHeight: 36,
    },
} as const;

function clamp(n: number, min: number, max: number) {
    return Math.max(min, Math.min(max, n));
}

function normalizeHorizontalLayout(layout: readonly number[] | undefined): [number, number] {
    if (!Array.isArray(layout) || layout.length === 0) return INITIAL_LAYOUT.horizontal.default;

    const left = layout[0] ?? INITIAL_LAYOUT.horizontal.default[0];
    const middle = layout[1] ?? INITIAL_LAYOUT.horizontal.total - left;
    const total = left + middle;

    if (total <= 0) return INITIAL_LAYOUT.horizontal.default;

    const normalizedLeft = (left / total) * INITIAL_LAYOUT.horizontal.total;
    return [normalizedLeft, INITIAL_LAYOUT.horizontal.total - normalizedLeft];
}

export default function SQLConsoleClient({
    defaultLayout = INITIAL_LAYOUT.horizontal.default,
    maxFileBytes,
    initialResultTarget,
    workspaceScope: requestedWorkspaceScope,
}: {
    defaultLayout: number[] | undefined;
    maxFileBytes: number;
    initialResultTarget?: SqlWorkspaceInitialResultTarget | null;
    workspaceScope?: SqlWorkspaceScope;
}) {
    const plugin = useSqlSource();
    const setDatabase = useSetAtom(useDatabaseAtom());
    const started = useRef(false);
    const resolvedWorkspaceScope = useMemo(() => normalizeSqlWorkspaceScope(requestedWorkspaceScope ?? humanSqlWorkspaceScope), [requestedWorkspaceScope]);
    const client = useSqlConsoleClient(defaultLayout, resolvedWorkspaceScope, initialResultTarget);
    const {
        normalizedLayout,
        onLayout: onLayoutFromHook,
        editorRef,
        tabs,
        activeTab,
        activeTabId,
        setActiveTabId,
        isLoading,
        areTabsHydrated,
        updateTab,
        addTab,
        reorderTabs,
        runQuery,
        cancelQuery,
        runningTabs,
        manualRenameTab,
        handleOpenTableTab,
        handleCloseTab,
        handleCloseOthers,
    } = client;
    const [requestedTabId, setRequestedTabId] = useQueryState('tabId', parseAsString);
    useEffect(() => {
        if (resolvedWorkspaceScope.workspaceMode !== 'human' || !requestedTabId || isLoading || !areTabsHydrated) return;
        if (tabs.some(tab => tab.tabId === requestedTabId)) {
            setActiveTabId(requestedTabId);
            void setRequestedTabId(null);
        }
    }, [resolvedWorkspaceScope.workspaceMode, requestedTabId, isLoading, areTabsHydrated, tabs, setActiveTabId, setRequestedTabId]);
    const t = useTranslations('SqlConsole');
    const setWorkspaceScope = useSetAtom(sqlWorkspaceScopeAtom);

    const horizontalLayout = useMemo(() => normalizeHorizontalLayout(normalizedLayout), [normalizedLayout]);
    const [showChatbot, setShowChatbot] = useAtom(copilotPanelOpenAtom);
    const [chatWidth, setChatWidth] = useAtom(copilotPanelWidthAtom);
    const currentConnection = useAtomValue(currentConnectionAtom);
    const workspaceScope = useAtomValue(sqlWorkspaceScopeAtom);
    const selectionByTab = useAtomValue(editorSelectionByTabAtom);
    const setInlineAskByTab = useSetAtom(inlineSqlAskByTabAtom);
    const setAppliedDrafts = useSetAtom(appliedDraftsAtom);
    const setSessionIdMap = useSetAtom(sessionIdByTabAtom);
    const openTableImport = useTableImportDialog();
    const supportsChatbot = activeTab?.tabType === 'sql' && !plugin?.snapshot;
    const shouldShowChatbot = supportsChatbot && showChatbot;
    const normalizedChatWidth = useMemo(
        () => clamp(chatWidth ?? INITIAL_LAYOUT.copilot.defaultWidth, INITIAL_LAYOUT.copilot.minWidth, INITIAL_LAYOUT.copilot.maxWidth),
        [chatWidth],
    );
    const [tabHeaderHeight, setTabHeaderHeight] = useState<number>(INITIAL_LAYOUT.tabs.defaultHeaderHeight); // measured from SQLTabs
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [pendingSavedQuery, setPendingSavedQuery] = useState<SavedQueryItem | null>(null);

    useEffect(() => {
        setWorkspaceScope(resolvedWorkspaceScope);
    }, [resolvedWorkspaceScope, setWorkspaceScope]);

    const lastActiveSqlTabIdRef = useRef<string | null>(null);
    if (activeTab?.tabType === 'sql') {
        lastActiveSqlTabIdRef.current = activeTab.tabId;
    }
    const retainedSqlTab = (tabs.find(tab => tab.tabType === 'sql' && tab.tabId === lastActiveSqlTabIdRef.current) ?? tabs.find(tab => tab.tabType === 'sql')) || undefined;

    const runQueryWithRef = useCallback(
        (tab: Parameters<typeof runQuery>[0], options?: Parameters<typeof runQuery>[1]) => {
            if (tab?.tabType === 'sql' && tab.tabId) {
                const selection = selectionByTab[tab.tabId];
                if (selection) {
                    const sqlText = editorRef.current?.getValue(tab.tabId) ?? tab.content ?? '';
                    const start = Math.max(0, Math.min(selection.start, sqlText.length));
                    const end = Math.max(start, Math.min(selection.end, sqlText.length));
                    const selectionText = sqlText.slice(start, end).trim();
                    if (selectionText) {
                        return runQuery(tab, { ...options, sqlOverride: selectionText });
                    }
                }
            }

            return runQuery(tab, options);
        },
        [editorRef, runQuery, selectionByTab],
    );

    const handleOpenQueryConsole = useCallback(async () => {
        await addTab({ activate: true });
    }, [addTab]);

    const handleQueryTable = useCallback(
        async (payload: TableContextTarget) => {
            const sqlText = buildQueryTableSql({
                connectionType: currentConnection?.connection?.type,
                database: payload.database,
                schema: payload.schema,
                tableName: payload.tableName,
            });
            const tabName = t('Tabs.QueryTableTabName', { table: payload.tableLabel ?? payload.tableName });
            const tabId = await addTab({ tabName, content: sqlText, activate: true });
            const tab: SQLTab = {
                tabId,
                tabType: 'sql',
                tabName,
                content: sqlText,
                status: 'idle',
                userId: '',
                connectionId: plugin?.connectionId ?? currentConnection?.connection?.id ?? '',
                createdAt: new Date().toISOString(),
            };

            await runQueryWithRef(tab, {
                sqlOverride: sqlText,
                databaseOverride: payload.database ?? null,
            });
        },
        [addTab, plugin, currentConnection?.connection?.id, currentConnection?.connection?.type, runQueryWithRef, t],
    );

    const handleRenameTable = useCallback(
        async (payload: RenameTablePayload) => {
            const connectionId = currentConnection?.connection?.id;
            if (!connectionId || !payload.database) {
                throw new Error(t('Tabs.MissingConnectionContext'));
            }

            await executeActionClient(
                'schema.renameTable',
                {
                    connectionId,
                    database: payload.database,
                    table: payload.tableName,
                    nextName: payload.nextName,
                },
                { currentConnectionId: connectionId },
            );

            const nextTableName = applyRenamedTableName(payload.tableName, payload.nextName.trim());
            await Promise.all(
                tabs
                    .filter(tab => tab.tabType === 'table' && tab.tableName === payload.tableName && (!payload.database || tab.databaseName === payload.database))
                    .map(tab =>
                        Promise.resolve(
                            updateTab(
                                tab.tabId,
                                {
                                    tableName: nextTableName,
                                    tabName: applyRenamedTableName((tab.tabName as string | undefined) ?? payload.tableName, payload.nextName.trim()),
                                },
                                { immediate: true },
                            ),
                        ),
                    ),
            );
        },
        [currentConnection?.connection?.id, t, tabs, updateTab],
    );

    useEffect(() => {
        const connectionId = plugin?.connectionId ?? currentConnection?.connection?.id;
        if (!connectionId || isLoading || !areTabsHydrated || plugin?.snapshot) return;

        const handoff = consumeSqlConsoleTableHandoff(connectionId);
        const first = !started.current;
        started.current = true;
        if (!handoff) {
            if (plugin && first) {
                const query = tabs.find(tab => tab.tabType === 'sql');
                if (!query) void addTab({ activate: true });
                else if (activeTab?.tabType === 'table' && plugin.slug) setActiveTabId(query.tabId);
            }
            return;
        }
        if (handoff.kind === 'open-table') {
            void handleOpenTableTab({ tableName: handoff.tableName, database: handoff.database, tabLabel: handoff.label });
            return;
        }
        if (handoff.kind === 'generated-query') {
            void addTab({ activate: true, content: handoff.sql });
            return;
        }
        if (handoff.kind === 'new-query') {
            void handleOpenQueryConsole();
            return;
        }
        void handleQueryTable(handoff.target);
    }, [
        addTab,
        plugin,
        tabs,
        activeTab?.tabType,
        setActiveTabId,
        areTabsHydrated,
        currentConnection?.connection?.id,
        handleOpenQueryConsole,
        handleOpenTableTab,
        handleQueryTable,
        isLoading,
    ]);

    useEffect(() => {
        if (chatWidth !== normalizedChatWidth) {
            setChatWidth(normalizedChatWidth);
        }
    }, [chatWidth, normalizedChatWidth, setChatWidth]);

    useEffect(() => {
        const liveTabIds = new Set(tabs.map(tab => tab.tabId));
        setAppliedDrafts(prev => {
            if (Object.keys(prev).every(tabId => liveTabIds.has(tabId))) return prev;
            return Object.fromEntries(Object.entries(prev).filter(([tabId]) => liveTabIds.has(tabId)));
        });
        setInlineAskByTab(prev => {
            const nextEntries = Object.entries(prev).filter(([tabId]) => liveTabIds.has(tabId));
            if (nextEntries.length === Object.keys(prev).length) {
                return prev;
            }
            return Object.fromEntries(nextEntries);
        });
    }, [setInlineAskByTab, setAppliedDrafts, tabs]);

    const handleLayoutChange = (layout: Layout) => {
        const next = [layout['left-panel'] ?? horizontalLayout[0], layout['middle-panel'] ?? horizontalLayout[1]];
        onLayoutFromHook?.(next);
    };

    const setClampedChatWidth = useCallback(
        (size: number) => {
            setChatWidth(clamp(size, INITIAL_LAYOUT.copilot.minWidth, INITIAL_LAYOUT.copilot.maxWidth));
        },
        [setChatWidth],
    );

    const closeChatbotPanel = () => setShowChatbot(false);
    const toggleChatbotPanel = () => setShowChatbot(prev => !prev);

    useEffect(() => {
        const handler = (event: KeyboardEvent) => {
            const isOpenShortcut = event.key.toLowerCase() === 'i' && (event.metaKey || event.ctrlKey);
            if (!isOpenShortcut) return;
            if (!supportsChatbot) return;
            event.preventDefault();
            setShowChatbot(prev => !prev);
        };
        window.addEventListener('keydown', handler);
        return () => {
            window.removeEventListener('keydown', handler);
        };
    }, [supportsChatbot, setShowChatbot]);

    useEffect(() => {
        const handler = (event: KeyboardEvent) => {
            const isNewTabShortcut = event.code === 'KeyL' && event.altKey && (event.metaKey || event.ctrlKey);
            if (!isNewTabShortcut) return;
            if (activeTab?.tabType !== 'sql') return;
            event.preventDefault();
            void addTab({ activate: true });
        };
        window.addEventListener('keydown', handler);
        return () => {
            window.removeEventListener('keydown', handler);
        };
    }, [activeTab?.tabType, addTab]);

    const applySavedQuery = useCallback(
        async (item: SavedQueryItem): Promise<string | null> => {
            const sqlText = item.sqlText ?? '';
            if (!sqlText.trim()) return null;

            if (!activeTabId) {
                return addTab({ tabName: item.title, content: sqlText, activate: true });
            }

            if (!activeTab || activeTab.tabType !== 'sql') {
                return addTab({ tabName: item.title, content: sqlText, activate: true });
            }

            editorRef.current?.applyContentWithUndo(sqlText, activeTabId);
            updateTab(activeTabId, { content: sqlText }, { immediate: true });
            return activeTabId;
        },
        [activeTab, activeTabId, addTab, editorRef, updateTab],
    );

    const restoreQueryHistoryResult = useCallback(
        async (item: SavedQueryItem, tabId: string | null) => {
            if (!tabId) return;
            if (plugin && typeof item.context?.database === 'string' && item.context.database) setDatabase(item.context.database);
            const sessionId = getQueryHistoryRestorableSessionId(item);
            if (!sessionId) {
                setSessionIdMap(prev => {
                    if (!prev[tabId]) return prev;
                    const next = { ...prev };
                    delete next[tabId];
                    return next;
                });
                try {
                    localStorage.removeItem(getSessionStorageKey(tabId, workspaceScope));
                    clearQueryHistoryRestoredSession(tabId);
                } catch {
                    // ignore
                }
                notifySqlConsoleResultDataUpdated();
                return;
            }

            setSessionIdMap(prev => ({ ...prev, [tabId]: sessionId }));
            try {
                localStorage.setItem(getSessionStorageKey(tabId, workspaceScope), sessionId);
                markQueryHistoryRestoredSession(tabId, sessionId);
            } catch {
                // ignore
            }
            notifySqlConsoleResultDataUpdated();
        },
        [setSessionIdMap, workspaceScope, plugin, setDatabase],
    );

    const handleSavedQuerySelect = useCallback(
        async (item: SavedQueryItem) => {
            const sqlText = item.sqlText ?? '';
            if (!sqlText.trim()) return;
            const normalized = sqlText.trim();
            const existing = tabs.find(tab => tab.tabType === 'sql' && (tab.content ?? '').trim() === normalized);
            if (existing) {
                setActiveTabId(existing.tabId);
                await restoreQueryHistoryResult(item, existing.tabId);
                return;
            }

            if (!activeTabId) {
                const tabId = await addTab({ tabName: item.title, content: sqlText, activate: true });
                await restoreQueryHistoryResult(item, tabId);
                return;
            }

            if (!activeTab || activeTab.tabType !== 'sql') {
                const tabId = await addTab({ tabName: item.title, content: sqlText, activate: true });
                await restoreQueryHistoryResult(item, tabId);
                return;
            }

            const current = editorRef.current?.getValue(activeTab.tabId) ?? activeTab.content ?? '';
            const hasContent = current.trim().length > 0 && current.trim() !== sqlText.trim();
            if (hasContent) {
                setPendingSavedQuery(item);
                setConfirmOpen(true);
                return;
            }

            const tabId = await applySavedQuery(item);
            await restoreQueryHistoryResult(item, tabId);
        },
        [activeTab, activeTabId, addTab, applySavedQuery, editorRef, restoreQueryHistoryResult, setActiveTabId, tabs],
    );

    const content = (
        <main
            data-testid={plugin?.snapshot ? 'sql-workspace' : undefined}
            data-workspace-mode={plugin?.snapshot ? 'snapshot' : undefined}
            className="relative h-full w-full min-w-0 max-w-full overflow-hidden"
        >
            <Group
                orientation="horizontal"
                id="sql-console-horizontal"
                defaultLayout={{ 'left-panel': horizontalLayout[0], 'middle-panel': horizontalLayout[1] }}
                onLayoutChanged={handleLayoutChange}
            >
                {/* Left */}
                <Panel
                    id="left-panel"
                    minSize={`${INITIAL_LAYOUT.horizontal.leftPanel.min}%`}
                    maxSize={`${INITIAL_LAYOUT.horizontal.leftPanel.max}%`}
                    className="min-w-0 overflow-hidden"
                >
                    <div className="flex h-full min-h-0 w-full min-w-0 max-w-full flex-col overflow-hidden bg-card" data-testid="sql-console-sidebar-surface">
                        <Tabs defaultValue="tables" className="w-full min-w-0 max-w-full flex-1 overflow-hidden">
                            <TabsList className="w-full min-w-0 max-w-full rounded-none px-2">
                                <TabsTrigger value="tables" className="min-w-0 flex-1">
                                    {t('Sidebar.Tables')}
                                </TabsTrigger>
                                <TabsTrigger value="saved" className="min-w-0 flex-1">
                                    {t('Sidebar.Queries')}
                                </TabsTrigger>
                            </TabsList>
                            {/* <Separator /> */}
                            <TabsContent value="tables" className="min-h-0 w-full min-w-0 max-w-full flex-1 overflow-hidden">
                                {plugin?.snapshot ? (
                                    <SnapshotTables />
                                ) : (
                                    <SQLConsoleSidebar
                                        onOpenTableTab={handleOpenTableTab}
                                        onOpenQueryConsole={handleOpenQueryConsole}
                                        onQueryTable={handleQueryTable}
                                        onRenameTable={plugin ? undefined : handleRenameTable}
                                        onImportTable={plugin ? undefined : openTableImport}
                                        selectedTable={activeTab?.tabType === 'table' ? activeTab.tableName : undefined}
                                        selectedDatabase={activeTab?.tabType === 'table' ? activeTab.databaseName : undefined}
                                    />
                                )}
                            </TabsContent>
                            <TabsContent value="saved" className="min-h-0 w-full min-w-0 max-w-full flex-1 overflow-hidden">
                                {plugin?.snapshot ? (
                                    <SnapshotQueries />
                                ) : plugin ? (
                                    <DriverLibrary source={plugin} onSelect={handleSavedQuerySelect} />
                                ) : (
                                    <SavedQueriesSidebar onSelect={handleSavedQuerySelect} />
                                )}
                            </TabsContent>
                        </Tabs>
                    </div>
                </Panel>

                <PanelSeparator className="w-1.5 bg-border transition-colors" />

                {/* Middle */}
                <Panel id="middle-panel" minSize={`${INITIAL_LAYOUT.horizontal.middlePanel.min}%`}>
                    <div className="flex h-full flex-col">
                        {!areTabsHydrated || tabs.length === 0 ? (
                            <SQLTabEmpty addTab={addTab} disabled={isLoading} />
                        ) : (
                            <>
                                <SQLTabs
                                    tabs={tabs}
                                    activeTabId={activeTabId}
                                    setActiveTabId={setActiveTabId}
                                    addTab={addTab}
                                    closeTab={handleCloseTab}
                                    closeOtherTabs={handleCloseOthers}
                                    updateTab={updateTab}
                                    reorderTabs={reorderTabs}
                                    onRequestAITitle={manualRenameTab}
                                    onHeightChange={setTabHeaderHeight}
                                />
                                <div className="relative flex-1 min-h-0">
                                    {retainedSqlTab ? (
                                        <div
                                            aria-hidden={activeTab?.tabType !== 'sql'}
                                            inert={activeTab?.tabType !== 'sql'}
                                            className={cn(
                                                'absolute inset-0 flex h-full min-h-0 flex-col',
                                                activeTab?.tabType === 'sql' ? 'z-10 opacity-100' : 'z-0 opacity-0 pointer-events-none',
                                            )}
                                        >
                                            <SqlMode
                                                tabs={tabs}
                                                activeTab={retainedSqlTab}
                                                activeTabId={retainedSqlTab.tabId}
                                                setActiveTabId={setActiveTabId}
                                                addTab={addTab}
                                                updateTab={updateTab}
                                                editorRef={editorRef}
                                                runQuery={runQueryWithRef}
                                                cancelQuery={cancelQuery}
                                                runningTabs={runningTabs}
                                                showChatbot={shouldShowChatbot}
                                                reserveRightRail={!plugin?.snapshot}
                                                chatWidth={normalizedChatWidth}
                                                setChatWidth={setClampedChatWidth}
                                                onCloseChatbot={closeChatbotPanel}
                                                workspaceActive={activeTab?.tabType === 'sql'}
                                            />
                                        </div>
                                    ) : null}
                                    {activeTab?.tabType === 'table' ? (
                                        <div className="absolute inset-0 z-20 flex h-full min-h-0 flex-col">
                                            <TableMode
                                                tabs={tabs}
                                                activeTab={activeTab}
                                                activeTabId={activeTab.tabId}
                                                setActiveTabId={setActiveTabId}
                                                addTab={addTab}
                                                updateTab={updateTab}
                                                showChatbot={false}
                                                chatWidth={normalizedChatWidth}
                                                setChatWidth={setClampedChatWidth}
                                                runQuery={runQueryWithRef}
                                                onCloseChatbot={closeChatbotPanel}
                                            />
                                        </div>
                                    ) : null}
                                </div>
                            </>
                        )}
                    </div>
                </Panel>
            </Group>

            <SqlConsoleOverlayHost topOffset={isLoading || tabs.length === 0 ? 0 : tabHeaderHeight} />

            {!plugin?.snapshot && (
                <div className="absolute right-0 bottom-0 z-20 flex" style={{ top: isLoading || tabs.length === 0 ? 0 : `${tabHeaderHeight}px` }}>
                    <div className="flex h-full w-10 flex-col items-center gap-2 border-l border-border/70 bg-card py-3" data-testid="sql-console-action-rail">
                        {activeTab?.tabType === 'sql' && (
                            <Button
                                size="icon"
                                variant={shouldShowChatbot ? 'default' : 'ghost'}
                                className="group h-8 w-8"
                                onClick={toggleChatbotPanel}
                                title={shouldShowChatbot ? t('Copilot.ToggleClose') : t('Copilot.ToggleOpen')}
                                aria-label={t('Copilot.ToggleAria')}
                            >
                                <Sparkles className={cn('h-5 w-5 transition-colors', shouldShowChatbot ? 'text-background' : 'text-muted-foreground group-hover:text-[#9460FF]')} />
                                <span className="sr-only">{t('Copilot.ToggleLabel')}</span>
                            </Button>
                        )}
                    </div>
                </div>
            )}

            <AlertDialog open={confirmOpen} onOpenChange={open => setConfirmOpen(open)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('SavedQueries.OverrideTitle')}</AlertDialogTitle>
                        <AlertDialogDescription>{t('SavedQueries.OverrideDescription')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel
                            onClick={() => {
                                setConfirmOpen(false);
                                setPendingSavedQuery(null);
                            }}
                        >
                            {t('Actions.Cancel')}
                        </AlertDialogCancel>
                        <AlertDialogAction
                            onClick={async () => {
                                const next = pendingSavedQuery;
                                setConfirmOpen(false);
                                setPendingSavedQuery(null);
                                if (next) {
                                    const tabId = await applySavedQuery(next);
                                    await restoreQueryHistoryResult(next, tabId);
                                }
                            }}
                        >
                            {t('SavedQueries.Override')}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            <TableImportDialogHost maxFileBytes={maxFileBytes} />
        </main>
    );
    return plugin?.snapshot ? (
        <SnapshotControls binding={plugin.snapshot} client={client}>
            {content}
        </SnapshotControls>
    ) : (
        content
    );
}

function DriverLibrary({ source, onSelect }: { source: NonNullable<ReturnType<typeof useSqlSource>>; onSelect: (query: SavedQueryItem) => void }) {
    const library = useDriverQueries();
    const history = useAtomValue(source.history);
    const t = useTranslations('SqlConsole');
    return (
        <>
            {library.error && <p role="alert">{library.error.message}</p>}
            <SavedQueriesSidebar
                connectionId={source.connectionId}
                localOnly
                includeKnowledge={false}
                history={history}
                onSelect={onSelect}
                additionalQueries={search => {
                    const filtered = library.items.filter(item => (item.title + ' ' + item.sqlText).toLowerCase().includes(search.toLowerCase()));
                    return filtered.length
                        ? filtered.map(item => (
                              <div key={item.id} className="flex items-center gap-1 p-1">
                                  <QuerySummary title={item.title} sql={item.sqlText} onSelect={() => onSelect({ ...item, context: { database: item.database } })} />
                                  <Button size="icon-xs" variant="ghost" aria-label={t('SavedQueries.Delete')} disabled={!library.ready} onClick={() => library.remove(item.id)}>
                                      <Trash2 />
                                  </Button>
                              </div>
                          ))
                        : null;
                }}
            />
        </>
    );
}

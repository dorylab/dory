'use client';

import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { usePathname, useSearchParams } from 'next/navigation';
import { Group, Panel, Separator, type Layout, useGroupRef } from 'react-resizable-panels';
import { Check, ChevronDown, Play, Save, Sparkles } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/registry/new-york-v4/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/registry/new-york-v4/ui/dropdown-menu';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { DEFAULT_INLINE_SQL_ASK_STATE, editorSelectionByTabAtom, inlineSqlAskByTabAtom, sqlEditorResultLayoutByScopeAtom } from '../../sql-console.store';

import { ResultTable } from '../result-table/result-table';
import { SqlQueryPane, SqlQueryToolbar } from '@/components/sql-workspace/sql-query-pane';
import CopilotPanel from '../copilot-panel';
import { SaveSqlDialog } from './save-sql-dialog';
import type { ResultSetMeta } from '@/lib/client/type';
import type { SqlModeProps } from './types';
import { authClient } from '@/lib/auth-client';
import { executeActionClient } from '@/lib/actions/client';
import { AuthLinkSheet } from '@/components/auth/auth-link-sheet';
import { requiresAccountForSavedQueries } from '@/lib/auth/local-user';
import { useTranslations } from 'next-intl';
import {
    normalizeSqlEditorSettings,
    resolveSqlEditorResultLayout,
    SQL_EDITOR_QUERY_LIMIT_NO_LIMIT_VALUE,
    SQL_EDITOR_QUERY_LIMIT_OPTIONS,
    sqlEditorSettingsAtom,
} from '@/shared/stores/sql-editor-settings.store';
import { activeDatabaseAtom, activeSchemaAtom, currentConnectionAtom } from '@/shared/stores/app.store';
import type { SavedQueryItem } from '../saved-queries/saved-queries-sidebar';
import { createCopilotSQLContextEnvelope } from '../../../chatbot/copilot/copilot-envelope';
import { useSqlInlineAskAI } from '../../hooks/useSqlInlineAskAI';
import { useRouteConnectionId } from '../../hooks/useRouteConnectionId';
import { normalizeSqlDialect } from '@/lib/sql/sql-dialect';
import { useTables } from '@/hooks/use-tables';
import { hasSelectLimit, type SelectLimitDialect } from '@dory/shared/utils/enforce-select-limit';

const isEditableShortcutTarget = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) return false;

    const tagName = target.tagName.toLowerCase();
    return (
        tagName === 'input' ||
        tagName === 'textarea' ||
        tagName === 'select' ||
        target.isContentEditable ||
        target.closest('[contenteditable="true"]') ||
        target.getAttribute('role') === 'textbox'
    );
};

const DEFAULT_EDITOR_RESULT_LAYOUT = [20, 80] as const;
const LEGACY_DEFAULT_EDITOR_RESULT_LAYOUT = [25, 75] as const;
const MIN_EDITOR_PANEL_SIZE = 15;
const MIN_RESULT_PANEL_SIZE = 20;

function normalizeEditorResultLayout(layout: readonly number[] | undefined): [number, number] {
    if (!Array.isArray(layout) || layout.length < 2) return [...DEFAULT_EDITOR_RESULT_LAYOUT];

    const editor = Number(layout[0]);
    const result = Number(layout[1]);
    const total = editor + result;
    if (!Number.isFinite(editor) || !Number.isFinite(result) || total <= 0) {
        return [...DEFAULT_EDITOR_RESULT_LAYOUT];
    }

    const normalizedEditor = (editor / total) * 100;
    if (Math.abs(normalizedEditor - LEGACY_DEFAULT_EDITOR_RESULT_LAYOUT[0]) < 0.5) {
        return [...DEFAULT_EDITOR_RESULT_LAYOUT];
    }

    const clampedEditor = Math.max(MIN_EDITOR_PANEL_SIZE, Math.min(100 - MIN_RESULT_PANEL_SIZE, normalizedEditor));
    return [clampedEditor, 100 - clampedEditor];
}

function buildEditorResultLayoutScopeKey(params: { tabId?: string | null; connectionId?: string | null; workId?: string | null }) {
    if (params.workId && params.tabId) return `work:${params.workId}:tab:${params.tabId}`;
    if (params.tabId) return `tab:${params.tabId}`;
    if (params.connectionId) return `connection:${params.connectionId}`;
    return 'global';
}

const normalizeTableMetaName = (table: any) => {
    return String(table?.value ?? table?.label ?? table?.name ?? table?.tableName ?? table?.table ?? '').trim();
};

const resolveTableSchema = (table: any) => {
    const explicitSchema = typeof table?.schema === 'string' ? table.schema.trim() : '';
    if (explicitSchema) return explicitSchema;

    const tableName = normalizeTableMetaName(table);
    const parts = tableName.split('.');
    return parts.length > 1 ? parts[parts.length - 2]?.trim() || null : null;
};

const stripTableQualifier = (tableName: string) => {
    const parts = tableName.split('.');
    return parts[parts.length - 1]?.trim() || tableName.trim();
};

const escapeRegExp = (value: string) => {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

const hasTableNameReference = (source: string, tableName: string) => {
    const trimmedName = tableName.trim();
    if (!trimmedName) return false;

    return new RegExp(`(^|[^A-Za-z0-9_$])${escapeRegExp(trimmedName)}([^A-Za-z0-9_$]|$)`, 'i').test(source);
};

const buildInlineAskCandidateTables = (prompt: string, editorSql: string, tables: any[], database: string | null, activeSchema: string | null) => {
    const source = `${prompt}\n${editorSql}`;
    const candidates = new Map<string, { database?: string | null; schema?: string | null; name: string }>();

    for (const table of tables) {
        const rawName = normalizeTableMetaName(table);
        if (!rawName) continue;

        const shortName = stripTableQualifier(rawName);
        const names = [rawName, shortName].filter(Boolean);
        if (!names.some(name => hasTableNameReference(source, name))) continue;

        const schema = resolveTableSchema(table) ?? activeSchema;
        const key = `${database ?? ''}:${schema ?? ''}:${shortName}`;
        if (candidates.has(key)) continue;

        candidates.set(key, {
            database,
            schema,
            name: shortName,
        });
    }

    return Array.from(candidates.values()).slice(0, 12);
};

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
    const permissions = useOrganizationPermissions();
    const canRunSql = Boolean(permissions?.sql.read || permissions?.sql.write);
    const t = useTranslations('SqlConsole');
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const { data: session } = authClient.useSession();
    const globalDatabase = useAtomValue(activeDatabaseAtom);
    const activeDatabase = source?.database ?? globalDatabase;
    const { tables } = useTables(activeDatabase, source?.connectionId);
    const selectionByTab = useAtomValue(editorSelectionByTabAtom);
    const globalSchema = useAtomValue(activeSchemaAtom);
    const activeSchema = source ? source.schema : globalSchema;
    const [editorSettings, setEditorSettings] = useAtom(sqlEditorSettingsAtom);
    const [editorResultLayouts, setEditorResultLayouts] = useAtom(sqlEditorResultLayoutByScopeAtom);
    const [inlineAskByTab, setInlineAskByTab] = useAtom(inlineSqlAskByTabAtom);
    const [saveDialogOpen, setSaveDialogOpen] = useState(false);
    const [authSheetOpen, setAuthSheetOpen] = useState(false);
    const [savedQueries, setSavedQueries] = useState<SavedQueryItem[]>([]);
    const [activeResult, setActiveResult] = useState<{ tabId: string; result: Partial<ResultSetMeta> | null }>();
    const handleActiveResultChange = useCallback((tabId: string, result: Partial<ResultSetMeta> | null) => setActiveResult({ tabId, result }), []);
    const [queryLimit, setQueryLimit] = useState(editorSettings.queryLimit);
    const editorResultGroupRef = useGroupRef();
    const selection = activeTab?.tabId ? selectionByTab[activeTab.tabId] : null;
    const hasSelection = !!selection && selection.end > selection.start;
    const isRunning = runningTabs[activeTab?.tabId ?? ''] === 'running';
    const canSave = activeTab?.tabType === 'sql';
    const defaultSaveTitle = useMemo(() => activeTab?.tabName ?? t('Tabs.NewQuery'), [activeTab?.tabName, t]);
    const currentConnection = useAtomValue(currentConnectionAtom);
    const routeConnectionId = useRouteConnectionId();
    const connectionId = source?.connectionId ?? routeConnectionId ?? currentConnection?.connection?.id ?? null;
    const currentRouteConnection = source ? source.connection?.connection : currentConnection?.connection?.id === connectionId ? currentConnection.connection : null;
    const limitDialect: SelectLimitDialect = currentRouteConnection?.type === 'sqlserver' ? 'sqlserver' : currentRouteConnection?.type === 'oracle' ? 'oracle' : 'default';
    const { generateSqlFromPrompt, needsSetup, canManage, consentRequired, clearSetup } = useSqlInlineAskAI();
    const editorResultLayoutScopeKey = useMemo(
        () =>
            buildEditorResultLayoutScopeKey({
                tabId: activeTab?.tabType === 'sql' ? activeTab.tabId : activeTabId,
                connectionId,
                workId: activeTab?.workId ?? null,
            }),
        [activeTab, activeTabId, connectionId],
    );
    const editorResultLayout = useMemo(
        () => normalizeEditorResultLayout(resolveSqlEditorResultLayout(editorResultLayouts[editorResultLayoutScopeKey], editorSettings)),
        [editorResultLayoutScopeKey, editorResultLayouts, editorSettings],
    );
    const editorResultDefaultLayout = useMemo(
        () => ({
            'editor-panel': editorResultLayout[0],
            'result-panel': editorResultLayout[1],
        }),
        [editorResultLayout],
    );
    useEffect(() => {
        editorResultGroupRef.current?.setLayout(editorResultDefaultLayout);
    }, [editorResultDefaultLayout, editorResultGroupRef]);
    const handleEditorResultLayoutChanged = useCallback(
        (layout: Layout) => {
            const next = normalizeEditorResultLayout([layout['editor-panel'], layout['result-panel']]);
            setEditorResultLayouts(prev => {
                const current = prev[editorResultLayoutScopeKey];
                if (current && Math.abs(current[0] - next[0]) < 0.1 && Math.abs(current[1] - next[1]) < 0.1) {
                    return prev;
                }
                return {
                    ...prev,
                    [editorResultLayoutScopeKey]: next,
                };
            });
        },
        [editorResultLayoutScopeKey, setEditorResultLayouts],
    );
    const handleRunQuery = () => {
        if (!activeTab || isRunning || !canRunSql) return;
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
    const isSaved = !!currentSqlText && savedQueries.some(q => q.sqlText.trim() === currentSqlText);
    const requiresSignIn = requiresAccountForSavedQueries(session?.user);
    const callbackURL = useMemo(() => {
        const query = searchParams?.toString();
        return query ? `${pathname}?${query}` : pathname || '/';
    }, [pathname, searchParams]);
    const inlineAskState = activeTab?.tabType === 'sql' ? (inlineAskByTab[activeTab.tabId] ?? DEFAULT_INLINE_SQL_ASK_STATE) : DEFAULT_INLINE_SQL_ASK_STATE;

    const updateInlineAskState = useCallback(
        (patch: Partial<typeof DEFAULT_INLINE_SQL_ASK_STATE>) => {
            if (!activeTab || activeTab.tabType !== 'sql') return;

            setInlineAskByTab(prev => ({
                ...prev,
                [activeTab.tabId]: {
                    ...(prev[activeTab.tabId] ?? DEFAULT_INLINE_SQL_ASK_STATE),
                    ...patch,
                },
            }));
        },
        [activeTab, setInlineAskByTab],
    );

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
        if (!connectionId) {
            setSavedQueries([]);
            return;
        }
        try {
            const data = await executeActionClient<{ savedQueries: SavedQueryItem[] }>('savedQuery.list', { connectionId }, { currentConnectionId: connectionId });
            setSavedQueries(data.savedQueries ?? []);
        } catch {
            // ignore
        }
    }, [connectionId]);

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

    const handleOpenInlineAsk = useCallback(() => {
        clearSetup();
        updateInlineAskState({
            mode: 'ask-ai',
            promptDraft: '',
            clarification: undefined,
            errorMessage: null,
        });
    }, [clearSetup, updateInlineAskState]);

    useEffect(() => {
        const handler = (event: KeyboardEvent) => {
            if (!workspaceActive) return;
            const isAskShortcut = (event.key === '/' || event.code === 'Slash') && !event.metaKey && !event.ctrlKey && !event.altKey;
            if (!isAskShortcut) return;
            if (event.repeat) return;
            if (activeTab?.tabType !== 'sql') return;
            if (inlineAskState.mode === 'ask-ai') return;
            if (isEditableShortcutTarget(event.target)) return;

            event.preventDefault();
            handleOpenInlineAsk();
        };

        window.addEventListener('keydown', handler);
        return () => {
            window.removeEventListener('keydown', handler);
        };
    }, [activeTab?.tabType, handleOpenInlineAsk, inlineAskState.mode, workspaceActive]);

    const handleCancelInlineAsk = useCallback(() => {
        if (inlineAskState.isGenerating) return;

        updateInlineAskState({
            mode: 'sql',
            clarification: undefined,
            errorMessage: null,
        });

        window.setTimeout(() => {
            editorRef.current?.focus();
        }, 0);
    }, [editorRef, inlineAskState.isGenerating, updateInlineAskState]);

    const handleSubmitInlineAsk = useCallback(async () => {
        if (!activeTab || activeTab.tabType !== 'sql' || !connectionId) return;

        const prompt = inlineAskState.promptDraft.trim();
        if (!prompt) return;

        updateInlineAskState({
            isGenerating: true,
            clarification: undefined,
            errorMessage: null,
        });

        try {
            const editorSql = getSqlText();
            const copilotEnvelope = await createCopilotSQLContextEnvelope({
                editorText: editorSql,
                selection,
                baselineDatabase: activeDatabase || null,
                dialect: normalizeSqlDialect(currentConnection?.connection?.type),
                meta: {
                    tabId: activeTab.tabId,
                    tabName: activeTab.tabName,
                    connectionId,
                },
                updatedAt: Date.now(),
            });

            const generated = await generateSqlFromPrompt({
                prompt,
                connectionId,
                connectionType: currentConnection?.connection?.type ?? null,
                database: activeDatabase || null,
                activeSchema: activeSchema || null,
                candidateTables: buildInlineAskCandidateTables(prompt, editorSql, tables, activeDatabase || null, activeSchema || null),
                tabId: activeTab.tabId,
                copilotEnvelope,
                errorMessage: t('InlineAsk.Errors.GenerateFailed'),
            });

            if (!generated) {
                updateInlineAskState({ isGenerating: false });
                return;
            }
            if (generated.needsClarification) {
                updateInlineAskState({ isGenerating: false, clarification: generated.explanation });
                return;
            }
            const generatedBlock = generated.sql;
            const nextSql = editorRef.current?.insertContentWithUndo(generatedBlock, activeTab.tabId) ?? `${getSqlText()}${generatedBlock}`;
            editorRef.current?.flushSave(activeTab.tabId);
            updateTab(activeTab.tabId, { content: nextSql }, { immediate: true });

            updateInlineAskState({
                mode: 'sql',
                isGenerating: false,
                lastPrompt: prompt,
                lastGeneratedSql: generatedBlock,
                clarification: undefined,
                errorMessage: null,
            });

            toast.success(t('InlineAsk.Success.Applied'));
        } catch (error) {
            const message = error instanceof Error && error.message.trim() ? error.message : t('InlineAsk.Errors.GenerateFailed');

            updateInlineAskState({
                isGenerating: false,
                errorMessage: message,
            });
        }
    }, [
        activeDatabase,
        activeSchema,
        activeTab,
        connectionId,
        currentConnection?.connection?.type,
        editorRef,
        generateSqlFromPrompt,
        getSqlText,
        inlineAskState.promptDraft,
        selection,
        tables,
        t,
        updateInlineAskState,
        updateTab,
    ]);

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
                                replacement={
                                    inlineAskState.mode === 'ask-ai' ? (
                                        <div className="flex items-center gap-2">
                                            <Button
                                                size="sm"
                                                className="gap-2"
                                                onClick={() => void handleSubmitInlineAsk()}
                                                disabled={inlineAskState.isGenerating || !inlineAskState.promptDraft.trim()}
                                            >
                                                {inlineAskState.isGenerating ? <DelayedLoader variant="inline" className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
                                                {t('InlineAsk.Submit')}
                                            </Button>
                                            <Button variant="ghost" size="sm" onClick={handleCancelInlineAsk} disabled={inlineAskState.isGenerating}>
                                                {t('Actions.Cancel')}
                                            </Button>
                                            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                                                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-medium leading-none text-muted-foreground">Enter</kbd>
                                            </div>
                                        </div>
                                    ) : undefined
                                }
                                runOptions={
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <Button size="sm" variant="default" className="rounded-l-none px-2 cursor-pointer" aria-label="Run options">
                                                <ChevronDown className="h-4 w-4" />
                                            </Button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent align="start">
                                            <DropdownMenuItem disabled={isRunning || !canRunSql} onSelect={handleRunQuery}>
                                                <Play className="h-4 w-4" />
                                                {runLabelWithLimit}
                                            </DropdownMenuItem>
                                            <DropdownMenuSeparator />
                                            <DropdownMenuRadioGroup
                                                value={queryLimit === null ? SQL_EDITOR_QUERY_LIMIT_NO_LIMIT_VALUE : String(queryLimit)}
                                                onValueChange={handleLimitChange}
                                            >
                                                <DropdownMenuRadioItem value={SQL_EDITOR_QUERY_LIMIT_NO_LIMIT_VALUE}>No limit</DropdownMenuRadioItem>
                                                {SQL_EDITOR_QUERY_LIMIT_OPTIONS.map(option => (
                                                    <DropdownMenuRadioItem key={option} value={String(option)}>
                                                        Limit {option}
                                                    </DropdownMenuRadioItem>
                                                ))}
                                            </DropdownMenuRadioGroup>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                }
                                primaryActions={
                                    <Button variant="secondary" size="sm" className="gap-2" onClick={handleOpenInlineAsk} aria-keyshortcuts="/">
                                        <Sparkles className="h-4 w-4" />
                                        {t('InlineAsk.Badge')}
                                    </Button>
                                }
                                actions={
                                    <>
                                        {isSaved ? (
                                            <div className="flex items-center gap-2 text-sm text-muted-foreground">
                                                <Check className="h-4 w-4" />
                                                {t('Toolbar.Saved')}
                                            </div>
                                        ) : (
                                            <Button variant="outline" size="sm" className="gap-2" onClick={requestSave} disabled={!canSave}>
                                                <Save className="h-4 w-4" />
                                                {t('Toolbar.SaveQuery')}
                                            </Button>
                                        )}
                                    </>
                                }
                            />
                        }
                        layout={{ groupRef: editorResultGroupRef, defaultLayout: editorResultDefaultLayout, onLayoutChanged: handleEditorResultLayoutChanged }}
                        editor={{
                            ref: editorRef,
                            tabs: tabs,
                            activeTab: activeTab,
                            workspaceActive: workspaceActive,
                            sourceContext: source ? { connectionId: source.connectionId, dialect: currentRouteConnection?.type, database: activeDatabase } : undefined,
                            updateTab: updateTab,
                            onRunQuery: handleRunQuery,
                            onNewTab: () => void addTab({ activate: true }),
                            onInlineAskOpen: handleOpenInlineAsk,
                            inlineAskMode: inlineAskState.mode === 'ask-ai',
                            inlineAskPromptDraft: inlineAskState.promptDraft,
                            inlineAskGenerating: inlineAskState.isGenerating,
                            inlineAskErrorMessage: inlineAskState.errorMessage,
                            inlineAskSetup: needsSetup ? { canManage, consentRequired } : undefined,
                            inlineAskClarification: inlineAskState.clarification,
                            onInlineAskPromptChange: value => {
                                updateInlineAskState({
                                    promptDraft: value,
                                    clarification: undefined,
                                    errorMessage: null,
                                });
                            },
                            onInlineAskSubmit: () => void handleSubmitInlineAsk(),
                            onInlineAskCancel: handleCancelInlineAsk,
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
                                                aria-hidden={!isActiveResult}
                                                inert={!isActiveResult}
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
            <SaveSqlDialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen} defaultTitle={defaultSaveTitle} getSqlText={getSqlText} onSaved={fetchSavedQueries} />
            <AuthLinkSheet open={authSheetOpen} onOpenChange={setAuthSheetOpen} callbackURL={callbackURL} />
        </div>
    );
}

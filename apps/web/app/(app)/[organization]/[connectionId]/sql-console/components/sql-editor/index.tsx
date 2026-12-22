'use client';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import { useReportUpdates } from '@/components/work-documents/report-update-context';
import type { ConnectionType } from '@dory/shared/types/connections';
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { useAtomValue } from 'jotai';
import { useTheme } from 'next-themes';

import { currentConnectionAtom } from '@/shared/stores/app.store';
import { resolveSqlEditorTheme, sqlEditorSettingsAtom } from '@/shared/stores/sql-editor-settings.store';
import type { UITabPayload } from '@dory/shared/types/tabs';
import { useDebouncedTabSave } from './use-debounced-tab-save';
import { useMonacoTheme } from './use-monaco-theme';
import { useSqlMonacoEditor } from './use-sql-monaco-editor';
import { SqlEditorContextMenu } from './sql-editor-context-menu';
import { useSqlEditorActions } from './use-sql-editor-actions';
import { useTranslations } from 'next-intl';
import { InlineAskOverlay } from './inline-ask-overlay';

declare global {
    interface Window {
        __DORY_E2E_MONACO__?: {
            getValue: () => string;
            setValue: (value: string) => void;
            getModelCount: () => number;
            getSelection: () => {
                startLineNumber: number;
                startColumn: number;
                endLineNumber: number;
                endColumn: number;
            } | null;
            setSelection: (selection: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }) => void;
            getScrollTop: () => number;
            setScrollTop: (value: number) => void;
            undo: () => void;
        };
    }
}

interface SQLEditorProps {
    sourceContext?: { connectionId?: string; dialect?: ConnectionType; database?: string; snapshotColumns?: ReadonlyMap<string, string[]> };
    editorHandle?: React.Ref<SQLEditorHandle>;
    tabs: UITabPayload[];
    activeTab: UITabPayload | undefined;
    workspaceActive: boolean;
    updateTab: (tabId: string, patch: Partial<UITabPayload>) => void;
    onRunQuery?: () => void;
    onNewTab?: () => void;
    onInlineAskOpen?: () => void;
    inlineAskMode?: boolean;
    inlineAskPromptDraft?: string;
    inlineAskGenerating?: boolean;
    inlineAskClarification?: string;
    inlineAskErrorMessage?: string | null;
    inlineAskSetup?: { canManage: boolean; consentRequired: boolean };
    onInlineAskPromptChange?: (value: string) => void;
    onInlineAskSubmit?: () => void;
    onInlineAskCancel?: () => void;
}

export interface SQLEditorHandle {
    getValue: (tabId?: string) => string;
    getPlanInput: (tabId: string) => { sql: string; cursor?: number } | null;
    getValuesByTabId: () => Record<string, string>;
    flushSave: (tabId?: string) => void;
    applyContentWithUndo: (next: string, tabId?: string) => void;
    insertContentWithUndo: (next: string, tabId?: string) => string | null;
    focus: () => void;
}

const SQLEditor = forwardRef<SQLEditorHandle, SQLEditorProps>(
    (
        {
            editorHandle,
            sourceContext,
            tabs,
            activeTab,
            workspaceActive,
            updateTab,
            onRunQuery,
            onNewTab,
            onInlineAskOpen,
            inlineAskMode = false,
            inlineAskPromptDraft = '',
            inlineAskGenerating = false,
            inlineAskClarification,
            inlineAskErrorMessage = null,
            inlineAskSetup,
            onInlineAskPromptChange,
            onInlineAskSubmit,
            onInlineAskCancel,
        },
        ref,
    ) => {
        const report = useReportUpdates();
        const { resolvedTheme } = useTheme();
        const currentConnection = useAtomValue(currentConnectionAtom);
        const editorSettings = useAtomValue(sqlEditorSettingsAtom);
        const editorTheme = resolveSqlEditorTheme(editorSettings, resolvedTheme);
        const t = useTranslations('SqlConsole');
        const containerRef = useRef<HTMLDivElement | null>(null);
        const { saveContent, flushSave } = useDebouncedTabSave(updateTab);
        const previousTabIdRef = useRef<string | undefined>(activeTab?.tabId);
        const handleContentChange = useCallback(
            (tabId: string, content: string) => {
                report?.onEdit(tabId, content);
                saveContent(tabId, content);
            },
            [saveContent, report],
        );
        const formatHandlerRef = useRef<(() => void) | null>(null);

        const { editorRef, monacoRef, getModel, getValue, getValuesByTabId, modelsByTabRef, activeModelTabId } = useSqlMonacoEditor({
            tabs,
            activeTab,
            workspaceActive,
            editorTheme,
            editorSettings,
            snapshotColumns: sourceContext?.snapshotColumns,
            scopedDatabase: sourceContext?.database,
            currentConnectionId: sourceContext ? sourceContext.connectionId : currentConnection?.connection?.id,
            currentConnectionType: sourceContext ? sourceContext.dialect : currentConnection?.connection?.type,
            containerRef,
            onContentChange: handleContentChange,
            onRunQuery,
            onNewTab,
            onInlineAskOpen,
            onFormat: () => formatHandlerRef.current?.(),
        });

        useMonacoTheme(monacoRef, editorTheme);
        const { hasSelection, handleCopy, handlePaste, handleCut, handleFormat, handleToggleCase, handleExecuteSelection, handleExecuteSql } = useSqlEditorActions({
            editorRef,
            currentConnectionType: sourceContext ? sourceContext.dialect : currentConnection?.connection?.type,
            onRunQuery,
            formatHandlerRef,
        });

        useImperativeHandle(
            editorHandle ?? ref,
            () => ({
                getValue,
                getPlanInput: tabId => {
                    const editor = editorRef.current;
                    const model = getModel(tabId);
                    const selection = editor?.getSelection();
                    if (!model || editor?.getModel() !== model || !selection) return null;
                    return selection.isEmpty()
                        ? { sql: model.getValue(), cursor: model.getOffsetAt(selection.getPosition()) }
                        : { sql: model.getValueInRange(selection) };
                },
                getValuesByTabId,
                flushSave,
                applyContentWithUndo: (next: string, tabId?: string) => {
                    const editor = editorRef.current;
                    const model = getModel(tabId);
                    if (!model) return;

                    const current = model.getValue();
                    if (current === next) return;

                    const fullRange = model.getFullModelRange();

                    if (editor?.getModel() === model) {
                        editor.pushUndoStop();
                        editor.executeEdits('copilot.fix.apply', [{ range: fullRange, text: next }]);
                        editor.pushUndoStop();
                    } else {
                        model.pushStackElement();
                        model.pushEditOperations([], [{ range: fullRange, text: next }], () => null);
                        model.pushStackElement();
                    }
                },
                insertContentWithUndo: (next: string, tabId?: string) => {
                    const editor = editorRef.current;
                    const model = getModel(tabId);
                    if (!model) return null;

                    if (editor?.getModel() !== model) {
                        const position = model.getPositionAt(model.getValueLength());
                        model.pushStackElement();
                        model.pushEditOperations(
                            [],
                            [
                                {
                                    range: {
                                        startLineNumber: position.lineNumber,
                                        startColumn: position.column,
                                        endLineNumber: position.lineNumber,
                                        endColumn: position.column,
                                    },
                                    text: next,
                                },
                            ],
                            () => null,
                        );
                        model.pushStackElement();
                        return model.getValue();
                    }

                    const selection = editor.getSelection();
                    if (!selection) return null;

                    editor.pushUndoStop();
                    editor.executeEdits('copilot.inline-ask.insert', [{ range: selection, text: next }]);
                    editor.pushUndoStop();
                    editor.focus();

                    return model.getValue();
                },
                focus: () => editorRef.current?.focus(),
            }),
            [editorRef, flushSave, getModel, getValue, getValuesByTabId],
        );

        useEffect(() => {
            if (typeof window === 'undefined') return;

            window.__DORY_E2E_MONACO__ = {
                getValue,
                setValue: (next: string) => {
                    const editor = editorRef.current;
                    const model = editor?.getModel();
                    if (!editor || !model) return;

                    const fullRange = model.getFullModelRange();
                    editor.pushUndoStop();
                    editor.executeEdits('dory.e2e', [{ range: fullRange, text: next }]);
                    editor.pushUndoStop();
                    editor.focus();
                },
                getModelCount: () => modelsByTabRef.current.size,
                getSelection: () => {
                    const selection = editorRef.current?.getSelection();
                    if (!selection) return null;
                    return {
                        startLineNumber: selection.startLineNumber,
                        startColumn: selection.startColumn,
                        endLineNumber: selection.endLineNumber,
                        endColumn: selection.endColumn,
                    };
                },
                setSelection: selection => editorRef.current?.setSelection(selection),
                getScrollTop: () => editorRef.current?.getScrollTop() ?? 0,
                setScrollTop: value => editorRef.current?.setScrollTop(value),
                undo: () => editorRef.current?.trigger('dory.e2e', 'undo', null),
            };

            return () => {
                if (window.__DORY_E2E_MONACO__) {
                    delete window.__DORY_E2E_MONACO__;
                }
            };
        }, [editorRef, getValue, modelsByTabRef]);

        useEffect(() => {
            const previousTabId = previousTabIdRef.current;
            if (previousTabId && previousTabId !== activeTab?.tabId) {
                flushSave(previousTabId);
            }
            previousTabIdRef.current = activeTab?.tabId;
        }, [activeTab?.tabId, activeTab?.tabType, flushSave]);

        if (!activeTab) {
            return <div>{t('Editor.NoActiveTab')}</div>;
        }

        return (
            <SqlEditorContextMenu
                hasSelection={hasSelection}
                onCopy={handleCopy}
                onPaste={handlePaste}
                onCut={handleCut}
                onFormat={handleFormat}
                onToggleCase={handleToggleCase}
                onExecuteSelection={handleExecuteSelection}
                onExecuteSql={handleExecuteSql}
            >
                <div className="relative flex-1 min-h-0 sql-editor-container" data-testid="sql-editor">
                    <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
                    {activeTab.tabType === 'sql' && activeModelTabId !== activeTab.tabId ? (
                        <div className="absolute inset-0 z-10 overflow-auto bg-card" data-testid="sql-editor-fallback">
                            {activeTab.content ? (
                                <pre className="min-h-full whitespace-pre-wrap px-14 py-1 font-mono text-sm leading-5 text-foreground">{activeTab.content}</pre>
                            ) : (
                                <DelayedLoader className="h-full" label={t('Editor.Loading')} />
                            )}
                        </div>
                    ) : null}
                    <InlineAskOverlay
                        open={inlineAskMode}
                        promptDraft={inlineAskPromptDraft}
                        isGenerating={inlineAskGenerating}
                        clarification={inlineAskClarification}
                        errorMessage={inlineAskErrorMessage}
                        setup={inlineAskSetup}
                        onPromptChange={value => onInlineAskPromptChange?.(value)}
                        onSubmit={() => onInlineAskSubmit?.()}
                        onCancel={() => onInlineAskCancel?.()}
                    />
                </div>
            </SqlEditorContextMenu>
        );
    },
);

SQLEditor.displayName = 'SQLEditor';
export default SQLEditor;

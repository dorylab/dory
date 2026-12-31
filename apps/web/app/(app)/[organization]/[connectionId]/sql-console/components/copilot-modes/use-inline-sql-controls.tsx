'use client';
import { useCallback, useEffect, useRef } from 'react';
import { useAtom, useSetAtom } from 'jotai';
import { applySqlDraftAtom } from '../../memory-run';
import { useTranslations } from 'next-intl';
import type { ConnectionType } from '@dory/shared/types/connections';
import { DEFAULT_INLINE_SQL_ASK_STATE, inlineSqlAskByTabAtom, type EditorSelectionRange } from '../../sql-console.store';
import type { SqlModeProps } from './types';
import { snapshotSchemaContext, type SnapshotSchema } from '../../lib/snapshot-schema';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/registry/new-york-v4/ui/button';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { createCopilotSQLContextEnvelope } from '../../../chatbot/copilot/copilot-envelope';
import { useSqlInlineAskAI } from '../../hooks/useSqlInlineAskAI';
import { normalizeSqlDialect } from '@/lib/sql/sql-dialect';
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

type Props = Pick<SqlModeProps, 'activeTab' | 'editorRef' | 'workspaceActive'> & {
    connectionId: string | null;
    connectionType?: ConnectionType;
    activeDatabase?: string | null;
    activeSchema?: string | null;
    tables?: unknown[];
    snapshot?: SnapshotSchema;
    snapshotSessionId?: string;
    scopeKey: string;
    enabled?: boolean;
    getSqlText: () => string;
    selection?: EditorSelectionRange | null;
    onInsert: (id: string, content: string) => void;
};

export function useInlineSqlControls({
    activeTab,
    editorRef,
    workspaceActive,
    connectionId,
    connectionType,
    activeDatabase,
    activeSchema,
    tables = [],
    snapshot,
    snapshotSessionId,
    scopeKey,
    enabled = true,
    getSqlText,
    selection,
    onInsert,
}: Props) {
    const t = useTranslations('SqlConsole');
    const [inlineAskByTab, setInlineAskByTab] = useAtom(inlineSqlAskByTabAtom);
    const applyDraft = useSetAtom(applySqlDraftAtom);
    const { generateSqlFromPrompt, needsSetup, canManage, consentRequired, clearSetup } = useSqlInlineAskAI();
    const saved = activeTab?.tabType === 'sql' ? inlineAskByTab[activeTab.tabId] : undefined;
    const inlineAskState = saved?.scopeKey === scopeKey ? saved : DEFAULT_INLINE_SQL_ASK_STATE;
    const currentScope = useRef(scopeKey);
    useEffect(() => {
        currentScope.current = scopeKey;
        return () => {
            currentScope.current = '';
        };
    }, [scopeKey]);

    const updateInlineAskState = useCallback(
        (patch: Partial<typeof DEFAULT_INLINE_SQL_ASK_STATE>) => {
            if (!activeTab || activeTab.tabType !== 'sql' || currentScope.current !== scopeKey) return;

            setInlineAskByTab(prev => ({
                ...prev,
                [activeTab.tabId]: {
                    ...(prev[activeTab.tabId]?.scopeKey === scopeKey ? prev[activeTab.tabId] : DEFAULT_INLINE_SQL_ASK_STATE),
                    scopeKey,
                    ...patch,
                },
            }));
        },
        [activeTab, setInlineAskByTab, scopeKey],
    );

    const handleOpenInlineAsk = useCallback(() => {
        clearSetup();
        updateInlineAskState({
            mode: 'ask-ai',
            promptDraft: '',
            clarification: undefined,
            pendingRequest: undefined,
            errorMessage: null,
        });
    }, [clearSetup, updateInlineAskState]);

    useEffect(() => {
        const handler = (event: KeyboardEvent) => {
            if (!workspaceActive || !enabled) return;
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
    }, [activeTab?.tabType, handleOpenInlineAsk, inlineAskState.mode, workspaceActive, enabled]);

    const handleCancelInlineAsk = useCallback(() => {
        if (inlineAskState.isGenerating) return;

        updateInlineAskState({
            mode: 'sql',
            clarification: undefined,
            pendingRequest: undefined,
            errorMessage: null,
        });

        window.setTimeout(() => {
            editorRef.current?.focus();
        }, 0);
    }, [editorRef, inlineAskState.isGenerating, updateInlineAskState]);

    const handleSubmitInlineAsk = useCallback(async () => {
        if (!enabled || !activeTab || activeTab.tabType !== 'sql' || !connectionId) return;

        const answer = inlineAskState.promptDraft.trim();
        if (!answer || inlineAskState.isGenerating) return;
        const pending = inlineAskState.pendingRequest;
        const prompt = pending?.prompt ?? answer;

        updateInlineAskState({
            isGenerating: true,
            errorMessage: null,
        });

        try {
            const editorSql = getSqlText();
            const copilotEnvelope = await createCopilotSQLContextEnvelope({
                editorText: editorSql,
                selection,
                baselineDatabase: activeDatabase || null,
                dialect: normalizeSqlDialect(connectionType),
                meta: {
                    tabId: activeTab.tabId,
                    tabName: activeTab.tabName,
                    connectionId,
                },
                updatedAt: Date.now(),
            });

            if (currentScope.current !== scopeKey) return;
            const generated = await generateSqlFromPrompt({
                prompt,
                snapshotSessionId,
                clarification: pending ? { answer, choices: pending.choices } : undefined,
                connectionId,
                connectionType: connectionType ?? null,
                database: activeDatabase || null,
                activeSchema: activeSchema || null,
                schemaContext: snapshot ? snapshotSchemaContext(snapshot) : undefined,
                candidateTables: snapshot
                    ? snapshot.map(src => ({ name: src.table }))
                    : buildInlineAskCandidateTables(prompt, editorSql, tables, activeDatabase || null, activeSchema || null),
                tabId: activeTab.tabId,
                copilotEnvelope,
                errorMessage: t('InlineAsk.Errors.GenerateFailed'),
            });

            if (currentScope.current !== scopeKey) return;
            if (!generated) {
                updateInlineAskState({ isGenerating: false });
                return;
            }
            if (generated.needsClarification) {
                updateInlineAskState({
                    isGenerating: false,
                    promptDraft: '',
                    clarification: generated.explanation,
                    pendingRequest: { prompt, choices: generated.choices },
                });
                return;
            }
            const generatedBlock = generated.sql;
            const nextSql = editorRef.current?.insertContentWithUndo(generatedBlock, activeTab.tabId) ?? `${getSqlText()}${generatedBlock}`;
            editorRef.current?.flushSave(activeTab.tabId);
            onInsert(activeTab.tabId, nextSql);
            applyDraft({ tabId: activeTab.tabId, sql: generatedBlock, editor: nextSql, proof: generated.sqlDraftProof, schema: activeSchema });

            updateInlineAskState({
                mode: 'sql',
                isGenerating: false,
                lastPrompt: prompt,
                lastGeneratedSql: generatedBlock,
                clarification: undefined,
                pendingRequest: undefined,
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
        connectionType,
        editorRef,
        generateSqlFromPrompt,
        getSqlText,
        inlineAskState.promptDraft,
        inlineAskState.isGenerating,
        inlineAskState.pendingRequest,
        scopeKey,
        snapshotSessionId,
        selection,
        tables,
        t,
        updateInlineAskState,
        onInsert,
        applyDraft,
        enabled,
        snapshot,
    ]);

    if (!enabled) return { toolbar: {}, editor: {} };
    return {
        toolbar: {
            replacement:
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
                ) : undefined,
            primaryActions: (
                <Button variant="secondary" size="sm" className="gap-2" onClick={handleOpenInlineAsk} aria-keyshortcuts="/">
                    <Sparkles className="h-4 w-4" />
                    {t('InlineAsk.Badge')}
                </Button>
            ),
        },
        editor: {
            onInlineAskOpen: handleOpenInlineAsk,
            inlineAskMode: inlineAskState.mode === 'ask-ai',
            inlineAskPromptDraft: inlineAskState.promptDraft,
            inlineAskGenerating: inlineAskState.isGenerating,
            inlineAskErrorMessage: inlineAskState.errorMessage,
            inlineAskSetup: needsSetup ? { canManage, consentRequired } : undefined,
            inlineAskClarification: inlineAskState.clarification,
            onInlineAskPromptChange: (value: string) => {
                updateInlineAskState({
                    promptDraft: value,
                    errorMessage: null,
                });
            },
            onInlineAskSubmit: () => void handleSubmitInlineAsk(),
            onInlineAskCancel: handleCancelInlineAsk,
        },
    };
}

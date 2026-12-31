'use client';

import { useSqlSource } from '@/components/app-workspace/sql-source';
import { useGuestAi } from '@/components/guest-ai';
import { useMemo, useState, useCallback, useEffect, useRef } from 'react';

import type { ActionIntent, ActionResult, ActionContext } from '@/lib/copilot/action/types';
import { getLocalizedQuickActions, getQuickActionAvailability } from '@/lib/copilot/action/registry';
import { runQuickActionClient } from '@/lib/copilot/action/client/runQuickActionClient';

import { Input } from '@/registry/new-york-v4/ui/input';
import { QuickActionList, type QuickActionListItem } from './QuickActionList';
import { ActionResultPanel } from './ActionResultPanel/ActionResultPanel';
import { CopilotFixInput } from '@/app/(app)/[organization]/[connectionId]/chatbot/copilot/types/copilot-fix-input';
import { useTranslations } from 'next-intl';
import { aiErrorMessage } from '@/lib/ai/errors';
import { useAiAvailability } from '@/lib/client/ai-availability';
import { AiSetupNotice } from '@/components/ai-setup-notice';
import AnalysisActions from '../../analysis';

type ApplySqlResult = {
    previousSql: string;
};

type ApplySqlMeta = {
    sqlDraftProof?: string;
    intent?: ActionIntent;
    risk?: ActionResult['risk'];
    originalSql?: string;
    operation?: 'apply' | 'undo';
};

export type ActionTabProps = {
    input: CopilotFixInput | null;
    onApplySql?: (sql: string, meta?: ApplySqlMeta) => Promise<ApplySqlResult | void> | ApplySqlResult | void;
    onExecuted?: (payload: { intent: ActionIntent; result: ActionResult }) => void;
    autoRun?: { intent: ActionIntent; requestId: string } | null;
    onAutoRunHandled?: (requestId: string) => void;
    analysisRequestId?: string | null;
    tabId?: string;
    connectionId?: string | null;
    databaseName?: string | null;
};

export function ActionTab({ input, onApplySql, onExecuted, autoRun, onAutoRunHandled, analysisRequestId, tabId, connectionId, databaseName }: ActionTabProps) {
    const t = useTranslations('SqlConsole') as any;
    const plugin = useSqlSource();
    const snapshotSessionId = plugin?.snapshot ? plugin.sessionId : undefined;
    const [result, setResult] = useState<ActionResult | null>(null);
    const [instruction, setInstruction] = useState('');
    useEffect(() => setInstruction(''), [tabId, connectionId]);
    const [running, setRunning] = useState(false);
    const [runError, setRunError] = useState<string | null>(null);
    const [lastIntent, setLastIntent] = useState<ActionIntent | null>(null);
    const [showResultPanel, setShowResultPanel] = useState(false);
    const [analysisDetailOpen, setAnalysisDetailOpen] = useState(false);
    const [undoSnapshot, setUndoSnapshot] = useState<ApplySqlResult | null>(null);
    const localizedActions = useMemo(() => getLocalizedQuickActions(t), [t]);
    const selectedActionTitle = useMemo(() => localizedActions.find(action => action.intent === lastIntent)?.title ?? null, [lastIntent, localizedActions]);

    const quickActions = useMemo<QuickActionListItem[]>(() => {
        if (!input) {
            return localizedActions.map(action => ({
                ...action,
                available: false,
                reason: t('Copilot.Actions.RequiresLastRun'),
            }));
        }

        const ctx: ActionContext = {
            dialect: input.lastExecution.dialect ?? 'unknown',
            sql: input.lastExecution.sql,
            database: input.lastExecution.database ?? undefined,
            error: input.lastExecution.error?.message
                ? {
                      message: input.lastExecution.error.message,
                      code: input.lastExecution.error.code ?? undefined,
                  }
                : undefined,
        };

        return getQuickActionAvailability(ctx, t).map(item => ({
            ...item.action,
            available: item.available,
            reason: item.reason,
        }));
    }, [input, localizedActions, t]);

    const autoRunHandledRef = useRef<string | null>(null);
    const actionPending = useRef(false);

    const { message: aiMessage } = useGuestAi();
    const { confirm: confirmAi, handleError, needsSetup, canManage, consentRequired } = useAiAvailability();
    const handleSelect = useCallback(
        async (action: QuickActionListItem, clarification?: CopilotFixInput['clarification']) => {
            if (!action?.available || actionPending.current) return;
            actionPending.current = true;
            try {
                if (!(await confirmAi())) return;
                setShowResultPanel(true);
                setLastIntent(action.intent);
                setRunError(null);
                setResult(null);
                setUndoSnapshot(null);

                if (!input) {
                    setRunError(t('Copilot.Actions.NoExecutionInfo'));
                    return;
                }

                setRunning(true);
                const change = action.intent === 'rewrite-sql' || action.intent === 'to-aggregation' ? instruction.trim() : '';
                const r = await runQuickActionClient(action.intent, { ...input, instruction: change || input.instruction, clarification }, snapshotSessionId);
                setResult(r);
                if (!r.needsClarification) onExecuted?.({ intent: action.intent, result: r });
            } catch (e) {
                if (handleError(e)) {
                    setShowResultPanel(false);
                } else {
                    setRunError(aiMessage(aiErrorMessage(e) || t('Copilot.Actions.RunFailed')));
                }
            } finally {
                actionPending.current = false;
                setRunning(false);
            }
        },
        [confirmAi, aiMessage, input, instruction, onExecuted, handleError, snapshotSessionId, t],
    );

    useEffect(() => {
        if (!autoRun?.requestId) return;
        if (autoRunHandledRef.current === autoRun.requestId) return;

        autoRunHandledRef.current = autoRun.requestId;

        const action = quickActions.find(item => item.intent === autoRun.intent);
        if (!action) {
            setShowResultPanel(true);
            setLastIntent(autoRun.intent);
            setRunError(t('Copilot.Actions.NotApplicable'));
            onAutoRunHandled?.(autoRun.requestId);
            return;
        }

        if (!action.available) {
            setShowResultPanel(true);
            setLastIntent(action.intent);
            setRunError(action.reason ?? t('Copilot.Actions.NotApplicable'));
            onAutoRunHandled?.(autoRun.requestId);
            return;
        }

        void handleSelect(action).finally(() => {
            onAutoRunHandled?.(autoRun.requestId);
        });
    }, [autoRun, handleSelect, onAutoRunHandled, quickActions, t]);

    useEffect(() => {
        if (!analysisRequestId) return;
        setResult(null);
        setRunError(null);
        setRunning(false);
        setLastIntent(null);
        setShowResultPanel(false);
        setAnalysisDetailOpen(false);
        setUndoSnapshot(null);
    }, [analysisRequestId]);

    const handleBack = useCallback(() => {
        setResult(null);
        setRunError(null);
        setRunning(false);
        setLastIntent(null);
        setShowResultPanel(false);
        setUndoSnapshot(null);
    }, []);

    const handleCopy = useCallback(async () => {
        if (!result || result.needsClarification) return;
        await navigator.clipboard.writeText(result.fixedSql);
    }, [result]);

    const handleApply = useCallback(async () => {
        if (!result || result.needsClarification) return;
        setUndoSnapshot(null);
        try {
            const res = await onApplySql?.(result.fixedSql, {
                intent: lastIntent ?? undefined,
                risk: result.risk,
                originalSql: input?.lastExecution?.sql,
                sqlDraftProof: result.sqlDraftProof,
                operation: 'apply',
            });
            if (res && typeof res === 'object' && 'previousSql' in res && typeof res.previousSql === 'string') {
                setUndoSnapshot({ previousSql: res.previousSql });
            }
        } catch (err) {
            console.error('[ActionTab.handleApply] Failed to apply SQL to editor', err);
        }
    }, [result, onApplySql, lastIntent, input?.lastExecution?.sql]);

    const handleUndoApply = useCallback(async () => {
        if (!undoSnapshot) return;
        try {
            await onApplySql?.(undoSnapshot.previousSql, { intent: lastIntent ?? undefined, operation: 'undo' });
        } catch (err) {
            console.error('[ActionTab.handleUndoApply] Failed to undo applied SQL', err);
        } finally {
            setUndoSnapshot(null);
        }
    }, [lastIntent, onApplySql, undoSnapshot]);

    if (showResultPanel && !needsSetup) {
        return (
            <ActionResultPanel
                result={result}
                originalSql={input?.lastExecution?.sql}
                actionTitle={selectedActionTitle}
                running={running}
                errorMessage={runError}
                onBack={handleBack}
                onApply={handleApply}
                onClarify={answer => {
                    const action = quickActions.find(item => item.intent === lastIntent);
                    if (action && result?.needsClarification) void handleSelect(action, { answer, choices: result.choices });
                }}
                onCopy={handleCopy}
                onUndoApply={undoSnapshot ? handleUndoApply : undefined}
                canUndoApply={!!undoSnapshot}
            />
        );
    }

    return (
        <div className="flex h-full min-h-0 flex-col overflow-auto">
            {needsSetup && (
                <div className="px-3">
                    <AiSetupNotice canManage={canManage} consentRequired={consentRequired} />
                </div>
            )}
            <div className={analysisDetailOpen ? 'hidden' : 'shrink-0 border-b'}>
                <div className="px-3 pt-3">
                    <Input
                        aria-label={t('Copilot.Actions.RequestedChange')}
                        placeholder={t('Copilot.Actions.RequestedChange')}
                        value={instruction}
                        onChange={event => setInstruction(event.target.value)}
                    />
                </div>
                <QuickActionList
                    items={quickActions}
                    onSelect={handleSelect}
                    // loading={running}
                    // errorMessage={runError}
                />
            </div>
            <div className="min-h-0 flex-1">
                <AnalysisActions tabId={tabId} connectionId={connectionId} databaseName={databaseName} onDetailStateChange={setAnalysisDetailOpen} />
            </div>
        </div>
    );
}

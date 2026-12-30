'use client';
import { useGuestAi } from '@/components/guest-ai';
import { aiErrorMessage } from '@/lib/ai/errors';
import { useAiAvailability } from '@/lib/client/ai-availability';
import { useMutation } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReportUpdateContext, ReportUpdateItem, ReportSqlUpdateResponse, ReportSqlSelection, ReportSqlSuggestion } from '@dory/shared/types/report-updates';
import { recoverLocalTabUpdates, type ReportUpdateCache } from '@/lib/work-documents/report-updates';
import { executeActionClient } from '@/lib/actions/client';
import { workspaceErrorMessage } from '@/lib/work-documents/workspace-presentation';

type Stage = { mode: 'preview' } | { mode: 'suggest'; selections: ReportSqlSelection[] } | { mode: 'apply'; selections: ReportSqlSelection[]; accepted: ReportSqlSuggestion[] };

export function useReportUpdateQueue(initial: ReportUpdateContext, workId: string, organizationId: string, readOnly: boolean) {
    const guestAi = useGuestAi();
    const { confirm, needsSetup, handleError, canManage, consentRequired } = useAiAvailability();
    const t = useTranslations('WorkDocuments');
    const key = JSON.stringify(['report-updates', organizationId, initial.userId, initial.document.id, workId]);
    const [items, setItems] = useState(initial.items);
    const [conflicts, setConflicts] = useState<ReportUpdateItem[]>([]);
    const lastCache = useRef<string | null>(null);
    const state = useRef(initial.items),
        saved = useRef(initial.items),
        revision = useRef(initial.draftRevision);
    const tail = useRef<Promise<unknown>>(Promise.resolve());
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const lock = useRef(false);
    const request = useRef<{ signature: string; id: string } | null>(null);
    const [showAiSetup, setShowAiSetup] = useState(false);
    const input = { documentId: initial.document.id, workId, draftId: initial.draftId, baseRevision: initial.baseRevision, revision: initial.document.revision };
    const cache = useCallback(
        (next: ReportUpdateItem[] | null) => {
            try {
                if (!next) {
                    if (lastCache.current && sessionStorage.getItem(key) === lastCache.current) sessionStorage.removeItem(key);
                    lastCache.current = null;
                    return;
                }
                const raw = JSON.stringify({
                    draftId: initial.draftId,
                    revision: revision.current,
                    reportRevision: initial.document.revision,
                    items: next,
                } satisfies ReportUpdateCache);
                sessionStorage.setItem(key, raw);
                lastCache.current = raw;
            } catch {
                /* Server save remains available. */
            }
        },
        [key, initial.draftId, initial.document.revision],
    );
    const change = useCallback(
        (next: ReportUpdateItem[]) => {
            if (lock.current || readOnly || JSON.stringify(state.current) === JSON.stringify(next)) return;
            state.current = next;
            setItems(next);
            cache(next);
        },
        [cache, readOnly],
    );
    useEffect(() => {
        if (readOnly) return;
        try {
            const raw = sessionStorage.getItem(key);
            const local = JSON.parse(raw ?? 'null');
            if (!Array.isArray(local?.items)) return;
            const recovered = recoverLocalTabUpdates(initial, local);
            if (recovered.pending) {
                lastCache.current = raw;
                change(recovered.pending);
            } else if (recovered.conflicts.length) setConflicts(recovered.conflicts);
        } catch {
            /* Malformed local recovery data can be ignored. */
        }
    }, [key, readOnly, initial, change]);
    const flush = () => {
        const next = tail.current
            .catch(() => {})
            .then(async () => {
                const snapshot = state.current;
                if (snapshot === saved.current || readOnly) return;
                const result = await executeActionClient<{ draftRevision: number }>(
                    'report.updates.save',
                    { ...input, expectedDraftRevision: revision.current, items: snapshot },
                    { organizationId },
                );
                revision.current = result.draftRevision;
                saved.current = snapshot;
                setError('');
                cache(snapshot === state.current ? null : state.current);
            });
        tail.current = next;
        return next;
    };
    const flushRef = useRef(flush);
    flushRef.current = flush;
    useEffect(() => {
        if (items === saved.current || readOnly) return;
        const timer = setTimeout(() => {
            void flushRef.current().catch(e => setError(e.message));
        }, 450);
        return () => clearTimeout(timer);
    }, [items, readOnly]);
    const command = useMutation({
        retry: false,
        mutationFn: (payload: unknown) => executeActionClient<ReportSqlUpdateResponse>('report.updates.commit', payload, { organizationId }),
    });
    const submit = async (saveTabs: () => Promise<void>, stage: Stage) => {
        if (lock.current || readOnly) return;
        lock.current = true;
        setBusy(true);
        setError('');
        setShowAiSetup(stage.mode === 'suggest');
        try {
            if (stage.mode === 'suggest' && !(await confirm())) return;
            await saveTabs();
            await flush();
            const signature = JSON.stringify([revision.current, stage]);
            if (request.current?.signature !== signature) request.current = { signature, id: crypto.randomUUID() };
            const value = await command.mutateAsync({ ...input, ...stage, expectedDraftRevision: revision.current, requestId: request.current.id });
            if (stage.mode === 'apply') {
                const selected = new Set(stage.selections.map(selection => selection.resultSetId));
                revision.current = value.draftRevision;
                saved.current = state.current = state.current.filter(item => !item.results.some(result => selected.has(result.resultSetId)));
                setItems(state.current);
                cache(null);
            }
            return value;
        } catch (e) {
            if (stage.mode === 'suggest') {
                if (!handleError(e)) setError(guestAi.message(aiErrorMessage(e)) || t('GenerateFailed'));
            } else setError(workspaceErrorMessage(e, t('GenerateFailed')));
        } finally {
            lock.current = false;
            setBusy(false);
        }
    };
    return { items, conflicts, state, change, flush, submit, busy, error, setError, needsSetup: showAiSetup && needsSetup, canManage, consentRequired };
}

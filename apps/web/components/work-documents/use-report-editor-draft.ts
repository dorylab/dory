'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { ReportWorkingDraft } from '@dory/shared/types/report-workspace';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import { draftIdentity, editorPayload, hasReportEdits, reportDraftQueue, sameEditorCopy, workingView } from '@/lib/work-documents/report-editor-session';
import { parseReport } from '@/lib/work-documents/report-core';

import { registerReportDraft } from './report-draft-bridge';
import type { ReportEditorHandle } from './report-editor';

type Draft = ReportWorkingDraft;
type Saved = WorkDocumentView & { draft: Draft };
type Mode = 'source' | 'blocks';

export function useReportEditorDraft(
    documentId: string,
    ownerId: string | undefined,
    current: WorkDocumentView | undefined,
    enabled: boolean,
    unified: boolean,
    editorRef: RefObject<ReportEditorHandle | null>,
) {
    const organizationId = useOrganizationId();
    const { organization } = useParams<{ organization: string }>();
    const client = useQueryClient();
    const t = useTranslations('WorkDocuments');
    const [editing, setEditing] = useState<WorkDocumentView | null>(null);
    const [editMode, setEditMode] = useState<Mode>('blocks');
    const [draft, setDraft] = useState<Draft | null>(null);
    const [saveError, setSaveError] = useState(false);
    const [pending, setPending] = useState(false);
    const [generation, setGeneration] = useState(0);
    const revision = current?.revision;
    const key = JSON.stringify(['report-editor', organizationId, ownerId, documentId]);
    const legacyKey = JSON.stringify(['report-editor', organization, ownerId, documentId]);
    const [enqueue] = useState(reportDraftQueue);
    const snapshot = useRef<WorkDocumentView | null>(null);
    const head = useRef<Draft | null>(null);
    const unsynced = useRef(false);
    const review = useRef(false);
    const stale = useRef(false);
    const saving = useRef<{ revision: number; id: string } | null>(null);
    const session = useRef(key);
    const recovered = useRef(false);
    const queryKey = ['report-working-copy', organizationId, documentId, ownerId, revision] as const;

    const resume = useQuery({
        queryKey,
        enabled: Boolean(enabled && revision && ownerId),
        refetchOnMount: 'always',
        refetchOnWindowFocus: false,
        retry: false,
        gcTime: 0,
        queryFn: ({ signal }) => executeActionClient<{ draft: Draft | null }>('report.workspace.analysis', { documentId, revision, editor: 'resume' }, { organizationId, signal }),
    });
    const { mutateAsync: write } = useMutation({
        retry: false,
        mutationFn: (input: ReturnType<typeof editorPayload>) => executeActionClient<Draft>('report.workspace.saveDraft', input, { organizationId }),
    });
    const accept = useCallback((next: Draft | null) => {
        head.current = next;
        setDraft(next);
    }, []);
    const reset = useCallback(() => {
        snapshot.current = null;
        unsynced.current = false;
        review.current = false;
        stale.current = false;
        setEditing(null);
        setPending(false);
        setSaveError(false);
    }, []);
    const show = useCallback((doc: WorkDocumentView, mode?: Mode) => {
        snapshot.current = doc;
        setEditing(doc);
        setEditMode(mode ?? (parseReport(doc.content.body ?? '', doc.content.visuals).diagnostics.length ? 'source' : 'blocks'));
        setGeneration(n => n + 1);
    }, []);
    const conflict = useCallback(() => {
        stale.current = true;
        setSaveError(true);
    }, []);
    useEffect(() => {
        session.current = key;
        recovered.current = false;
        accept(null);
        reset();
        saving.current = null;
        return () => {
            session.current = '';
        };
    }, [key, enabled, accept, reset]);
    useEffect(() => {
        if (!enabled || !current || resume.isFetching || !resume.isFetchedAfterMount || !resume.data || recovered.current) return;
        recovered.current = true;
        const next = resume.data.draft;
        if (head.current || snapshot.current) return;
        accept(next);
        try {
            const raw = JSON.parse(sessionStorage.getItem(key) ?? sessionStorage.getItem(legacyKey) ?? 'null');
            // The previous editor stored the view itself under the organization slug.
            // Without a draft revision we may only resume it over an untouched baseline.
            const legacy = raw?.id === documentId && raw.content && !raw.view;
            const local = legacy ? { view: raw, userId: ownerId } : raw;
            if (local?.view?.id === documentId && local.view.content && local.userId === ownerId) {
                if (next && (legacy || (next.id === local.draftId && next.revision > local.draftRevision)) && sameEditorCopy(local.view, next)) {
                    sessionStorage.removeItem(key);
                    sessionStorage.removeItem(legacyKey);
                    if (hasReportEdits(current, next)) show(workingView(current, next, unified));
                    return;
                }
                show(local.view);
                unsynced.current = true;
                setPending(true);
                const mismatched = legacy ? next && hasReportEdits(current, next) : local.draftRevision !== next?.revision || local.draftId !== next?.id;
                if (local.blocked || local.view.revision !== current.revision || mismatched) conflict();
                return;
            }
        } catch {
            /* Browser storage is optional. */
        }
        if (next && hasReportEdits(current, next)) show(workingView(current, next, unified));
    }, [enabled, current, resume.isFetching, resume.isFetchedAfterMount, resume.data, key, legacyKey, documentId, ownerId, accept, show, conflict, unified]);
    const opened = useCallback(async () => {
        if (!enabled || !current || session.current !== key) throw new Error(t('Conflict'));
        if (head.current?.state.bindingVersion === 2 && head.current.state.canvas && head.current.expectedReportRevision === current.revision) return head.current;
        const { draft: next } = await executeActionClient<{ draft: Draft }>(
            'report.workspace.analysis',
            { documentId, revision: current.revision, editor: 'open' },
            { organizationId },
        );
        if (session.current !== key) throw new Error(t('Conflict'));
        accept(next);
        return next;
    }, [enabled, current, key, documentId, organizationId, accept, t]);
    const clearLocal = useCallback(() => {
        try {
            sessionStorage.removeItem(key);
            sessionStorage.removeItem(legacyKey);
        } catch {
            /* Optional recovery. */
        }
    }, [key, legacyKey]);
    const sync = useCallback(async () => {
        if (!enabled || !snapshot.current) return enabled ? head.current : null;
        if (stale.current || snapshot.current.revision !== current?.revision) throw new Error(t('VersionHistory.Conflict'));
        const active = await opened();
        const view = snapshot.current;
        if (!view || !unsynced.current) return active;
        const next = await write(editorPayload(active, view, review.current)).catch(error => {
            if (session.current === key && error.status === 409) conflict();
            throw error;
        });
        if (session.current !== key) return next;
        accept(next);
        if (view === snapshot.current) {
            unsynced.current = false;
            setPending(false);
            setSaveError(false);
            review.current = false;
            clearLocal();
            // Use the server's resolved bindings without remounting the active text editor.
            const updated = { ...view, content: next.state.content };
            snapshot.current = updated;
            setEditing(updated);
        }
        return next;
    }, [enabled, current, opened, write, key, accept, clearLocal, t, conflict]);
    const drain = useCallback(async () => {
        if (session.current !== key) return null;
        if (editorRef.current && !(await editorRef.current.requestLeave())) throw new Error(t('Resources.UnsavedTitle'));
        let result = await sync();
        while (unsynced.current && session.current === key && enabled && snapshot.current) result = await sync();
        return result;
    }, [key, editorRef, t, sync, enabled]);
    const flush = useCallback(() => enqueue(drain), [enqueue, drain]);
    const { refetch } = resume;
    const refresh = useCallback(async () => {
        if (!enabled || !current) return;
        const previous = head.current;
        const { data, error } = await refetch();
        if (error) {
            toast.error(error.message);
            return;
        }
        if (session.current !== key || !data?.draft) return;
        if (unsynced.current || head.current !== previous || editorRef.current?.hasPendingChanges()) {
            conflict();
            return;
        }
        accept(data.draft);
        setSaveError(false);
        stale.current = false;
        show(workingView(current, data.draft, unified));
    }, [enabled, current, refetch, key, editorRef, conflict, accept, show, unified]);
    useEffect(() => (enabled ? registerReportDraft(documentId, flush, () => void refresh()) : undefined), [enabled, documentId, flush, refresh]);
    const change = useCallback((view: WorkDocumentView, proseReviewed = false) => {
        snapshot.current = view;
        setEditing(view);
        unsynced.current = true;
        setPending(true);
        review.current ||= proseReviewed;
        if (!stale.current) setSaveError(false);
    }, []);
    useEffect(() => {
        if (!editing || !pending || !enabled || editing.id !== documentId || !unsynced.current) return;
        try {
            sessionStorage.setItem(key, JSON.stringify({ view: editing, userId: ownerId, draftRevision: draft?.revision, draftId: draft?.id, blocked: stale.current }));
        } catch {
            /* Keep the in-memory draft. */
        }
        if (stale.current || !editing.title.trim()) return;
        const timer = setTimeout(
            () =>
                void enqueue(async () => {
                    // A save may have advanced the base since this timer started. The rerender
                    // schedules a new sync with the saved revision and any subsequent input.
                    if (session.current === key && snapshot.current === editing && unsynced.current) await sync();
                }).catch(() => {
                    if (session.current === key) setSaveError(true);
                }),
            800,
        );
        return () => clearTimeout(timer);
    }, [editing, pending, enabled, documentId, key, ownerId, draft, sync, enqueue]);
    const enter = async (mode: Mode, convert = false) => {
        if (!current || !enabled) return;
        if (!((await editorRef.current?.requestLeave()) ?? true)) return;
        const next = await enqueue(opened);
        if (session.current !== key) return;
        const view = snapshot.current ?? workingView(current, next, unified, convert);
        if (mode === 'blocks' && parseReport(view.content.body ?? '', view.content.visuals).diagnostics.length) throw new Error(t('Report.FixSourceFirst'));
        if (!snapshot.current) {
            show(view, mode);
            if (convert && !next.state.content.layouts?.unified && view.content.layouts?.unified) change(view);
        } else setEditMode(mode);
    };
    const save = () =>
        enqueue(async () => {
            const active = await drain();
            if (!active || unsynced.current || !snapshot.current) throw new Error(t('Conflict'));
            if (active.state.proseNeedsReview || active.state.content.evidenceGroups?.some(group => group.needsReview)) throw new Error(t('Evidence.ReviewRequired'));
            if (saving.current?.revision !== active.revision) saving.current = { revision: active.revision, id: crypto.randomUUID() };
            const { draft: next, ...saved } = await executeActionClient<Saved>(
                'report.workspace.saveVersion',
                { ...draftIdentity(active), requestId: saving.current.id },
                { organizationId },
            );
            if (session.current === key) {
                if (unsynced.current && snapshot.current) {
                    const view = { ...snapshot.current, revision: saved.revision, version: saved.version };
                    snapshot.current = view;
                    setEditing(view);
                } else {
                    reset();
                    clearLocal();
                }
                accept(next);
                saving.current = null;
                client.setQueryData(['report-working-copy', organizationId, documentId, ownerId, saved.revision], { draft: next });
            }
            return saved;
        });
    const discard = () =>
        enqueue(async () => {
            const active = head.current;
            if (stale.current || (active && active.expectedReportRevision !== current?.revision)) {
                // Discard only our unsynced input. Another editor owns the newer revision.
                const { data, error } = await refetch();
                if (error) throw error;
                if (session.current === key) {
                    reset();
                    clearLocal();
                    const fresh = data?.draft ?? null;
                    accept(fresh);
                    if (current && fresh && hasReportEdits(current, fresh)) show(workingView(current, fresh, unified));
                }
                return;
            }
            if (current && active && !stale.current && hasReportEdits(current, active)) {
                const next = await write(editorPayload(active, current, false, true));
                accept(next);
            }
            if (session.current === key) {
                reset();
                clearLocal();
            }
        });
    const undo = async () => {
        const active = await flush();
        if (!current || !active?.state.canvas?.undo) return;
        const next = await executeActionClient<Draft>('report.workspace.apply', { ...draftIdentity(active), operation: { type: 'undo' } }, { organizationId });
        if (session.current !== key || unsynced.current) {
            conflict();
            return;
        }
        accept(next);
        show(workingView(current, next, unified));
    };
    return {
        editing,
        editMode,
        enter,
        flush,
        change,
        save,
        reset,
        discard,
        undo,
        draft,
        pending,
        saveError,
        setSaveError,
        generation,
        dirty: pending || Boolean(current && draft && hasReportEdits(current, draft)),
        ready: !enabled || !ownerId || !resume.isPending,
    };
}

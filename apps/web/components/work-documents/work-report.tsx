'use client';
import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { ReportAutomationButton } from './report-automation';
import { needsLayoutConfirmation } from '@/lib/work-documents/report-editor-session';

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { cn } from '@/registry/new-york-v4/lib/utils';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/registry/new-york-v4/ui/alert-dialog';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';
import type { ReportLayout, WorkDocumentView } from '@dory/shared/types/work-document';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import { useLocale, useTranslations } from 'next-intl';
import { createSerializer, parseAsInteger, parseAsString, useQueryState } from 'nuqs';
import { toast } from 'sonner';

import { rememberPromptDraft, reportTargetUrl } from '@/lib/chat-context/report-target';
import { reportWorkspaceRunId } from '@dory/shared/types/report-updates';
import { useReportEditorDraft } from './use-report-editor-draft';
import { layoutExport, toUnifiedReport } from '@/lib/work-documents/report-layout';
import { workRequest } from '@/lib/work-documents/client';
import { useReportListLink } from './report-navigation';
import { renderWorkHtml } from '@/lib/work-documents/render';
import { reportEvidenceParagraphs } from '@/lib/work-documents/evidence-groups';
import type { ReportMode } from '@/lib/work-documents/report-blocks';
import { reportRunWorkspacePath } from '@/lib/work-documents/workspace-url';
import type { AgentWorkspaceTarget } from '@/lib/agent-runs/workspace-url';

import { DelayedLoader } from '@/components/ui/delayed-loader';
import { AddKnowledgeDocumentDialog } from './add-knowledge-document-dialog';
import { ReportEditReview } from './report-edit-review';
import { ReportLayoutPicker, ReportLayoutView, VisualActions, type ReportPrompt } from './report-layout-view';
import { SnapshotScope } from './report-snapshot-context';
import { ReportPublishButton } from './report-publish';
import { ReportRefresh } from './report-refresh';
import { ReportSaveAsButton } from './report-save-as';
import { ReportBody } from './report-body';
import type { ReportEditorHandle } from './report-editor';
import type { ReportEvidenceSelection } from './report-evidence-panel';
import { ReportSelectionPopover } from './report-selection-popover';
import { useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { ReportToolbar } from './report-toolbar';

const ReportEditor = dynamic(() => import('./report-editor'), { ssr: false });
const ReportEvidencePanel = dynamic(() => import('./report-evidence-panel').then(module => module.ReportEvidencePanel), { ssr: false });
const continueUrl = createSerializer({ document: parseAsString, revision: parseAsInteger, chat: parseAsString });

type Detail = {
    workspace: (AgentWorkspaceTarget & { workId: string }) | null;
    editorOwnerId: string;
    unifiedWrites?: boolean;
    document: WorkDocumentView;
    versions: Array<{ revision: number; version?: number; sourceChatId?: string | null; source: string; createdAt: string }>;
};
export type WorkReportHandle = { requestLeave: () => Promise<boolean> };
export function WorkReport({
    ref,
    documentId,
    onContinue,
    activeChatId,
    onVisualPrompt,
    onCopy,
    initialLayout,
    busy = false,
    onEditingChange,
    presentation = 'embedded',
    followLatest = false,
}: {
    ref?: Ref<WorkReportHandle>;
    documentId: string;
    presentation?: 'standalone' | 'embedded';
    followLatest?: boolean;
    activeChatId?: string | null;
    initialLayout?: ReportLayout | null;
    onVisualPrompt?: (visualId: string, mode: 'ask' | 'edit', newWork: boolean, layout: ReportLayout) => void;
    onCopy?: (copy: WorkDocumentView) => void;
    onContinue?: (prompt: string, report: { id: string; title: string; revision: number; version?: number }) => void;
    busy?: boolean;
    onEditingChange?: (editing: boolean) => void;
}) {
    const { organization } = useParams<{ organization: string }>();
    const permissions = useOrganizationPermissions();
    const reportEditing = useWorkReportStage('P1');
    const interactive = useWorkReportStage('P3');
    const locale = normalizeLocale(useLocale());
    const t = useTranslations('WorkDocuments');
    const layoutT = useTranslations('ReportLayouts');
    const [layoutChoice, setLayoutChoice] = useState<{ id: string; layout: ReportLayout } | undefined>(() =>
        initialLayout ? { id: documentId, layout: initialLayout } : undefined,
    );
    const [conversion, setConversion] = useState<'blocks' | 'source' | null>(null);
    const u = useTranslations('UnifiedReport');
    const reportT = useTranslations('WorkDocuments.Report');
    const evidenceT = useTranslations('WorkDocuments.Evidence');
    const router = useRouter();
    const listLink = useReportListLink();
    const client = useQueryClient();
    const key = ['work-document', organization, documentId];
    const query = useQuery({
        queryKey: key,
        queryFn: ({ signal }) => workRequest<Detail>(`/api/work-documents/${encodeURIComponent(documentId)}`, undefined, signal, presentation),
        refetchOnMount: presentation === 'standalone' ? 'always' : true,
        refetchInterval: busy ? 2000 : false,
    });
    const updates = useRef<BroadcastChannel | null>(null);
    useEffect(() => {
        if (typeof BroadcastChannel === 'undefined') return;
        const channel = new BroadcastChannel(`report:${organization}:${documentId}`);
        updates.current = channel;
        channel.onmessage = () => void client.invalidateQueries({ queryKey: ['work-document', organization, documentId] });
        return () => {
            channel.close();
            updates.current = null;
        };
    }, [client, documentId, organization]);
    const [selectedPublication, setSelectedPublication] = useQueryState('publication', parseAsString);
    const [selectedRevision, setSelectedRevision] = useQueryState('revision', parseAsInteger);
    const previousDocument = useRef(documentId);
    const changingDocument = previousDocument.current !== documentId;
    const latestRevision = query.data?.document.revision;
    // A card pointing at the current version follows future saves. Historical
    // selections remain pinned, including when the latest version later changes.
    useEffect(() => {
        if (followLatest && query.isFetchedAfterMount && !query.isFetching && selectedPublication === null && selectedRevision !== null && selectedRevision === latestRevision) {
            void setSelectedRevision(null);
        }
    }, [followLatest, query.isFetchedAfterMount, query.isFetching, latestRevision, selectedPublication, selectedRevision, setSelectedRevision]);
    const historical = !changingDocument && (selectedPublication !== null || (selectedRevision !== null && latestRevision !== undefined && selectedRevision !== latestRevision));
    const historyQuery = useQuery({
        queryKey: [...key, selectedRevision, selectedPublication],
        enabled: historical,
        retry: false,
        queryFn: () =>
            workRequest<Detail>(
                `/api/work-documents/${encodeURIComponent(documentId)}?${selectedPublication ? `publication=${encodeURIComponent(selectedPublication)}` : `revision=${selectedRevision}`}`,
            ),
    });
    const [restoreOpen, setRestoreOpen] = useState(false);
    const restore = useMutation({
        mutationFn: ({ revision, expectedRevision }: { revision: number; expectedRevision: number }) =>
            workRequest<{ document: WorkDocumentView }>(`/api/work-documents/${encodeURIComponent(documentId)}`, { action: 'restore', revision, expectedRevision }),
        onSuccess: async data => {
            updates.current?.postMessage(data.document.revision);
            client.setQueryData<Detail>(key, previous => (previous ? { ...previous, document: data.document } : undefined));
            setRestoreOpen(false);
            await setSelectedRevision(null);
            await setSelectedPublication(null);
            await Promise.all([
                client.invalidateQueries({ queryKey: key }),
                client.invalidateQueries({ queryKey: ['work-documents', organization] }),
                client.invalidateQueries({ queryKey: ['data-agent', organization] }),
            ]);
        },
        onError: error => {
            toast.error(error.message);
            void query.refetch();
        },
    });
    const [editorReady, setEditorReady] = useState(false);
    const editorRef = useRef<ReportEditorHandle>(null);
    const unified = query.data?.unifiedWrites !== false && (interactive || Boolean(query.data?.document.content.layouts?.unified));
    const mayEdit = Boolean(reportEditing && permissions?.report?.write && !query.data?.document.archivedAt && (unified || !query.data?.document.content.layouts?.unified));
    const session = useReportEditorDraft(documentId, query.data?.editorOwnerId, query.data?.document, mayEdit && !historical && !changingDocument, unified, editorRef);
    const { editing, editMode, saveError, setSaveError, dirty, change, flush } = session;
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    const [knowledgeDraft, setKnowledgeDraft] = useState<{ title: string; text: string } | null>(null);
    const reportBodyRef = useRef<HTMLDivElement>(null);
    const [evidenceSelection, setEvidenceSelection] = useState<ReportEvidenceSelection | null>(null);
    const editingActive = Boolean(editing);
    useEffect(() => {
        onEditingChange?.(editingActive);
    }, [editingActive, onEditingChange]);
    useEffect(() => () => onEditingChange?.(false), [onEditingChange]);
    const mutation = useMutation({
        mutationFn: session.save,
        retry: false,
        onSuccess: async saved => {
            updates.current?.postMessage(saved.revision);
            client.setQueryData<Detail>(key, previous => (previous ? { ...previous, document: saved } : undefined));
            await setSelectedRevision(null);
            await Promise.all([
                client.invalidateQueries({ queryKey: key }),
                client.invalidateQueries({ queryKey: ['work-documents', organization] }),
                client.invalidateQueries({ queryKey: ['data-agent', organization] }),
            ]);
        },
        onError: error => {
            toast.error(error.message);
            if (error.message !== t('Evidence.ReviewRequired')) setSaveError(true);
            if ((error as { status?: number }).status === 409) void query.refetch();
        },
    });
    const requestLeave = useCallback(async () => {
        if (mutation.isPending) return false;
        try {
            await flush();
            return true;
        } catch (error) {
            setSaveError(true);
            toast.error(error instanceof Error ? error.message : t('Resources.SaveFailed'));
            return false;
        }
    }, [flush, mutation.isPending, setSaveError, t]);
    useImperativeHandle(ref, () => ({ requestLeave }), [requestLeave]);
    const leaveReport = async (navigate: () => void) => {
        if (await requestLeave()) navigate();
    };
    const prompt = async (navigate: () => void) => {
        try {
            const draft = await flush();
            if (draft && draft.expectedReportRevision === latestRevision) rememberPromptDraft(draft);
            navigate();
        } catch (error) {
            toast.error(error instanceof Error ? error.message : t('Resources.SaveFailed'));
        }
    };
    const evidenceOpener = useRef<HTMLElement | null>(null);
    const openEvidence = (artifactId: string) => {
        evidenceOpener.current = window.document.activeElement as HTMLElement;
        setEvidenceSelection({ artifactId });
    };
    const openEvidenceGroup = (groupId: string) => {
        evidenceOpener.current = window.document.activeElement as HTMLElement;
        setEvidenceSelection({ groupId });
    };
    const switchVersion = async (revision: number | null) => {
        if (!(await requestLeave())) return;
        session.reset();
        setKnowledgeDraft(null);
        setEvidenceSelection(null);
        await setSelectedPublication(null);
        await setSelectedRevision(revision);
    };
    useEffect(() => {
        if (previousDocument.current === documentId) return;
        previousDocument.current = documentId;
        setRestoreOpen(false);
        setEvidenceSelection(null);
        setConversion(null);
        setConfirmDiscard(false);
    }, [documentId]);
    const discard = async () => {
        try {
            await session.discard();
            setConfirmDiscard(false);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : t('Conflict'));
        }
    };
    const localEdits = session.pending;
    useEffect(() => {
        const warn = (event: BeforeUnloadEvent) => {
            if (localEdits || editorRef.current?.hasPendingChanges()) event.preventDefault();
        };
        const guard = (event: MouseEvent) => {
            if (event.target instanceof Element && event.target.closest('[data-report-evidence-navigation]')) return;
            if (event.target instanceof Element && event.target.closest('[data-evidence], [data-evidence-group], a[href^="dory://evidence/"], a[href^="dory://evidence-group/"]'))
                return;
            if ((localEdits || editorRef.current?.hasPendingChanges()) && event.target instanceof Element && event.target.closest('a[href]')) {
                event.preventDefault();
                event.stopPropagation();
                const link = event.target.closest<HTMLAnchorElement>('a[href]');
                if (link && (link.protocol === 'http:' || link.protocol === 'https:')) {
                    const href = link.href;
                    void requestLeave().then(leave => {
                        if (!leave) return;
                        if (link.origin === window.location.origin) router.push(href);
                        else window.location.assign(href);
                    });
                }
            }
        };
        window.addEventListener('beforeunload', warn);
        window.document.addEventListener('click', guard, true);
        return () => {
            window.removeEventListener('beforeunload', warn);
            window.document.removeEventListener('click', guard, true);
        };
    }, [localEdits, requestLeave, router]);
    const isEditing = mayEdit && !historical && !changingDocument && Boolean(editing && editing.id === documentId);
    const sourceMode = isEditing && editMode === 'source';
    const viewPending = historical && historyQuery.isPending;
    const viewError = historical ? historyQuery.error : null;
    const viewUnavailable = viewPending || Boolean(viewError);
    const document = (isEditing ? editing : null) ?? (historical ? historyQuery.data?.document : undefined) ?? query.data?.document;
    useEffect(() => {
        if (!document || !window.location.hash) return;
        const focus = decodeURIComponent(window.location.hash.slice(1));
        const value = focus.slice(focus.indexOf(':') + 1);
        const selector = focus.startsWith('visual:')
            ? '[data-visual="' + CSS.escape(value) + '"]'
            : focus.startsWith('group:')
              ? '[data-evidence-group="' + CSS.escape(value) + '"]'
              : null;
        if (selector) reportBodyRef.current?.querySelector(selector)?.scrollIntoView({ block: 'center' });
    }, [document]);
    const versions = query.data?.versions ?? [];
    const editingConflict = Boolean(isEditing && editing && latestRevision && editing.revision !== latestRevision);
    const displayedVersion = historical
        ? (historyQuery.data?.document.version ?? versions.find(version => version.revision === selectedRevision)?.version ?? selectedRevision!)
        : (document?.version ?? document?.revision);
    if (query.isPending) return <DelayedLoader variant="skeleton" className="p-6" label={t('Loading')} />;
    if (query.error && !query.data)
        return (
            <p role="alert" className="p-6 text-destructive">
                {query.error.message}
            </p>
        );
    if (!document) return null;
    const preferredLayout = layoutChoice?.id === documentId ? layoutChoice.layout : (document.content.layouts?.defaultLayout ?? 'document');
    const layout = !interactive && preferredLayout === 'slides' ? (document.content.layouts?.unified ? 'dashboard' : 'document') : preferredLayout;
    const switchMode = async (mode: ReportMode, accepted = false) => {
        if (mode === 'view') {
            if (await requestLeave()) session.reset();
            return;
        }
        if (!mayEdit) return;
        if (historical) {
            setRestoreOpen(true);
            return;
        }
        if (!accepted && !isEditing && unified && needsLayoutConfirmation(document.content.layouts)) {
            setConversion(mode);
            return;
        }
        try {
            if (selectedRevision !== null) await setSelectedRevision(null);
            await session.enter(mode, accepted);
            setLayoutChoice(undefined);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : t('Conflict'));
        }
    };
    const exportReport = async (format: 'html' | 'pdf' | 'markdown' | 'mdx') => {
        if (!permissions?.exports.run || viewUnavailable) return;
        let html: string;
        try {
            const { document: snapshot } = await workRequest<Detail>(`/api/work-documents/${encodeURIComponent(documentId)}?export=1&revision=${document.revision}`);
            const projected = layoutExport(snapshot, layout);
            html = renderWorkHtml(snapshot, locale, layout);
            if (format === 'pdf') {
                const frame = window.document.createElement('iframe');
                frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
                frame.title = snapshot.title;
                frame.onload = () => {
                    frame.contentWindow?.focus();
                    frame.contentWindow?.print();
                    setTimeout(() => frame.remove(), 60000);
                };
                frame.srcdoc = html;
                window.document.body.appendChild(frame);
            } else {
                const bytes =
                    format === 'markdown'
                        ? (await import('@/lib/work-documents/export')).exportMarkdownZip(projected, locale)
                        : format === 'mdx'
                          ? (await import('@/lib/work-documents/export')).exportDoryMdxZip(projected)
                          : null;
                const url = URL.createObjectURL(bytes ? new Blob([new Uint8Array(bytes)], { type: 'application/zip' }) : new Blob([html], { type: 'text/html;charset=utf-8' }));
                const anchor = window.document.createElement('a');
                anchor.href = url;
                anchor.download = `${snapshot.title.replace(/[/\\:*?"<>|]/g, '-')}.${format === 'markdown' || format === 'mdx' ? 'zip' : 'html'}`;
                anchor.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            }
        } catch (error) {
            toast.error(error instanceof Error ? error.message : reportT('Invalid'));
        }
    };
    const draftConnection = document.content.evidence.find(item => item.connectionId)?.connectionId;
    const workspace = permissions?.sql.read
        ? historical
            ? historyQuery.data?.workspace
            : (query.data?.workspace ?? (draftConnection ? { workId: reportWorkspaceRunId(document.id), connectionId: draftConnection } : null))
        : null;
    const workspaceLink = (href: string) => (presentation === 'standalone' ? listLink(href) : href);
    const openAt = (origin: { artifactId?: string; componentId?: string; section?: string } = {}) => {
        if (workspace)
            void leaveReport(() =>
                router.push(
                    workspaceLink(
                        reportRunWorkspacePath(
                            organization,
                            {
                                documentId: document.id,
                                revision: document.revision,
                                artifactId: origin.artifactId ?? '',
                                componentId: origin.componentId,
                            },
                            { ...workspace, historical, section: origin.section },
                        ),
                    ),
                    { scroll: false },
                ),
            );
    };
    const openWorkspace = () => openAt();
    const startPrompt: ReportPrompt = (id, mode, newWork = false) => {
        void prompt(() => {
            if (onVisualPrompt) onVisualPrompt(id, mode, newWork, layout);
            else router.push(reportTargetUrl(organization, document, id, mode, newWork, layout));
        });
    };
    const actions = {
        onPrompt: permissions?.work?.write && !busy && !document.archivedAt ? startPrompt : undefined,
        canEdit: mayEdit && !historical,
        onSql: reportEditing && workspace ? openAt : undefined,
        onEvidence: openEvidence,
    };
    const article = (
        <article className="report-surface h-full min-w-0 overflow-auto bg-background text-foreground" data-testid="work-report">
            {evidenceSelection ? (
                <ReportEvidencePanel
                    key={`${document.id}:${document.revision}:${'groupId' in evidenceSelection ? evidenceSelection.groupId : evidenceSelection.artifactId}`}
                    document={document}
                    selection={evidenceSelection}
                    run={workspace ? { ...workspace, historical } : undefined}
                    workspaceLink={workspaceLink}
                    returnFocusRef={evidenceOpener}
                    organization={organization}
                    onClose={() => setEvidenceSelection(null)}
                    onBeforeNavigate={href => {
                        void leaveReport(() => {
                            setEvidenceSelection(null);
                            router.push(href, { scroll: false });
                        });
                    }}
                />
            ) : null}
            <div className={cn('min-w-0', sourceMode && 'flex h-full min-h-0 flex-col')}>
                <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>{t('Resources.Discard')}</AlertDialogTitle>
                            <AlertDialogDescription>{u('discard')}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <Button variant="ghost" onClick={() => setConfirmDiscard(false)}>
                                {t('VersionHistory.KeepEditing')}
                            </Button>
                            <Button variant="destructive" onClick={() => void discard()}>
                                {t('Resources.Discard')}
                            </Button>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
                <AlertDialog
                    open={!!conversion}
                    onOpenChange={open => {
                        if (!open) setConversion(null);
                    }}
                >
                    <AlertDialogContent className="max-h-[85dvh] overflow-auto sm:max-w-4xl">
                        <AlertDialogHeader>
                            <AlertDialogTitle>{u('convertTitle')}</AlertDialogTitle>
                            <AlertDialogDescription>{u('convertDescription')}</AlertDialogDescription>
                        </AlertDialogHeader>
                        {conversion && (
                            <div className="work-prose max-h-[50dvh] overflow-auto rounded-md border p-4">
                                <ReportLayoutView
                                    layout="dashboard"
                                    content={toUnifiedReport(document.content)}
                                    canEdit={false}
                                    onEvidence={openEvidence}
                                    onGroup={openEvidenceGroup}
                                />
                            </div>
                        )}
                        <AlertDialogFooter>
                            <Button variant="ghost" onClick={() => setConversion(null)}>
                                {t('Resources.Cancel')}
                            </Button>
                            <Button
                                onClick={() => {
                                    if (conversion) void switchMode(conversion, true);
                                    setConversion(null);
                                }}
                            >
                                {u('edit')}
                            </Button>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
                <ReportToolbar
                    layout={layout}
                    canEdit={mayEdit && session.ready}
                    presentationControl={
                        !viewUnavailable && !isEditing && interactive ? (
                            <ReportLayoutPicker
                                layout={layout}
                                onChange={choice =>
                                    setLayoutChoice({
                                        id: documentId,
                                        layout:
                                            choice === 'slides'
                                                ? 'slides'
                                                : document.content.layouts?.defaultLayout === 'slides'
                                                  ? 'document'
                                                  : (document.content.layouts?.defaultLayout ?? 'document'),
                                    })
                                }
                            />
                        ) : undefined
                    }
                    refresh={
                        !viewUnavailable && !isEditing && interactive && permissions?.report?.write && !historical && !document.archivedAt ? (
                            <ReportRefresh
                                layout={layout}
                                documentId={document.id}
                                revision={document.revision}
                                content={document.content}
                                busy={busy || restore.isPending}
                                onApplied={() => void setSelectedRevision(null)}
                            />
                        ) : undefined
                    }
                    moreActions={
                        !isEditing && !viewUnavailable ? (
                            <>
                                {actions.onPrompt && (
                                    <Button variant="ghost" size="sm" className="w-full justify-start" onClick={() => startPrompt('', 'ask', true)}>
                                        {layoutT('newWork')}
                                    </Button>
                                )}
                                <ReportAutomationButton showLabel documentId={document.id} revision={document.revision} layout={layout} disabled={busy || restore.isPending} />
                                <ReportPublishButton document={document} layout={layout} disabled={busy || restore.isPending} />
                                {reportEditing && <ReportSaveAsButton document={document} chatId={activeChatId} onSaved={onCopy} disabled={busy || restore.isPending} />}
                            </>
                        ) : undefined
                    }
                    canUndo={Boolean(session.draft?.state.canvas?.undo) && !session.pending}
                    onUndo={() => void session.undo().catch(error => toast.error(error.message))}
                    pending={session.pending}
                    canWork={Boolean(permissions?.work?.write)}
                    onOpenWorkspace={openWorkspace}
                    workspaceAvailable={reportEditing && Boolean(workspace)}
                    document={document}
                    standalone={presentation === 'standalone'}
                    historical={historical}
                    editing={isEditing}
                    dirty={dirty}
                    saving={mutation.isPending}
                    saveError={saveError}
                    unavailable={viewUnavailable}
                    disabled={busy || restore.isPending || Boolean(document.archivedAt)}
                    versions={versions}
                    latestRevision={latestRevision}
                    onCancel={() => {
                        if (dirty || editorRef.current?.hasPendingChanges()) setConfirmDiscard(true);
                        else session.reset();
                    }}
                    onSourceChat={id => void leaveReport(() => router.push(continueUrl(`/${organization}/work`, { chat: id })))}
                    canExport={Boolean(permissions?.exports.run) && !dirty && !viewUnavailable && !busy && !restore.isPending}
                    onBack={() => void leaveReport(() => router.push(listLink(`/${organization}/reports`)))}
                    onContinue={() =>
                        void prompt(() => {
                            if (onContinue) onContinue('', { id: document.id, title: document.title, revision: document.revision, version: document.version });
                            else router.push(reportTargetUrl(organization, document, '', 'ask', false, layout));
                        })
                    }
                    onTitle={title => change({ ...document, title })}
                    mode={isEditing ? editMode : 'view'}
                    onMode={mode => void switchMode(mode)}
                    onEdit={() => {
                        if (!dirty && !editorRef.current?.hasPendingChanges()) session.reset();
                        else mutation.mutate();
                    }}
                    onVersion={revision => void switchVersion(revision)}
                    onExport={format => void exportReport(format)}
                    editorReady={editorReady}
                    onInsert={type => editorRef.current?.insert(type)}
                />
                <div
                    className={cn(
                        'w-full px-4 sm:px-6',
                        sourceMode
                            ? 'flex min-h-0 flex-1 flex-col pb-4'
                            : layout !== 'document' || document.content.layouts?.unified
                              ? 'mx-auto max-w-[1480px] pb-8'
                              : 'mx-auto max-w-[960px] pb-8',
                    )}
                    data-testid="report-content"
                >
                    {!viewUnavailable && !historical && permissions?.report?.write && !document.archivedAt && (
                        <ReportEditReview documentId={documentId} busy={busy} onApplied={() => void setSelectedRevision(null)} />
                    )}
                    <AlertDialog
                        open={restoreOpen}
                        onOpenChange={open => {
                            if (!restore.isPending) setRestoreOpen(open);
                        }}
                    >
                        <AlertDialogContent>
                            <AlertDialogHeader>
                                <AlertDialogTitle>{t('VersionHistory.Restore')}</AlertDialogTitle>
                                <AlertDialogDescription>{t('VersionHistory.RestoreDescription', { revision: displayedVersion! })}</AlertDialogDescription>
                            </AlertDialogHeader>
                            {restore.error ? (
                                <p role="alert" className="text-sm text-destructive">
                                    {t('VersionHistory.RestoreFailed')} {restore.error.message}
                                </p>
                            ) : null}
                            <AlertDialogFooter>
                                <Button variant="ghost" disabled={restore.isPending} onClick={() => setRestoreOpen(false)}>
                                    {t('Resources.Cancel')}
                                </Button>
                                <Button
                                    disabled={restore.isPending || busy || !latestRevision}
                                    onClick={() => {
                                        if (latestRevision) restore.mutate({ revision: document.revision, expectedRevision: latestRevision });
                                    }}
                                >
                                    {t('VersionHistory.Restore')}
                                </Button>
                            </AlertDialogFooter>
                        </AlertDialogContent>
                    </AlertDialog>
                    {saveError || editingConflict ? (
                        <div role="alert" className="mb-4 rounded border border-destructive p-3 text-sm">
                            {editingConflict ? t('VersionHistory.Conflict') : t('Conflict')}{' '}
                            {editingConflict && (
                                <a
                                    data-report-evidence-navigation
                                    href={`/${encodeURIComponent(organization)}/reports/${encodeURIComponent(documentId)}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className={buttonVariants({ variant: 'outline' })}
                                >
                                    {t('VersionHistory.OpenCurrent')}
                                </a>
                            )}
                            <Button
                                variant="outline"
                                onClick={() => {
                                    if (dirty) setConfirmDiscard(true);
                                    else void query.refetch();
                                }}
                            >
                                {t('Reload')}
                            </Button>
                        </div>
                    ) : null}
                    {viewPending ? (
                        <DelayedLoader variant="skeleton" className="p-4" label={t('Loading')} />
                    ) : viewError ? (
                        <div role="alert" className="text-destructive">
                            {viewError.message === 'REPORT_VERSION_REMOVED' ? t('VersionHistory.Removed') : viewError.message}{' '}
                            <Button variant="outline" onClick={() => void switchVersion(null)}>
                                {t(viewError.message === 'REPORT_VERSION_REMOVED' ? 'VersionHistory.OpenCurrent' : 'VersionHistory.BackToLatest')}
                            </Button>
                            <Button variant="outline" onClick={() => void historyQuery.refetch()}>
                                {t('Reload')}
                            </Button>
                        </div>
                    ) : (
                        <>
                            {historical && (
                                <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
                                    {t('VersionHistory.ReadOnly', { revision: displayedVersion! })}
                                    <Button size="sm" variant="outline" onClick={() => void switchVersion(null)}>
                                        {t('VersionHistory.BackToLatest')}
                                    </Button>
                                    <Button
                                        size="sm"
                                        disabled={!permissions?.report?.write || busy || Boolean(document.archivedAt) || latestRevision === document.revision}
                                        onClick={() => setRestoreOpen(true)}
                                    >
                                        {t('VersionHistory.Restore')}
                                    </Button>
                                </div>
                            )}
                            {isEditing && session.draft?.state.proseNeedsReview && (
                                <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-sm" role="status">
                                    {t('Analysis.ReviewNeeded')}
                                    <Button size="sm" variant="outline" disabled={session.pending} onClick={() => change(document, true)}>
                                        {t('Analysis.Reviewed')}
                                    </Button>
                                </div>
                            )}
                            {isEditing &&
                                document.content.evidenceGroups?.some(group => group.needsReview) &&
                                !document.content.diagnostics?.length &&
                                reportEvidenceParagraphs(document.content.body ?? document.content.markdown)
                                    .filter(row => row.groupId && document.content.evidenceGroups?.some(group => group.id === row.groupId && group.needsReview))
                                    .map(row => (
                                        <div key={row.groupId} className="mb-2 flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
                                            <button className="min-w-0 flex-1 truncate text-start underline" type="button" onClick={() => openEvidenceGroup(row.groupId!)}>
                                                {row.text}
                                            </button>
                                            <Button
                                                variant="outline"
                                                size="sm"
                                                disabled={session.pending}
                                                onClick={() => change({ ...document, content: { ...document.content, reviewedEvidenceGroupIds: [row.groupId!] } })}
                                            >
                                                {u('review')}
                                            </Button>
                                        </div>
                                    ))}
                            {document.content.evidenceGroups?.some(group => group.needsReview) ? (
                                <p role="status" className="mb-3 text-sm text-muted-foreground">
                                    {evidenceT('ReviewRequired')}
                                </p>
                            ) : null}
                            <div
                                ref={reportBodyRef}
                                className={cn('work-prose', sourceMode && 'flex min-h-0 flex-1 flex-col')}
                                onClick={event => {
                                    const group = event.target instanceof Element ? event.target.closest('[data-evidence-group]')?.getAttribute('data-evidence-group') : null;
                                    if (group) {
                                        event.preventDefault();
                                        openEvidenceGroup(group);
                                        return;
                                    }
                                    const target = event.target instanceof Element ? event.target.closest('[data-evidence], a[href^="dory://evidence/"]') : null;
                                    if (target) {
                                        event.preventDefault();
                                        const id = target.getAttribute('data-evidence') ?? target.getAttribute('href')?.slice('dory://evidence/'.length);
                                        if (id) openEvidence(id);
                                    }
                                }}
                            >
                                {isEditing ? (
                                    <ReportEditor
                                        key={documentId + ':' + session.generation}
                                        ref={editorRef}
                                        onSql={actions.onSql}
                                        onPrompt={actions.onPrompt}
                                        onArrange={
                                            unified && !needsLayoutConfirmation(document.content.layouts)
                                                ? layouts => change({ ...document, content: { ...document.content, layouts } })
                                                : undefined
                                        }
                                        onSimulation={
                                            interactive
                                                ? (id, simulation) =>
                                                      change({
                                                          ...document,
                                                          content: {
                                                              ...document.content,
                                                              visuals: document.content.visuals.map(visual => (visual.id === id ? { ...visual, simulation } : visual)),
                                                          },
                                                      })
                                                : undefined
                                        }
                                        onReadyChange={setEditorReady}
                                        mode={editMode}
                                        onSource={() => void switchMode('source')}
                                        documentId={documentId}
                                        content={document.content}
                                        onChange={content => change({ ...document, content })}
                                        onEvidenceGroup={openEvidenceGroup}
                                    />
                                ) : layout !== 'document' || document.content.layouts?.document || document.content.visuals.some(visual => visual.simulation) ? (
                                    <ReportLayoutView
                                        key={[document.id, historical ? document.revision : 'live'].join(':')}
                                        context={{ documentId: document.id, revision: document.revision, ownerId: query.data?.editorOwnerId ?? '', historical }}
                                        onExit={() =>
                                            setLayoutChoice({
                                                id: documentId,
                                                layout: document.content.layouts?.defaultLayout === 'slides' ? 'document' : (document.content.layouts?.defaultLayout ?? 'document'),
                                            })
                                        }
                                        {...actions}
                                        layout={layout}
                                        content={document.content}
                                        onGroup={openEvidenceGroup}
                                    />
                                ) : (
                                    <ReportBody
                                        key={document.revision}
                                        renderActions={visual => <VisualActions {...actions} visual={visual} />}
                                        content={document.content}
                                        onEvidenceGroup={openEvidenceGroup}
                                        onOpenSql={workspace ? openAt : undefined}
                                    />
                                )}
                            </div>
                            {!isEditing && !knowledgeDraft ? (
                                <ReportSelectionPopover
                                    key={`${document.id}:${document.revision}`}
                                    bodyRef={reportBodyRef}
                                    onAdd={text => setKnowledgeDraft({ title: document.title, text })}
                                />
                            ) : null}
                        </>
                    )}
                    {knowledgeDraft ? (
                        <AddKnowledgeDocumentDialog {...knowledgeDraft} connectionIds={document.scope.connectionIds} onClose={() => setKnowledgeDraft(null)} />
                    ) : null}
                </div>
            </div>
        </article>
    );
    return <SnapshotScope identity={document.id + ':' + document.revision}>{article}</SnapshotScope>;
}

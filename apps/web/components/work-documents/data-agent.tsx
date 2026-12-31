'use client';

import { useWorkReportStage } from '@/components/work-documents/work-report-rollout';
import { useGuestAi } from '@/components/guest-ai';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { Button } from '@/registry/new-york-v4/ui/button';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/registry/new-york-v4/ui/alert-dialog';
import { Popover, PopoverTrigger } from '@/registry/new-york-v4/ui/popover';
import { createChatTransport, reconcileFinish, syncHistory } from '@/lib/chat-context/transport';
import { useResumeDatabase, type RestartDatabase } from '@/components/work-documents/resume-database';
import { useKnowledgeChoice } from './knowledge-choice';
import { knowledgeCancelled } from '@/lib/chat-context/knowledge-choice';
import { Chat, useChat } from '@ai-sdk/react';
import type { WorkReasoningEffort } from '@dory/shared/types/chat';
import type { SqlHandoffPreview } from '@dory/shared/types/sql-handoff';
import type { AgentWorkSummary } from '@dory/shared/types/agent-work';
import type { AnalysisScope, ReportLayout, WorkDocumentSummary, WorkDocumentView } from '@dory/shared/types/work-document';
import type { WorkProject } from '@dory/shared/types/work-project';
import { getAnalysisKnowledgeModelIds } from '@dory/shared/utils/analysis-scope';
import { isWorkScopeCompatible, resolveProjectSelection } from '@dory/shared/utils/work-project';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UIMessage } from 'ai';
import { Folder, ListTree, Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { parseAsArrayOf, parseAsInteger, parseAsJson, parseAsString, parseAsStringLiteral, useQueryStates } from 'nuqs';

import { discardRejectedChatTurn, getChatCompletion } from '@/lib/ai/chat-response-state';
import { aiErrorMessage, isAiConsentError, isAiSetupError } from '@/lib/ai/errors';
import { useAiAvailability, useAutomaticAi } from '@/lib/client/ai-availability';
import { AiSetupNotice } from '@/components/ai-setup-notice';
import type { ChatMetadata, ChatSubmission } from '@/lib/chat-context/types';
import { readOnlyPrompt } from '@/lib/chat-context/work-queue';
import { clearReportTarget, reportTargetParsers, reportTargetReference, type ReportTarget } from '@/lib/chat-context/report-target';
import { authClient } from '@/lib/auth-client';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { WorkModelSelector } from './work-model-selector';
import { GUEST_WORK_CONFIG_ID, workSelectionFields, workSelectionKey, type WorkModelCatalog } from '@/lib/work-documents/model-selection';
import { workRequest } from '@/lib/work-documents/client';
import { databaseSelectionsSchema } from '@/lib/work-documents/schema';
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ai-elements/conversation';
import { Suggestion } from '@/components/ai-elements/suggestion';
import { apiFetchSessionDetail } from '@/app/(app)/[organization]/[connectionId]/chatbot/core/api';
import { CandidateReview, useCandidateReview } from '@/components/knowledge/candidate-review';
import { useMessageCandidates } from '@/components/knowledge/candidate-client';
import { receiveMemoryFeedback } from '@/components/knowledge/memory-feedback';
import MessageRenderer, { chatMessageRows } from '@/app/(app)/[organization]/[connectionId]/chatbot/thread/message-render';

import { useCurrentOrganizationAccess, useOrganizationId, useOrganizationPermissions } from '@/app/(app)/[organization]/components/organization-context';
import { AgentComposer } from './agent-composer';
import { useWorkWrites } from './write-permissions';
import { WorkContextSummary } from './work-context-summary';
import { WorkTurnActions } from './work-turn-actions';
import { originalQuestion, regenerationDraft, workBranchDraft } from '@/lib/chat-context/work-branch';
import type { WorkHistoryMatch, WorkBranchSource } from '@dory/shared/types/work-turn';
import { WorkSurface } from './reader-work';
import { WorkPublishButton } from './work-publish';
import { useWorkTurn } from './work-turn';
import { useWorkQueue } from './work-queue';
import { useWorkMessageSearch } from './work-message-search';
import { AgentMessageReports } from './agent-message-reports';
import { KnowledgeProposalCard } from './knowledge-proposal-card';
import { WorkSqlContext, WorkSqlMessage } from './sql-handoff';
import { isHandoffBound, SqlHandoffHistoryCard, useSqlHandoffHistory, type PendingSqlHandoff } from './sql-handoff-history';
import { AgentArtifactPreview, AgentQueryPreview } from './agent-resource-preview';
import { AgentResources } from './agent-resources';
import { AgentReportLayout } from './agent-report-layout';
import { AgentScopePicker, useAgentDatabases, type AgentConnection } from './agent-scope-picker';
import { useAgentSessions, updateWorkPages, type AgentSession } from './use-agent-sessions';
import { AgentSessionSidebar, useAgentWorkActions, WorkActionDialog, WorkMenu, WorkMetadata, WorkTitle } from './agent-session-sidebar';
import { WorkReport, type WorkReportHandle } from './work-report';
import { WorkProjectDialog, type ProjectAction } from './work-project-dialog';

const WorkShareDialog = dynamic(() => import('./work-share-dialog').then(module => module.WorkShareDialog), { ssr: false });

const emptyConnections: AgentConnection[] = [];
const inheritScope: AnalysisScope = { connectionIds: [], connectionMode: 'auto', knowledgeMode: 'auto' };

function projectPickerScope(project: WorkProject, selection: AnalysisScope) {
    try {
        return { scope: { ...resolveProjectSelection(project, selection), projectId: project.id, projectRevision: project.revision }, invalid: false };
    } catch {
        // Keep obsolete explicit choices visible for removal. Never use them to discover resources.
        const sources = selection.connectionMode === 'auto' ? project : selection;
        const ids = selection.knowledgeMode === 'auto' ? project.knowledgeModelIds : getAnalysisKnowledgeModelIds(selection);
        const scope: AnalysisScope = {
            projectId: project.id,
            connectionIds: sources.connectionIds,
            databasesByConnection: sources.databasesByConnection,
            connectionMode: sources.connectionIds.length ? 'manual' : 'none',
            knowledgeModelIds: ids,
            knowledgeMode: ids.length ? 'manual' : 'none',
        };
        return { scope, invalid: true };
    }
}

function workModelSource(configId?: string | null) {
    if (!configId) return undefined;
    if (configId === GUEST_WORK_CONFIG_ID) return 'guest';
    return configId.startsWith('system/') ? 'hosted' : 'local';
}

function sessionScope(session?: AgentSession): AnalysisScope {
    const scope = session?.scope ?? { connectionIds: session?.connectionId ? [session.connectionId] : [] };
    if (!scope.databasesByConnection && session?.connectionId && session.activeDatabase && scope.connectionIds.includes(session.connectionId)) {
        return { ...scope, databasesByConnection: { [session.connectionId]: session.activeDatabase } };
    }
    return scope;
}

export function DataAgent() {
    const canEdit = Boolean(useOrganizationPermissions()?.work?.write);
    const { organization } = useParams<{ organization: string }>();
    const t = useTranslations('WorkDocuments');
    const p = useTranslations('WorkDocuments.Projects');
    const [projectDialog, setProjectDialog] = useState<ProjectAction | null>(null);
    const [dirtyDraft, setDirtyDraft] = useState(false);
    const [switchTarget, setSwitchTarget] = useState<{
        id: string | null;
        projectId: string | null;
        locate?: WorkHistoryMatch;
        branch?: ChatSubmission;
        sharedWork?: string;
        prompt?: { visualId: string; mode: 'ask' | 'edit'; layout?: ReportLayout };
    } | null>(null);
    const [state, setState] = useQueryStates({
        ...reportTargetParsers,
        handoff: parseAsString,
        project: parseAsString,
        chat: parseAsString,
        sharedWork: parseAsString,
        message: parseAsString,
        document: parseAsString,
        revision: parseAsInteger,
        publication: parseAsString,
        panel: parseAsStringLiteral(['resources', 'report', 'query', 'artifact', 'closed'] as const),
        queryRun: parseAsString,
        querySession: parseAsString,
        artifact: parseAsString,
        resourcePage: parseAsInteger.withDefault(0),
        sources: parseAsArrayOf(parseAsString),
        knowledge: parseAsString,
        knowledgeIds: parseAsArrayOf(parseAsString),
        connectionMode: parseAsStringLiteral(['auto', 'manual', 'none'] as const),
        knowledgeMode: parseAsStringLiteral(['auto', 'manual', 'none'] as const),
        databases: parseAsJson(databaseSelectionsSchema.parse),
    });
    const [handoffDraft, setHandoffDraft] = useState<ChatSubmission | null>(null);
    useEffect(() => {
        if (!state.handoff) return;
        if (state.chat) {
            setHandoffDraft({ text: '', files: [], sqlHandoffId: state.handoff });
            void setState({ handoff: null });
            return;
        }
        const key = `report-handoff:${organization}:${state.handoff}`;
        try {
            const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
            if (typeof value?.text === 'string') setHandoffDraft(value);
            sessionStorage.removeItem(key);
        } catch {
            /* An unavailable local draft does not prevent opening Work. */
        }
        void setState({ handoff: null });
    }, [state.handoff, state.chat, organization, setState]);
    const [newId, setNewId] = useState(() => crypto.randomUUID());
    const [busy, setBusy] = useState(false);
    const [needsInput, setNeedsInput] = useState<AgentWorkSummary['needsInput']>();
    const chats = useRef(new Map<string, Chat<UIMessage>>());
    const [sharing, setSharing] = useState(false);
    const openDocument = useQuery({
        queryKey: ['work-document', organization, state.document],
        enabled: Boolean(state.document),
        queryFn: () => workRequest<{ document: WorkDocumentView }>(`/api/work-documents/${encodeURIComponent(state.document!)}`),
    });
    const candidateChatId = state.chat ?? (state.newWork ? null : openDocument.data?.document.chatId);
    const options = useAgentSessions(organization, busy, candidateChatId);
    const chatId = candidateChatId && (!options.isSuccess || options.data?.sessions.some(item => item.id === candidateChatId)) ? candidateChatId : newId;
    const activeChatId = useRef(chatId);
    activeChatId.current = chatId;
    const session = options.data?.sessions.find(item => item.id === chatId);
    const projects = options.data?.projects ?? [];
    // Existing chat and report links follow the persisted membership, even after a move.
    const projectId = session ? (session.projectId ?? null) : (state.project ?? (state.newWork ? (openDocument.data?.document.scope.projectId ?? null) : null));
    const project = projects.find(item => item.id === projectId);
    const missingProject = projectId !== null && !project;
    const reportScope = openDocument.data?.document.scope;
    const savedScope = projectId !== null ? (session?.projectSelection ?? inheritScope) : reportScope && !reportScope.projectId ? reportScope : sessionScope(session);
    const useUrlScope = state.project === projectId;
    const manualKnowledge = state.knowledgeIds ?? (state.knowledge ? [state.knowledge] : []);
    const selectedScope: AnalysisScope = !useUrlScope
        ? { ...savedScope }
        : state.sources !== null
          ? { connectionIds: state.sources, knowledgeModelId: state.knowledge, databasesByConnection: state.databases ?? undefined }
          : { ...savedScope, knowledgeModelId: state.knowledge ?? savedScope.knowledgeModelId, databasesByConnection: state.databases ?? savedScope.databasesByConnection };
    if (project && useUrlScope && (state.sources !== null || manualKnowledge.length)) selectedScope.knowledgeModelIds = manualKnowledge;
    if (!project && useUrlScope && state.knowledge) selectedScope.knowledgeModelIds = undefined;
    selectedScope.connectionMode =
        (useUrlScope ? state.connectionMode : null) ??
        (useUrlScope && state.sources !== null ? (state.sources.length ? 'manual' : 'auto') : savedScope.connectionMode) ??
        (selectedScope.connectionIds.length ? 'manual' : 'auto');
    selectedScope.knowledgeMode =
        (useUrlScope ? state.knowledgeMode : null) ?? savedScope.knowledgeMode ?? (getAnalysisKnowledgeModelIds(selectedScope).length ? 'manual' : 'auto');
    if (selectedScope.connectionMode !== 'manual') selectedScope.connectionIds = [];
    if (selectedScope.knowledgeMode !== 'manual') {
        selectedScope.knowledgeModelId = null;
        selectedScope.knowledgeModelIds = undefined;
    }
    const connections = (options.data?.connections ?? emptyConnections).filter(item => projectId === null || project?.connectionIds.includes(item.id));
    const models = (options.data?.models ?? []).filter(item => projectId === null || project?.knowledgeModelIds.includes(item.id));
    const resolved = project ? projectPickerScope(project, selectedScope) : { scope: selectedScope, invalid: false };
    const databases = useAgentDatabases(organization, connections, resolved.scope, project);
    const scope = databases.scope;
    const unavailable = Boolean(project && (resolved.invalid || !databases.ready || scope.knowledgeModelIds?.some(id => !models.some(model => model.id === id))));
    const incompatible = project && session && !unavailable && !isWorkScopeCompatible(session.scope, scope);
    const history = useQuery({ queryKey: ['agent-history', organization, chatId], queryFn: () => apiFetchSessionDetail(chatId), enabled: chatId !== newId });
    const client = useQueryClient();
    const lastTitleRetry = useRef<string | null>(null);
    const { mutate: retryTitle } = useMutation({
        meta: { silentError: true },
        mutationFn: (id: string) => workRequest(`/api/chat/session/${encodeURIComponent(id)}`, { retryWorkTitle: true }),
        onSuccess: () => client.invalidateQueries({ queryKey: ['data-agent', organization] }),
    });
    const titleSource = history.data?.detail.session.metadata?.workTitleSource;
    const automaticTitle = useAutomaticAi('work', workModelSource(session?.workModelConfigId));
    useEffect(() => {
        if (automaticTitle && session && !session.title && titleSource === 'failed' && lastTitleRetry.current !== chatId) {
            lastTitleRetry.current = chatId;
            retryTitle(chatId);
        }
    }, [automaticTitle, chatId, session, titleSource, retryTitle]);
    const reports = useQuery({
        queryKey: ['work-documents', organization, chatId],
        queryFn: () => workRequest<{ documents: WorkDocumentSummary[] }>(`/api/work-documents?chatId=${encodeURIComponent(chatId)}`),
        refetchInterval: busy ? 1500 : false,
    });
    const [editingReport, setEditingReport] = useState(false);
    const [liveMessages, setLiveMessages] = useState<UIMessage[]>([]);
    const reportRef = useRef<WorkReportHandle>(null);
    const resourcesButton = useRef<HTMLButtonElement>(null);
    const panel = state.panel ?? (state.document ? 'report' : 'closed');
    const reportOpen = panel === 'report' && Boolean(state.document);
    const [mobilePanel, setMobilePanel] = useState(state.visualMode ? 'chat' : 'report');
    const search = useWorkMessageSearch(chatId, liveMessages, () => setMobilePanel('chat'), state.message);
    const historicalTarget = Boolean(state.document && state.targetRevision && state.targetRevision !== openDocument.data?.document.revision);
    const targetQuery = useQuery({
        queryKey: ['work-document', organization, state.document, state.targetRevision, null],
        enabled: historicalTarget && openDocument.isSuccess,
        retry: false,
        queryFn: () => workRequest<{ document: WorkDocumentView }>(`/api/work-documents/${encodeURIComponent(state.document!)}?revision=${state.targetRevision}`),
    });
    const targetDocument = historicalTarget ? targetQuery.data?.document : openDocument.data?.document;
    const target =
        state.visualMode && targetDocument && state.targetRevision === targetDocument.revision && !(historicalTarget && state.visualMode === 'edit')
            ? reportTargetReference(targetDocument, state.visualId, state.visualMode, state.targetLayout)
            : null;
    const focusReport = (visualId: string, mode: 'ask' | 'edit', newWork = false, layout?: ReportLayout, discard = false) => {
        const document = openDocument.data?.document;
        if (!document) return;
        const revision = state.revision ?? document.revision;
        if (newWork && dirtyDraft && !discard) {
            setSwitchTarget({ id: null, projectId, prompt: { visualId, mode, layout } });
            return;
        }
        if (newWork) {
            setNewId(crypto.randomUUID());
            setHandoffDraft(null);
            setLiveMessages([]);
        }
        setMobilePanel('chat');
        void setState({
            ...(newWork ? { chat: null, handoff: null, newWork: true, project: projectId, ...scopeState(selectedScope) } : {}),
            visualId: visualId || null,
            visualMode: mode,
            targetRevision: revision,
            targetLayout: layout ?? null,
            publication: null,
        });
    };
    const resourcesOpen = panel !== 'closed' && !reportOpen;
    const navigatePanel = async (
        next: 'resources' | 'report' | 'query' | 'artifact' | 'closed',
        target: { document?: string; revision?: number | null; queryRun?: string; querySession?: string; artifact?: string } = {},
    ) => {
        if (reportRef.current && !(await reportRef.current.requestLeave())) return false;
        if (next === 'report') setMobilePanel('report');
        await setState({
            panel: next,
            publication: null,
            queryRun: null,
            querySession: null,
            artifact: null,
            resourcePage: 0,
            ...target,
            ...(target.document ? { ...clearReportTarget, chat: chatId, revision: target.revision ?? null } : {}),
        });
        return true;
    };
    const scopeState = (value: AnalysisScope) => ({
        connectionMode: value.connectionMode ?? (value.connectionIds.length ? ('manual' as const) : ('auto' as const)),
        knowledgeMode: value.knowledgeMode ?? (getAnalysisKnowledgeModelIds(value).length ? ('manual' as const) : ('auto' as const)),
        sources: value.connectionIds,
        knowledge: value.knowledgeModelId ?? null,
        knowledgeIds: value.knowledgeModelIds ?? null,
        databases: value.databasesByConnection ?? {},
    });
    const chooseKnowledge = useKnowledgeChoice(chatId, id => {
        void setState({ project: projectId, ...scopeState({ ...selectedScope, knowledgeMode: 'manual', knowledgeModelId: id, knowledgeModelIds: [id] }) });
    });
    const openChat = (id: string | null, targetProjectId: string | null, locate?: WorkHistoryMatch, branch?: ChatSubmission, sharedWork?: string) => {
        if (editingReport) return;
        setBusy(false);
        setHandoffDraft(branch ?? null);
        setLiveMessages([]);
        if (!id) setNewId(crypto.randomUUID());
        void setState({
            ...clearReportTarget,
            newWork: null,
            project: targetProjectId,
            chat: id,
            sharedWork: sharedWork ?? null,
            message: locate?.messageId ?? null,
            handoff: null,
            document: null,
            revision: null,
            publication: null,
            panel: locate?.querySession ? 'query' : null,
            queryRun: locate?.workId ?? null,
            querySession: locate?.querySession ?? null,
            artifact: null,
            resourcePage: 0,
            ...(id
                ? { sources: null, connectionMode: null, knowledgeMode: null, databases: null, knowledge: null, knowledgeIds: null }
                : scopeState(branch ? selectedScope : inheritScope)),
        });
    };
    const locateMatch = (match: WorkHistoryMatch) => {
        const target = options.data?.sessions.find(item => item.id === match.sessionId);
        if (match.sessionId === chatId) {
            if (match.querySession) void navigatePanel('query', { queryRun: match.workId, querySession: match.querySession });
            else {
                setMobilePanel('chat');
                void setState({ message: match.messageId ?? null });
            }
            return;
        }
        if (dirtyDraft) setSwitchTarget({ id: match.sessionId, projectId: target?.projectId ?? null, locate: match });
        else openChat(match.sessionId, target?.projectId ?? null, match);
    };
    const branchQuestion = (message: UIMessage) => {
        const branch = workBranchDraft(message, chatId);
        if (dirtyDraft) setSwitchTarget({ id: null, projectId, branch });
        else openChat(null, projectId, undefined, branch);
    };
    const switchChat = (id: string | null, targetProjectId: string | null) => {
        if (id !== chatId && dirtyDraft && (projectId || targetProjectId)) {
            setSwitchTarget({ id, projectId: targetProjectId });
            return;
        }
        openChat(id, targetProjectId);
    };
    const works: AgentWorkSummary[] =
        options.data?.works ??
        (options.data?.sessions ?? []).map(item => ({
            id: item.id,
            projectId: item.projectId,
            title: item.title ?? null,
            titlePending: false,
            status: 'idle',
            updatedAt: item.updatedAt ?? item.createdAt ?? new Date().toISOString(),
            counts: { report: 0, chart: 0, result: 0 },
            outputs: [],
        }));
    const lastMessage = (liveMessages.length ? liveMessages : (history.data?.messages ?? [])).at(-1);
    const latestCompletion = lastMessage?.role === 'assistant' ? getChatCompletion(lastMessage) : undefined;
    const unreadRequestId = works.find(item => item.id === chatId)?.unreadRequestId;
    const displayed = liveMessages.at(-1);
    const displayedRequestId = displayed?.role === 'assistant' ? (displayed.metadata as { requestId?: string } | undefined)?.requestId : undefined;
    const reading = useWorkReadReceipt(
        organization,
        chatId,
        unreadRequestId,
        !busy && displayedRequestId === unreadRequestId && (!latestCompletion || latestCompletion.status === 'completed'),
    );
    const visibleWorks = works.map((item): AgentWorkSummary => {
        const status = chats.current.get(item.id)?.status;
        const current = item.id === chatId;
        if (current && needsInput) return { ...item, needsInput };
        if ((current && busy) || status === 'submitted' || status === 'streaming') return { ...item, status: 'running', needsInput: undefined, unreadRequestId: undefined };
        if (current && reading) return { ...item, unreadRequestId: undefined };
        if (item.needsInput || item.unreadRequestId || item.status === 'running') return item;
        if (status === 'error' && item.status !== 'partial' && item.status !== 'stopped') return { ...item, status: 'failed' };
        if (!current || !latestCompletion || item.status === 'failed' || item.status === 'stopped') return item;
        return { ...item, status: latestCompletion.status === 'aborted' ? 'stopped' : latestCompletion.status };
    });
    const currentWork = visibleWorks.find(item => item.id === chatId);
    const actions = useAgentWorkActions(
        organization,
        chatId,
        () => openChat(null, projectId),
        projects,
        target => openChat(chatId, target),
    );
    const workT = useTranslations('WorkDocuments.Works');
    // Opening a newly created draft must not unmount the streaming conversation.
    const loading = (chatId !== newId && (history.isPending || options.isPending)) || (Boolean(state.document) && !state.chat && openDocument.isPending);
    const error = options.error ?? history.error ?? openDocument.error;
    const regularWork = (
        <>
            <Popover
                open={resourcesOpen}
                onOpenChange={(open, details) => {
                    if (editingReport && (details.reason === 'outside-press' || details.reason === 'focus-out')) {
                        details.cancel();
                        return;
                    }
                    // Closing the resource popover must not undo selecting a report.
                    if (open || resourcesOpen) void navigatePanel(open ? 'resources' : 'closed');
                }}
            >
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <header className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3" data-testid="work-header">
                        <div className="min-w-0">
                            {project && (
                                <button
                                    type="button"
                                    className="mb-0.5 flex max-w-full items-center gap-1 text-xs text-muted-foreground enabled:hover:text-foreground"
                                    disabled={!canEdit || editingReport}
                                    onClick={() => setProjectDialog({ action: 'edit', project })}
                                    title={p('Edit')}
                                >
                                    <Folder className="size-3.5 shrink-0" />
                                    <span className="truncate">{project.name}</span>
                                </button>
                            )}
                            <h1 className="truncate text-base font-semibold">
                                <WorkTitle work={currentWork} />
                            </h1>
                            {currentWork ? (
                                <p className="mt-1 text-xs text-muted-foreground" role="status">
                                    <WorkMetadata work={currentWork} />
                                </p>
                            ) : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                            {search.button}
                            <PopoverTrigger
                                render={
                                    <Button
                                        ref={resourcesButton}
                                        variant="ghost"
                                        size="sm"
                                        title={t('Resources.Title')}
                                        aria-label={t('Resources.Title')}
                                        aria-expanded={resourcesOpen}
                                    />
                                }
                            >
                                <ListTree className="size-5" />
                                <span className="hidden sm:inline">{workT('Outputs')}</span>
                            </PopoverTrigger>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={!currentWork}
                                onClick={async () => {
                                    if (await navigatePanel('closed')) setSharing(true);
                                }}
                            >
                                {workT('Export')}
                            </Button>
                            {session && <WorkPublishButton chatId={chatId} disabled={busy} />}
                            {currentWork ? <WorkMenu work={currentWork} actions={actions} disabled={!canEdit || editingReport || actions.mutation.isPending} /> : null}
                        </div>
                    </header>
                    <AgentReportLayout
                        active={reportOpen}
                        mobilePanel={mobilePanel}
                        onMobilePanelChange={setMobilePanel}
                        onBack={() => void navigatePanel('resources')}
                        onClose={async () => {
                            if (await navigatePanel('closed')) resourcesButton.current?.focus();
                        }}
                        report={
                            state.document && reportOpen ? (
                                <WorkReport
                                    ref={reportRef}
                                    key={state.document}
                                    documentId={state.document}
                                    busy={busy}
                                    followLatest
                                    onEditingChange={setEditingReport}
                                    activeChatId={session?.id}
                                    onCopy={copy => void setState({ ...clearReportTarget, chat: chatId, document: copy.id, revision: null, publication: null })}
                                    onVisualPrompt={focusReport}
                                    initialLayout={state.targetLayout}
                                    onContinue={() => focusReport('', 'ask')}
                                />
                            ) : null
                        }
                    >
                        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
                            {chooseKnowledge.dialog}
                            {search.panel}
                            {error ? (
                                <p role="alert" className="p-4 text-sm text-destructive">
                                    {error.message}
                                </p>
                            ) : null}
                            {loading || (missingProject && options.isPending) ? (
                                <DelayedLoader key={chatId} variant="skeleton" className="p-6" label={t('Loading')} />
                            ) : missingProject ? (
                                <div className="m-auto flex flex-col items-center gap-3 p-6 text-sm">
                                    <p role="alert">{p('Missing')}</p>
                                    <Button variant="outline" disabled={editingReport} onClick={() => openChat(null, null)}>
                                        {workT('New')}
                                    </Button>
                                </div>
                            ) : (
                                <AgentConversation
                                    persisted={!!session}
                                    key={`${projectId ?? ''}:${chatId}`}
                                    chatId={chatId}
                                    chats={chats.current}
                                    transportFetch={chooseKnowledge.transport}
                                    savedEffort={session?.workReasoningEffort}
                                    savedModelId={session || chatId !== newId ? workSelectionKey(session?.workModelConfigId ?? null, session?.workModelId) : undefined}
                                    initialMessages={history.data?.messages ?? []}
                                    scope={unavailable ? { connectionMode: 'none', connectionIds: [], knowledgeMode: 'none', projectId: project?.id } : scope}
                                    selection={selectedScope}
                                    project={project}
                                    sourceNames={Object.fromEntries(connections.map(connection => [connection.id, connection.name]))}
                                    documentId={project && !reportOpen ? null : state.document}
                                    reportRevision={state.revision ?? openDocument.data?.document.revision ?? null}
                                    search={search}
                                    reportTarget={target}
                                    missingTarget={Boolean(state.visualMode && !target)}
                                    onClearTarget={() => void setState(clearReportTarget)}
                                    handoffDraft={handoffDraft}
                                    onBranch={branchQuestion}
                                    onLocate={origin => locateMatch({ ...origin, title: null, kind: 'message', snippet: '' })}
                                    onBranchSent={() => setHandoffDraft(null)}
                                    onDraftChange={setDirtyDraft}
                                    blocked={!canEdit || editingReport}
                                    ready={databases.ready && options.isSuccess && !unavailable}
                                    onNeedsInput={setNeedsInput}
                                    onBusy={value => {
                                        if (activeChatId.current === chatId) setBusy(value);
                                    }}
                                    onStarted={() => void setState({ chat: chatId, newWork: null, project: projectId, ...(!useUrlScope ? scopeState(selectedScope) : {}) })}
                                    reports={reports.data?.documents ?? []}
                                    onOpenReport={(id, revision) => void navigatePanel('report', { document: id, revision })}
                                    scopePicker={
                                        <>
                                            <AgentScopePicker
                                                connections={connections}
                                                models={models}
                                                scope={scope}
                                                selection={selectedScope}
                                                project={project}
                                                databases={databases}
                                                disabled={!canEdit || editingReport || options.isPending || (Boolean(project) && busy)}
                                                onChange={value => {
                                                    if (!editingReport) void setState({ project: projectId, ...scopeState(value) });
                                                }}
                                            />
                                            {project && (selectedScope.connectionMode !== 'auto' || selectedScope.knowledgeMode !== 'auto') && (
                                                <Button
                                                    size="xs"
                                                    variant="ghost"
                                                    disabled={!canEdit || editingReport || busy}
                                                    onClick={() => void setState({ project: projectId, ...scopeState(inheritScope) })}
                                                >
                                                    {p('Reset')}
                                                </Button>
                                            )}
                                            {databases.checking && project ? (
                                                <DelayedLoader variant="inline" label={t('ScopePicker.Loading')} />
                                            ) : (
                                                unavailable && (
                                                    <p role="status" className="w-full text-xs text-destructive">
                                                        {!scope.connectionIds.length && !scope.knowledgeModelIds?.length ? p('Required') : p('CheckResources')}
                                                    </p>
                                                )
                                            )}
                                            {incompatible && !busy && (
                                                <p role="status" className="w-full text-xs text-muted-foreground">
                                                    {p('HistoryWarning')}
                                                </p>
                                            )}
                                        </>
                                    }
                                    onMessages={setLiveMessages}
                                />
                            )}
                        </main>
                    </AgentReportLayout>
                    <AgentResources
                        key={chatId}
                        activeDocumentId={state.document}
                        context={<WorkContextSummary messages={liveMessages} scope={scope} sourceNames={Object.fromEntries(connections.map(item => [item.id, item.name]))} />}
                        open={resourcesOpen}
                        detailVisible={panel === 'query' || panel === 'artifact'}
                        reports={reports.data?.documents ?? []}
                        messages={liveMessages.length ? liveMessages : (history.data?.messages ?? [])}
                        busy={busy}
                        loading={reports.isPending}
                        error={reports.error}
                        onRetry={() => void reports.refetch()}
                        onSelect={id => void navigatePanel('report', { document: id })}
                        onSelectQuery={(queryRun, querySession) => void navigatePanel('query', { queryRun, querySession })}
                        onSelectArtifact={artifact => void navigatePanel('artifact', { artifact })}
                        onBack={() => void navigatePanel('resources')}
                        onClose={() => void navigatePanel('closed')}
                        onRestoreFocus={() => resourcesButton.current?.focus()}
                    >
                        {panel === 'query' && state.queryRun && state.querySession ? (
                            <AgentQueryPreview key={`${state.queryRun}:${state.querySession}`} workId={state.queryRun} sessionId={state.querySession} />
                        ) : null}
                        {panel === 'artifact' && state.artifact ? (
                            <AgentArtifactPreview
                                key={state.artifact}
                                artifactId={state.artifact}
                                page={Math.max(0, state.resourcePage)}
                                onPageChange={resourcePage => void setState({ resourcePage })}
                            />
                        ) : null}
                    </AgentResources>
                </div>
            </Popover>
        </>
    );
    const workspace = (
        <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background text-foreground md:flex-row md:rounded-xl" data-testid="data-agent">
            <AgentSessionSidebar
                sharedWork={state.sharedWork}
                onSharedWork={sharedWork => {
                    if (dirtyDraft) setSwitchTarget({ id: null, projectId: null, sharedWork });
                    else openChat(null, null, undefined, undefined, sharedWork);
                }}
                works={visibleWorks}
                recentsPage={options.recents}
                hidden={reportOpen}
                loading={options.isPending}
                chatId={chatId}
                disabled={editingReport}
                readOnly={!canEdit}
                onCreate={id => switchChat(null, id ?? null)}
                projectId={projectId}
                busy={busy}
                onProjectAction={setProjectDialog}
                onLocate={locateMatch}
                actions={actions}
                onSelect={id => switchChat(id, options.data?.sessions.find(item => item.id === id)?.projectId ?? null)}
            />
            <WorkSurface reference={state.sharedWork} onClose={() => openChat(null, null)}>
                {regularWork}
            </WorkSurface>
            <WorkActionDialog actions={actions} disabled={!canEdit || editingReport} discardsDraft={dirtyDraft && actions.target?.work.id === chatId} />
            <AlertDialog
                open={Boolean(switchTarget)}
                onOpenChange={open => {
                    if (!open) setSwitchTarget(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{p('DraftTitle')}</AlertDialogTitle>
                        <AlertDialogDescription>{p('DiscardDraft')}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <Button variant="outline" onClick={() => setSwitchTarget(null)}>
                            {workT('Cancel')}
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={() => {
                                if (switchTarget?.prompt) focusReport(switchTarget.prompt.visualId, switchTarget.prompt.mode, true, switchTarget.prompt.layout, true);
                                else if (switchTarget) openChat(switchTarget.id, switchTarget.projectId, switchTarget.locate, switchTarget.branch, switchTarget.sharedWork);
                                setSwitchTarget(null);
                            }}
                        >
                            {p('Discard')}
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
            {projectDialog && (
                <WorkProjectDialog
                    target={projectDialog}
                    discardsDraft={dirtyDraft && projectDialog.project?.id === projectId}
                    organization={organization}
                    connections={options.data?.connections ?? emptyConnections}
                    models={options.data?.models ?? []}
                    disabled={!canEdit || editingReport}
                    onClose={() => setProjectDialog(null)}
                    onSuccess={result => {
                        if (projectDialog.action === 'create' && result) switchChat(null, result.id);
                        if (projectDialog.action === 'delete' && (projectDialog.project.id === state.project || projectDialog.project.id === projectId))
                            openChat(session ? chatId : null, null);
                        setProjectDialog(null);
                    }}
                />
            )}
            {sharing && currentWork ? <WorkShareDialog key={chatId} work={currentWork} onClose={() => setSharing(false)} /> : null}
        </div>
    );
    return (
        <WorkSqlContext.Provider
            value={{
                chatId,
                disabled: !canEdit || editingReport || busy || !!handoffDraft?.sqlHandoffId,
                attach: preview => {
                    if (activeChatId.current !== preview.chatId) return;
                    setHandoffDraft({ sqlHandoffId: preview.handoffId, text: '', files: [] });
                    if (resourcesOpen) void navigatePanel('closed');
                    setMobilePanel('chat');
                },
                remove: () => setHandoffDraft(null),
            }}
        >
            {workspace}
        </WorkSqlContext.Provider>
    );
}

function resetsProjectContext(message?: UIMessage) {
    return (message?.metadata as { projectContextReset?: boolean } | undefined)?.projectContextReset === true;
}

function useWorkReadReceipt(organization: string, sessionId: string, requestId: string | undefined, displayed: boolean) {
    const client = useQueryClient();
    const { mutate, variables, isPending } = useMutation({
        mutationFn: (receipt: { sessionId: string; requestId: string }) => workRequest('/api/data-agent/read', receipt),
        retry: 1,
        onSuccess: (_, receipt) => {
            updateWorkPages(client, organization, data => {
                if (!data.works) return data;
                return {
                    ...data,
                    works: data.works.map(item => (item.id === receipt.sessionId && item.unreadRequestId === receipt.requestId ? { ...item, unreadRequestId: undefined } : item)),
                };
            });
        },
    });
    useEffect(() => {
        if (!requestId || !displayed) return;
        let submitted = false;
        const read = () => {
            if (submitted || document.visibilityState !== 'visible' || !document.hasFocus()) return;
            submitted = true;
            mutate(
                { sessionId, requestId },
                {
                    onError: () => {
                        submitted = false;
                    },
                },
            );
        };
        read();
        window.addEventListener('focus', read);
        document.addEventListener('visibilitychange', read);
        return () => {
            window.removeEventListener('focus', read);
            document.removeEventListener('visibilitychange', read);
        };
    }, [displayed, sessionId, requestId, mutate]);
    return isPending && variables.sessionId === sessionId && variables.requestId === requestId;
}

function AgentConversation({
    persisted,
    chatId,
    chats,
    transportFetch,
    savedEffort,
    savedModelId,
    initialMessages,
    scope,
    selection,
    project,
    documentId,
    reportRevision,
    search,
    reportTarget,
    missingTarget,
    onClearTarget,
    handoffDraft,
    onBranch,
    onBranchSent,
    onLocate,
    onDraftChange,
    blocked,
    ready: scopeReady,
    scopePicker,
    sourceNames,
    onMessages,
    onNeedsInput,
    onBusy,
    onStarted,
    reports,
    onOpenReport,
}: {
    chatId: string;
    chats: Map<string, Chat<UIMessage>>;
    transportFetch: typeof fetch;
    persisted: boolean;
    savedModelId?: string | null;
    savedEffort?: WorkReasoningEffort | null;
    initialMessages: UIMessage[];
    scope: AnalysisScope;
    selection: AnalysisScope;
    project?: WorkProject;
    documentId: string | null;
    reportRevision: number | null;
    search: Pick<ReturnType<typeof useWorkMessageSearch>, 'match' | 'selected'>;
    reportTarget: ReportTarget | null;
    missingTarget: boolean;
    onClearTarget: () => void;
    handoffDraft: ChatSubmission | null;
    onBranch: (message: UIMessage) => void;
    onBranchSent: () => void;
    onLocate: (origin: WorkBranchSource) => void;
    onDraftChange: (dirty: boolean) => void;
    blocked: boolean;
    ready: boolean;
    scopePicker: ReactNode;
    sourceNames: Record<string, string>;
    onMessages: (messages: UIMessage[]) => void;
    onNeedsInput: (value: AgentWorkSummary['needsInput']) => void;
    onBusy: (busy: boolean) => void;
    onStarted: () => void;
    reports: WorkDocumentSummary[];
    onOpenReport: (id: string, revision?: number) => void;
}) {
    const t = useTranslations('WorkDocuments');
    const chatT = useTranslations('Chatbot');
    const access = useCurrentOrganizationAccess();
    const permissions = access.isError ? undefined : access.data?.permissions;
    const queueEnabled = useWorkReportStage('P2');
    const reportEditing = useWorkReportStage('P1');
    const [answerSource, setAnswerSource] = useState<{ id: string; preview: string } | null>(null);
    const client = useQueryClient();
    const organizationId = useOrganizationId();
    const { organization } = useParams<{ organization: string }>();
    const { data: viewer } = authClient.useSession();
    const catalog = useQuery({
        queryKey: ['work-models', organization, viewer?.user.id],
        queryFn: () => workRequest<WorkModelCatalog>('/api/data-agent?view=ai-models'),
        enabled: Boolean(viewer?.user.id),
    });
    const modelOptions = catalog.data?.aiModelOptions ?? [];
    const selectedKey = (value: string | null) => {
        if (!value) return null;
        const legacy = modelOptions.find(option => option.id === value && option.baseModel === option.modelId);
        return legacy ? workSelectionKey(legacy.id, legacy.modelId) : value;
    };
    const preferenceKey = catalog.data ? `work-model:${catalog.data.organizationId}:${catalog.data.userId}` : null;
    const sessionCreated = useRef(false);
    const [draftEffort, setDraftEffort] = useState<WorkReasoningEffort | null>(null);
    const [chosenModel, setChosenModel] = useState<string | null | undefined>();
    let preferredModel: string | null = null;
    if (preferenceKey && savedModelId === undefined && chosenModel === undefined) {
        try {
            const remembered = selectedKey(localStorage.getItem(preferenceKey));
            if (modelOptions.some(option => workSelectionKey(option.id, option.modelId) === remembered)) preferredModel = remembered;
        } catch {
            /* Storage can be unavailable in a private browsing session. */
        }
    }
    const modelId = selectedKey(savedModelId !== undefined ? savedModelId : chosenModel !== undefined ? chosenModel : preferredModel);
    const effectiveModel = modelId ?? catalog.data?.defaultModelKey;
    const usableModels = modelOptions.filter(option => !option.unavailable && option.supportsTools !== false);
    const activeModel = usableModels.find(option => workSelectionKey(option.id, option.modelId) === effectiveModel);
    const requestedEffort = savedModelId === undefined ? draftEffort : savedEffort;
    const effort = requestedEffort && activeModel?.reasoningLevels?.includes(requestedEffort) ? requestedEffort : null;
    const missingDefault = !effectiveModel && catalog.data?.defaultModelKey === null && !catalog.data.defaultModelLabel && usableModels.length > 0;
    const unavailable = catalog.isSuccess && (missingDefault || Boolean(effectiveModel && !activeModel));
    const canSwitch = usableModels.some(option => option !== activeModel) || Boolean(modelId && !catalog.data?.defaultModelKey && catalog.data?.defaultModelLabel);
    const { confirm, needsSetup, handleError, clearSetup, canManage, consentRequired } = useAiAvailability('work');
    const source = workModelSource(modelId ? activeModel?.id : null);
    const confirmModel = useCallback(() => confirm({ source }), [confirm, source]);
    const [pendingEffort, setPendingEffort] = useState<WorkReasoningEffort | null>();
    const saveModel = useMutation({
        // Consecutive slider commits must reach the session in the order they were made.
        scope: { id: JSON.stringify(['work-model', organizationId, chatId]) },
        mutationFn: async ({ configId, level }: { configId: string | null; level: WorkReasoningEffort | null }) => {
            const fields = { ...workSelectionFields(configId), workReasoningEffort: level };
            if (savedModelId !== undefined || sessionCreated.current) await workRequest(`/api/chat/session/${encodeURIComponent(chatId)}`, fields);
            if (preferenceKey && configId !== modelId) {
                try {
                    if (configId) localStorage.setItem(preferenceKey, configId);
                    else localStorage.removeItem(preferenceKey);
                } catch {
                    /* The selection is still valid in this conversation. */
                }
            }
            return { configId, fields };
        },
        onSuccess: ({ configId, fields }) => {
            setDraftEffort(fields.workReasoningEffort);
            clearError();
            clearSetup();
            setChosenModel(configId);
            updateWorkPages(client, organization, data => {
                if (!('sessions' in data)) return data;
                return { ...data, sessions: data.sessions.map(row => (row.id === chatId ? { ...row, ...fields } : row)) };
            });
        },
        onError: () => {
            void catalog.refetch();
        },
    });
    // The session query can render one tick after the mutation settles. Keep the
    // latest choice visible until the session has caught up, or roll back on failure.
    useEffect(() => {
        if (!saveModel.isPending && (saveModel.isError || pendingEffort === effort)) setPendingEffort(undefined);
    }, [effort, pendingEffort, saveModel.isPending, saveModel.isError]);
    const ready = scopeReady && catalog.isSuccess && !unavailable && !saveModel.isPending;
    const [text, setText] = useState('');
    const sendLock = useRef(false);
    const [turnPending, setTurnPending] = useState(false);
    const acceptSubmission = useRef<((accepted: boolean) => void) | null>(null);
    const { handle: chooseDatabase, dialog: databaseDialog, pending: databasePending } = useResumeDatabase();
    if (!chats.has(chatId)) {
        chats.set(
            chatId,
            new Chat({
                id: chatId,
                messages: initialMessages,
                onData: part => receiveMemoryFeedback(client, part),
                transport: createChatTransport(transportFetch),
                onFinish: event => {
                    const chat = chats.get(chatId);
                    if (chat)
                        void reconcileFinish(
                            event,
                            update => {
                                chat.messages = update(chat.messages);
                            },
                            () => apiFetchSessionDetail(chatId),
                        );
                    void client.invalidateQueries({ queryKey: ['data-agent', organization] });
                    void client.invalidateQueries({ queryKey: ['agent-resource-run', organization] });
                    void client.invalidateQueries({ queryKey: ['agent-history', organization, chatId] });
                    void client.invalidateQueries({ queryKey: ['work-documents', organization] });
                    void client.invalidateQueries({ queryKey: ['work-document', organization] });
                },
            }),
        );
    }
    const { messages, sendMessage, status, error, stop, setMessages, clearError } = useChat({ chat: chats.get(chatId)! });
    useEffect(() => {
        if (initialMessages.length && status === 'ready') setMessages(previous => syncHistory(previous, initialMessages));
    }, [initialMessages, setMessages, status]);
    const [pendingSql, setPendingSql] = useState<PendingSqlHandoff | null>(null);
    const sqlChanges = useSqlHandoffHistory(messages, chatId, viewer?.user.id, project, pendingSql);
    useEffect(() => {
        const latest = messages.at(-1);
        if (status === 'streaming' && latest?.role === 'assistant' && latest.parts.some(part => part.type === 'text' && part.text.length > 0)) {
            acceptSubmission.current?.(true);
            acceptSubmission.current = null;
            setPendingSql(null);
        }
    }, [messages, status]);
    const busy = status === 'submitted' || status === 'streaming';
    const candidatesFor = useMessageCandidates(messages, busy, scope.knowledgeMode === 'none' || scope.connectionMode === 'none' ? 'preferences' : true);
    useEffect(() => {
        onBusy(busy);
    }, [busy, onBusy]);
    const { message: aiMessage } = useGuestAi();
    const submitConfirmed = useCallback(
        async (message: ChatSubmission, resumeMessageId?: string, restartDatabase?: RestartDatabase) => {
            if (busy || blocked || !ready || sendLock.current) return false;
            sendLock.current = true;
            setTurnPending(true);
            onBusy(true);
            try {
                const metadata = {
                    references: message.references?.length
                        ? message.references
                        : !message.retryWriteRequestId && !message.candidateChoice && documentId && reportRevision && !message.sourceMessageId && !message.regenerateMessageId
                          ? [{ kind: 'report' as const, id: documentId, title: reports.find(item => item.id === documentId)?.title ?? 'Report', revision: reportRevision }]
                          : [],
                    mentionSpans: message.mentionSpans,
                    outputIntent: message.outputIntent ?? 'answer',
                    sourceMessageId: message.sourceMessageId,
                    branchFrom: message.branchFrom,
                    sqlHandoffId: message.sqlHandoffId,
                };
                onStarted();
                const accepted = new Promise<boolean>(resolve => {
                    acceptSubmission.current = resolve;
                });
                const messageId = message.id ?? crypto.randomUUID();
                if (message.sqlHandoffId && viewer?.user.id) {
                    const preview = client.getQueryData<SqlHandoffPreview>(['sql-handoff', organizationId, chatId, message.sqlHandoffId]);
                    if (preview && preview.projectId === (project?.id ?? null)) setPendingSql({ messageId, userId: viewer.user.id, preview });
                }
                let rejected = false;
                void sendMessage(
                    {
                        id: messageId,
                        messageId: message.id && messages.some(item => item.id === message.id) ? message.id : undefined,
                        role: 'user',
                        parts: [{ type: 'text', text: message.text }, ...message.files],
                        metadata,
                    },
                    {
                        headers: { 'x-dory-organization-id': organizationId },
                        body: {
                            chatId,
                            candidateChoice: message.candidateChoice,
                            queued: message.queued,
                            regenerateMessageId: message.regenerateMessageId,
                            analysisScope: selection,
                            writeChoice: message.writeChoice,
                            retryWriteRequestId: message.retryWriteRequestId,
                            projectId: project?.id ?? null,
                            projectRevision: project?.revision,
                            documentId: message.retryWriteRequestId
                                ? undefined
                                : message.sourceMessageId || message.regenerateMessageId || message.candidateChoice
                                  ? null
                                  : documentId,
                            ...workSelectionFields(modelId),
                            workReasoningEffort: effort,
                            resumeMessageId,
                            restartDatabase,
                            ...metadata,
                        },
                    },
                )
                    .catch(() => {
                        rejected = true;
                    })
                    .finally(async () => {
                        const failure = chats.get(chatId)?.error;
                        let sent = !failure && !rejected;
                        if (!sent && message.candidateChoice && acceptSubmission.current) {
                            setMessages(previous => discardRejectedChatTurn(previous, messageId));
                        }
                        if (!sent && message.sqlHandoffId && acceptSubmission.current) {
                            sent = await isHandoffBound(client, organizationId, chatId, messageId, message.sqlHandoffId).catch(() => false);
                            if (!sent) setMessages(previous => discardRejectedChatTurn(previous, messageId));
                        }
                        setPendingSql(null);
                        if (failure) void client.invalidateQueries({ queryKey: ['data-agent', organization] });
                        if (failure && (failure.message === knowledgeCancelled || chooseDatabase(failure, resumeMessageId))) {
                            setMessages(previous => discardRejectedChatTurn(previous, messageId));
                            clearError();
                        }
                        const consentError = isAiConsentError(failure);
                        if (failure && (consentError || isAiSetupError(failure))) {
                            // A retired selection does not imply that the workspace has no default model.
                            if ((consentError || !canSwitch) && handleError(failure)) clearError();
                            if (!message.sqlHandoffId) setMessages(previous => discardRejectedChatTurn(previous, messageId));
                            if (!consentError) void client.invalidateQueries({ queryKey: ['work-models', organization] });
                        }
                        if (sent) sessionCreated.current = true;
                        acceptSubmission.current?.(sent);
                        acceptSubmission.current = null;
                        sendLock.current = false;
                        setTurnPending(false);
                        onBusy(false);
                    });
                return accepted;
            } catch (error) {
                setPendingSql(null);
                sendLock.current = false;
                setTurnPending(false);
                onBusy(false);
                throw error;
            }
        },
        [
            canSwitch,
            chooseDatabase,
            clearError,
            handleError,
            busy,
            blocked,
            ready,
            selection,
            project,
            sendMessage,
            chatId,
            documentId,
            reportRevision,
            reports,
            onBusy,
            onStarted,
            messages,
            modelId,
            effort,
            chats,
            client,
            organization,
            organizationId,
            viewer?.user.id,
            setMessages,
        ],
    );
    const submit = useCallback(
        async (message: ChatSubmission, resumeMessageId?: string, restartDatabase?: RestartDatabase) => {
            if (busy || blocked || !ready || sendLock.current || !(await confirmModel())) return false;
            return submitConfirmed(message, resumeMessageId, restartDatabase);
        },
        [busy, blocked, ready, confirmModel, submitConfirmed],
    );
    const displayError = error ?? saveModel.error ?? catalog.error;
    const modelProblem = unavailable || needsSetup || isAiSetupError(displayError);
    const runIds = [
        ...new Set(
            messages.flatMap(message => {
                const metadata = message.metadata as { agentRunId?: string } | undefined;
                return metadata?.agentRunId ? [metadata.agentRunId] : [];
            }),
        ),
    ];
    // Preview the turn during availability checks and uploads without adding it to SDK history.
    const [preparing, setPreparing] = useState<ChatSubmission | null>(null);
    const writes = useWorkWrites(chatId, scope, busy, messages, true, sourceNames);
    useEffect(() => {
        onMessages(writes.messages);
    }, [writes.messages, onMessages]);
    const visibleMessages: UIMessage[] =
        preparing?.id && !writes.messages.some(message => message.id === preparing.id)
            ? [...writes.messages, { id: preparing.id, role: 'user', parts: [{ type: 'text', text: preparing.text }], metadata: preparing }]
            : writes.messages;
    const latest = messages.at(-1);
    const review = useCandidateReview(latest, scope, busy);
    const waitingForInsight = (message: UIMessage) => (message.metadata as ChatMetadata | undefined)?.candidateReview?.waiting;
    const waiting = !!(review.pending && review.candidate && latest && waitingForInsight(latest));
    useEffect(() => {
        onNeedsInput(databasePending ? 'database' : waiting ? 'definition' : undefined);
        return () => onNeedsInput(undefined);
    }, [databasePending, waiting, onNeedsInput]);
    const completion = latest && getChatCompletion(latest);
    const turns = useWorkTurn(organizationId, chatId, busy, messages, setMessages);
    const accessKey = JSON.stringify([permissions, access.data?.sourceScope]);
    const queueContext = JSON.stringify([organizationId, viewer?.user.id, chatId, scope, documentId, reportRevision, effectiveModel, effort, writes.composer.choice, accessKey]);
    const verifyQueuedAccess = async () => {
        const latest = await access.refetch({ cancelRefetch: false });
        if (latest.isError || !latest.data?.permissions.work?.write || latest.data.userId !== viewer?.user.id) return false;
        if (JSON.stringify([latest.data.permissions, latest.data.sourceScope]) !== accessKey) return false;
        return writes.verifyQueue();
    };
    const queueBlocked =
        !queueEnabled ||
        !permissions?.work?.write ||
        turns.external ||
        !!turns.turn?.approval ||
        blocked ||
        !ready ||
        !!preparing ||
        !!reportTarget ||
        missingTarget ||
        !!answerSource ||
        (!busy && turnPending);
    // Consent and approval checks are async. A navigation, changed scope or new turn invalidates the pending dispatch.
    const currentDispatch = useRef<string | null>(null);
    useEffect(() => {
        currentDispatch.current = queueBlocked || busy ? null : queueContext;
        return () => {
            currentDispatch.current = null;
        };
    }, [queueBlocked, busy, queueContext]);
    const queue = useWorkQueue({
        organizationId,
        sessionId: chatId,
        saved: persisted || !!turns.turn,
        storageKey: viewer?.user.id ? JSON.stringify(['work-queue', organizationId, viewer.user.id, chatId]) : null,
        context: queueContext,
        busy,
        blocked: queueBlocked,
        waiting: writes.queueBlocked || review.pending,
        needReview: Boolean(writes.hasPending || turns.turn?.approval || turns.turn?.status === 'unknown'),
        readOnly: writes.composer.choice.mode === 'read' && readOnlyPrompt(messages.findLast(item => item.role === 'user')),
        verify: verifyQueuedAccess,
        failed: Boolean(
            error ||
            (turns.turn && ['clarification', 'partial', 'failed', 'stopped'].includes(turns.turn.status)) ||
            (completion && completion.status !== 'completed') ||
            completion?.report?.pendingReview ||
            (latest?.metadata as ChatMetadata | undefined)?.reportSave?.status === 'pending_review',
        ),
        turn: turns.turn,
        steer: turns.steer,
        steerable: turns.steerable,
        submit: async item => {
            // A restored item already present in persisted history was accepted. Do not replay it.
            const prior = await turns.inspect(item.id);
            if (prior === 'accepted' || messages.some(message => message.id === item.id)) return true;
            if (prior === 'wait') return false;
            if (!(await confirmModel()) || currentDispatch.current !== queueContext || !(await verifyQueuedAccess()) || currentDispatch.current !== queueContext) return false;
            return submitConfirmed({ ...item, queued: true, files: [], writeChoice: writes.composer.choice });
        },
    });
    const questionActions = (message: UIMessage) => {
        if (message.role !== 'assistant') return {};
        const prompt = originalQuestion(messages, message.id);
        if (!prompt) return {};
        const draft = queueBlocked || writes.queueBlocked || busy || queue.hasDrafts || handoffDraft || waitingForInsight(message) ? null : regenerationDraft(messages, message.id);
        return {
            onOriginal: () => onLocate({ sessionId: chatId, messageId: prompt.id }),
            onRegenerate: draft ? () => void submit(draft) : undefined,
        };
    };
    const empty = !visibleMessages.length && !writes.unmatchedCards;
    return (
        <div className={`flex min-h-0 flex-1 flex-col p-4 ${empty ? 'justify-center overflow-y-auto' : ''}`}>
            {databaseDialog(messages, (id, choice, question) => void submit({ text: question || t('ContinueUnfinished'), files: [] }, id, choice))}
            {empty ? (
                <div className="mx-auto mb-8 flex w-full max-w-2xl flex-col items-center gap-8">
                    <div className="flex flex-col items-center gap-2 text-center">
                        <div className="flex items-center gap-2">
                            {project ? <Folder className="size-6 shrink-0 text-primary" /> : <Sparkles className="size-6 shrink-0 text-primary" />}
                            <h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">{project?.name ?? chatT('Welcome.Heading')}</h1>
                        </div>
                        <p className="text-sm text-muted-foreground">
                            {project ? t('Projects.Summary', { sources: project.connectionIds.length, knowledge: project.knowledgeModelIds.length }) : t('AgentDescription')}
                        </p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2">
                        {['AnomalyPrompt', 'ComparePrompt', 'ReportPrompt'].map(key => (
                            <Suggestion key={key} suggestion={t(key)} onClick={setText} disabled={blocked || busy} />
                        ))}
                    </div>
                </div>
            ) : (
                <Conversation className="min-h-0 flex-1">
                    <ConversationContent className="mx-auto w-full max-w-5xl gap-2 px-2 pb-6 pt-2 lg:px-4 lg:pt-4">
                        {chatMessageRows(visibleMessages, busy || Boolean(preparing)).map(({ key, message, thread, tools }, index) => (
                            <div
                                key={key}
                                data-work-message={message.id}
                                ref={message.id === search.match ? search.selected : null}
                                className={message.id === search.match ? 'rounded-lg bg-accent/40 ring-2 ring-ring/60' : undefined}
                            >
                                {message.role === 'user' &&
                                    (resetsProjectContext(message) || (messages[index + 1]?.role === 'assistant' && resetsProjectContext(messages[index + 1]))) && (
                                        <div
                                            role="separator"
                                            className="my-3 flex items-center gap-3 text-center text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
                                        >
                                            {t('Projects.HistoryReset')}
                                        </div>
                                    )}
                                <WorkSqlMessage.Provider value={message.id}>
                                    <MessageRenderer
                                        candidates={candidatesFor(message.id).filter(candidate => message.id !== latest?.id || candidate.id !== review.candidate?.id)}
                                        approval={writes.approvalFor(message.id)}
                                        tools={tools}
                                        sessionId={chatId}
                                        memoryConnections={
                                            scope.knowledgeMode === 'none' || scope.connectionMode === 'none'
                                                ? null
                                                : scope.connectionMode === 'auto'
                                                  ? undefined
                                                  : scope.connectionIds
                                        }
                                        onChartUpdated={(toolCallId, entry) =>
                                            setMessages(previous =>
                                                previous.map(item =>
                                                    item.id === message.id
                                                        ? {
                                                              ...item,
                                                              metadata: {
                                                                  ...(item.metadata as Record<string, unknown> | undefined),
                                                                  chartOverrides: {
                                                                      ...((item.metadata as { chartOverrides?: Record<string, unknown> } | undefined)?.chartOverrides ?? {}),
                                                                      [toolCallId]: entry,
                                                                  },
                                                              },
                                                          }
                                                        : item,
                                                ),
                                            )
                                        }
                                        message={message}
                                        userAttachment={sqlChanges.has(message.id) ? <SqlHandoffHistoryCard key="sql-handoff" card={sqlChanges.get(message.id)} /> : null}
                                        messageIndex={index}
                                        reports={reports}
                                        messages={thread}
                                        status={preparing ? 'submitted' : status}
                                        showRunLinks={false}
                                        onSelectSuggestion={value => setText(previous => (previous ? previous + '\n' + value : value))}
                                        suggestionsDisabled={Boolean(preparing) || busy || blocked || !ready || !!reportTarget || missingTarget || !!answerSource}
                                        onOpenReport={onOpenReport}
                                        onContinue={
                                            reportTarget || missingTarget || answerSource || waitingForInsight(message)
                                                ? undefined
                                                : messageId => void submit({ text: t('ContinueUnfinished'), files: [] }, messageId)
                                        }
                                        onCopySql={sql => navigator.clipboard.writeText(sql)}
                                    />
                                </WorkSqlMessage.Provider>
                                {review.active && message.id === latest?.id && (
                                    <CandidateReview
                                        review={review}
                                        responseId={message.id}
                                        disabled={
                                            blocked ||
                                            busy ||
                                            !ready ||
                                            !!preparing ||
                                            turnPending ||
                                            turns.external ||
                                            !!turns.turn?.approval ||
                                            !!writes.hasPending ||
                                            !!reportTarget ||
                                            missingTarget ||
                                            !!answerSource
                                        }
                                        submit={submit}
                                    />
                                )}
                                {queueEnabled && index < messages.length && (
                                    <WorkTurnActions
                                        {...questionActions(message)}
                                        message={message}
                                        disabled={blocked || busy || !!preparing || turns.external}
                                        onBranch={onBranch}
                                        onLocate={onLocate}
                                        latest={index === messages.length - 1}
                                        onSuggestion={value => setText(previous => (previous ? previous + '\n' + value : value))}
                                    />
                                )}
                                {message.role === 'assistant' && !waitingForInsight(message) && index < messages.length && (!busy || index < messages.length - 1) && (
                                    <MessageProposal message={message} previous={messages[index - 1]} chatId={chatId} />
                                )}
                                {index < messages.length && !waitingForInsight(message) && (
                                    <AgentMessageReports
                                        message={message}
                                        messages={messages}
                                        reports={reports}
                                        busy={busy}
                                        onOpen={onOpenReport}
                                        onCreateFromAnswer={
                                            reportEditing &&
                                            permissions?.report?.write &&
                                            !blocked &&
                                            !busy &&
                                            !turnPending &&
                                            !preparing &&
                                            !reportTarget &&
                                            !missingTarget &&
                                            !handoffDraft?.sqlHandoffId
                                                ? setAnswerSource
                                                : undefined
                                        }
                                    />
                                )}
                            </div>
                        ))}
                        {writes.unmatchedCards}
                    </ConversationContent>
                    <ConversationScrollButton aria-label={t('LatestMessages')} />
                </Conversation>
            )}
            <div key="composer" className={`mx-auto w-full shrink-0 ${empty ? 'max-w-2xl' : 'mt-4 max-w-5xl'}`}>
                {consentRequired || (modelProblem && !canSwitch) ? (
                    <AiSetupNotice canManage={canManage} consentRequired={consentRequired} />
                ) : modelProblem || displayError ? (
                    <p role="alert" className="mb-3 text-sm text-destructive [overflow-wrap:anywhere]">
                        {modelProblem ? t('ModelUnavailable') : aiMessage(aiErrorMessage(displayError)) || chatT('Errors.SendFailed')}
                    </p>
                ) : null}
                <div className="mb-2 flex flex-wrap items-center gap-1">{scopePicker}</div>
                {turns.banner}
                {queue.queuePanel}
                <AgentComposer
                    writes={writes.composer}
                    answerSource={answerSource}
                    onClearSource={() => setAnswerSource(null)}
                    reportTarget={reportTarget}
                    missingTarget={missingTarget}
                    onClearTarget={onClearTarget}
                    restoreDraft={handoffDraft}
                    onBranchSent={onBranchSent}
                    onDraftChange={onDraftChange}
                    text={text}
                    onTextChange={setText}
                    onPreparing={setPreparing}
                    onBeforeSubmit={confirmModel}
                    onSubmit={submitConfirmed}
                    onQueue={queueEnabled ? queue.enqueue : undefined}
                    onStop={() => {
                        queue.pause();
                        void stop();
                    }}
                    scope={scope}
                    sourceNames={sourceNames}
                    chatId={chatId}
                    runIds={runIds}
                    busy={busy}
                    disabled={blocked || turns.external}
                    ready={ready}
                    toolbar={locked => (
                        <WorkModelSelector
                            catalog={catalog.data}
                            value={modelId}
                            effort={pendingEffort === undefined ? effort : pendingEffort}
                            onEffortChange={level => {
                                setPendingEffort(level);
                                saveModel.mutate({ configId: modelId, level });
                            }}
                            disabled={busy || locked || (saveModel.isPending && saveModel.variables.configId !== modelId) || !catalog.isSuccess}
                            onOpen={() => void catalog.refetch()}
                            onChange={value => {
                                if (value !== modelId) {
                                    setPendingEffort(undefined);
                                    saveModel.mutate({ configId: value, level: null });
                                }
                            }}
                        />
                    )}
                />
            </div>
        </div>
    );
}

function MessageProposal({ message, previous, chatId }: { message: UIMessage; previous?: UIMessage; chatId: string }) {
    if (previous?.role !== 'user') return null;
    const replyTo = (message.metadata as { userMessageId?: unknown } | undefined)?.userMessageId;
    if (replyTo && replyTo !== previous.id) return null;
    const handoffId = (previous.metadata as { sqlHandoffId?: unknown } | undefined)?.sqlHandoffId;
    return typeof handoffId === 'string' ? <KnowledgeProposalCard messageId={previous.id} chatId={chatId} handoffId={handoffId} /> : null;
}

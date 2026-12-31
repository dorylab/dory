'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { Sheet, SheetContent, SheetTitle } from '@/registry/new-york-v4/ui/sheet';
import { activeDatabaseAtom, activeSchemaAtom, currentConnectionAtom } from '@/shared/stores/app.store';
import { useChat } from '@ai-sdk/react';
import type { UIMessage } from 'ai';
import { useAtom, useAtomValue } from 'jotai';
import { useTranslations } from 'next-intl';
import { parseAsInteger, parseAsString, useQueryState } from 'nuqs';
import posthog from 'posthog-js';
import { toast } from 'sonner';
import type { StickToBottomContext } from 'use-stick-to-bottom';

import type { ChatSubmission } from '@/lib/chat-context/types';
import { discardRejectedChatTurn } from '@/lib/ai/chat-response-state';
import { isAiConsentError, isAiSetupError } from '@/lib/ai/errors';
import { useAiAvailability } from '@/lib/client/ai-availability';
import { AiSetupNotice } from '@/components/ai-setup-notice';
import { AssistantFallbackCard } from '@/components/@dory/ui/ai/assistant-fallback';
import type { SqlResultManualExecutionMode } from '@/components/@dory/ui/ai/sql-result/type';
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ai-elements/conversation';
import { PromptInput, PromptInputBody, PromptInputFooter, PromptInputSubmit, PromptInputTextarea } from '@/components/ai-elements/prompt-input';
import { AgentComposer } from '@/components/work-documents/agent-composer';
import { useWorkWrites } from '@/components/work-documents/write-permissions';
import { AgentMessageReports, useChatReports } from '@/components/work-documents/agent-message-reports';
import { WorkReport, type WorkReportHandle } from '@/components/work-documents/work-report';
import { getSidebarConfig } from '../../../components/sql-console-sidebar/sidebar-config';
import { DatabaseSchemaSelect } from '../components/database-schema-select';

import { CopilotActionExecutor } from '../copilot/action-bridge';
import type { CopilotEnvelopeV1 } from '../copilot/types/copilot-envelope';
import { createChatTransport, reconcileFinish, syncHistory } from '@/lib/chat-context/transport';
import { useResumeDatabase, type RestartDatabase } from '@/components/work-documents/resume-database';
import { apiFetchSessionDetail, apiGetOrCreateCopilotSession } from '../core/api';
import { useMessageCandidates } from '@/components/knowledge/candidate-client';
import { receiveMemoryFeedback } from '@/components/knowledge/memory-feedback';
import { useQueryClient } from '@tanstack/react-query';
import MessageRenderer, { chatMessageRows } from './message-render';

type ChatBotCompProps = {
    sessionId?: string | null;
    initialMessages: UIMessage[];
    historyReady: boolean;
    onConversationActivity?: () => void;
    onSessionCreated?: (sessionId: string) => void;
    initialPrompt?: ChatSubmission | null;
    onInitialPromptConsumed?: () => void;

    mode?: 'global' | 'copilot';
    copilotEnvelope?: CopilotEnvelopeV1 | null;
    onExecuteAction?: CopilotActionExecutor;
};

const ChatBotComp = ({
    sessionId,
    initialMessages,
    historyReady,
    onConversationActivity,
    onSessionCreated,
    initialPrompt = null,
    onInitialPromptConsumed,
    mode = 'global',
    copilotEnvelope = null,
    onExecuteAction,
}: ChatBotCompProps) => {
    const router = useRouter();
    const params = useParams<{ organization: string; connectionId: string }>();
    const t = useTranslations('Chatbot');

    const [input, setInput] = useState('');
    const [failedInitialDraft, setFailedInitialDraft] = useState<ChatSubmission | null>(null);
    const [webSearch] = useState(false);
    const restoredSessionRef = useRef<string | null>(null);
    const scrollPositionsRef = useRef<Map<string, number>>(new Map());
    const stickToBottomContextRef = useRef<StickToBottomContext | null>(null);

    const [activeDatabase] = useAtom(activeDatabaseAtom);
    const activeSchema = useAtomValue(activeSchemaAtom);
    const currentConnection = useAtomValue(currentConnectionAtom);
    const sidebarConfig = useMemo(() => getSidebarConfig(currentConnection?.connection?.type), [currentConnection?.connection?.type]);

    const [knowledgeMode] = useQueryState('knowledgeMode');
    const [reportId, setReportId] = useQueryState('report', parseAsString);
    const [, setReportRevision] = useQueryState('revision', parseAsInteger);
    const [editingReport, setEditingReport] = useState(false);
    const reportRef = useRef<WorkReportHandle>(null);
    const sendFailed = useRef(false);
    const pendingMessageId = useRef<string | null>(null);

    const [selectedTable, setSelectedTable] = useState<string>('');

    const tabId = mode === 'copilot' ? (copilotEnvelope?.meta?.tabId ?? 'unknown') : null;
    const chatStateId = mode === 'copilot' ? `copilot:${tabId}` : (sessionId ?? 'global');

    const { confirm: confirmAi, needsSetup, handleError, canManage, consentRequired } = useAiAvailability();
    const cache = useQueryClient();
    const pendingResume = useRef<string | undefined>(undefined);
    const { handle: chooseDatabase, dialog: databaseDialog } = useResumeDatabase();
    const { messages, sendMessage, status, error, setMessages, stop, clearError } = useChat({
        transport: createChatTransport(),
        messages: initialMessages,
        onFinish: event => {
            if (sessionId) void reconcileFinish(event, setMessages, () => apiFetchSessionDetail(sessionId));
        },
        onData: part => receiveMemoryFeedback(cache, part),
        id: chatStateId,
        onError: cause => {
            sendFailed.current = true;
            const id = pendingMessageId.current;
            if (id && chooseDatabase(cause, pendingResume.current)) {
                setMessages(previous => discardRejectedChatTurn(previous, id));
                queueMicrotask(clearError);
                return;
            }
            if (handleError(cause) && id) setMessages(previous => discardRejectedChatTurn(previous, id));
        },
    });

    const busy = status === 'submitted' || status === 'streaming';
    const candidatesFor = useMessageCandidates(messages, busy, knowledgeMode !== 'none');
    const reports = useChatReports(params.organization, sessionId ?? null, busy);
    const activityRef = useRef(false);
    const submitInFlightRef = useRef(false);
    useEffect(() => {
        if (historyReady && !busy && initialMessages.length) setMessages(previous => syncHistory(previous, initialMessages));
    }, [historyReady, initialMessages, setMessages, busy]);

    useEffect(() => {
        if (status === 'submitted' || status === 'streaming') {
            activityRef.current = true;
        } else if (status === 'ready' && activityRef.current) {
            activityRef.current = false;
            onConversationActivity?.();
        }
    }, [status, onConversationActivity]);

    const handleStickToBottomContextRef = useCallback((context: StickToBottomContext | null) => {
        stickToBottomContextRef.current = context;
    }, []);

    const saveScrollPosition = useCallback((id: string) => {
        const scrollElement = stickToBottomContextRef.current?.scrollRef?.current;
        if (!scrollElement) return;
        scrollPositionsRef.current.set(id, scrollElement.scrollTop);
    }, []);

    const restoreScrollPosition = useCallback(() => {
        const context = stickToBottomContextRef.current;
        const scrollElement = context?.scrollRef?.current;
        if (!context || !scrollElement) return;

        const savedScrollTop = scrollPositionsRef.current.get(chatStateId);
        const distanceToBottom = scrollElement.scrollHeight - scrollElement.clientHeight - (savedScrollTop ?? 0);

        if (savedScrollTop !== undefined) {
            scrollElement.scrollTop = savedScrollTop;

            if (distanceToBottom <= 4) {
                context.scrollToBottom('instant');
            } else {
                context.stopScroll();
            }
            return;
        }

        context.scrollToBottom('instant');
    }, [chatStateId]);

    useEffect(() => {
        const sessionIdForCleanup = chatStateId;
        return () => {
            saveScrollPosition(sessionIdForCleanup);
        };
    }, [chatStateId, saveScrollPosition]);

    useEffect(() => {
        if (restoredSessionRef.current === chatStateId) return;

        const raf = requestAnimationFrame(() => {
            restoreScrollPosition();
            restoredSessionRef.current = chatStateId;
        });

        return () => cancelAnimationFrame(raf);
    }, [chatStateId, messages, restoreScrollPosition]);

    const lastInitialPrompt = useRef<ChatSubmission | null>(null);

    const handleCopySql = useCallback(
        async (sql: string) => {
            try {
                await navigator.clipboard.writeText(sql);
            } catch (error) {
                console.error(t('Errors.CopySqlFailed'), error);
            }
        },
        [t],
    );

    const handleManualExecute = useCallback(
        ({ sql, database, mode }: { sql: string; database: string | null; mode?: SqlResultManualExecutionMode }) => {
            try {
                const payload: {
                    sql: string;
                    database: string | null;
                    mode?: SqlResultManualExecutionMode;
                    createdAt: number;
                } = {
                    sql,
                    database,
                    createdAt: Date.now(),
                };
                if (mode) {
                    payload.mode = mode;
                }
                localStorage.setItem('chatbot:pending-sql', JSON.stringify(payload));
            } catch (error) {
                console.error(t('Errors.CacheSqlFailed'), error);
            }
            const organization = params?.organization;
            const connectionIdTarget = params?.connectionId ?? currentConnection?.connection?.id;
            const targetPath = organization && connectionIdTarget ? `/${organization}/${connectionIdTarget}/sql-console` : '/sql-console';
            router.push(targetPath);
        },
        [router, t, params, currentConnection],
    );

    const resolvedActiveDatabase = activeDatabase || currentConnection?.connection?.database || null;
    const resolvedActiveSchema = sidebarConfig.supportsSchemas ? activeSchema || (resolvedActiveDatabase ? (sidebarConfig.defaultSchemaName ?? null) : null) : null;

    const scopeConnection = copilotEnvelope?.meta?.connectionId ?? params.connectionId ?? currentConnection?.connection?.id;
    const requestContext = useMemo(() => {
        const editor = mode === 'copilot' ? copilotEnvelope : null;
        return {
            webSearch,
            database: (editor?.surface === 'sql' ? editor.context.baseline.database : editor?.context.database) ?? resolvedActiveDatabase,
            activeSchema: editor ? (editor.surface === 'table' ? (editor.context.table.schema ?? null) : null) : resolvedActiveSchema,
            table: editor ? (editor.surface === 'table' ? (editor.context.table.name ?? null) : null) : selectedTable || null,
            connectionId: scopeConnection ?? null,
            connectionType: currentConnection?.connection?.type ?? null,
            mode,
            knowledgeDisabled: knowledgeMode === 'none',
            tabId: editor?.meta?.tabId ?? null,
            copilotEnvelope: editor,
        };
    }, [knowledgeMode, webSearch, mode, copilotEnvelope, resolvedActiveDatabase, resolvedActiveSchema, selectedTable, scopeConnection, currentConnection?.connection?.type]);

    const submitPrompt = useCallback(
        async (message: ChatSubmission, { confirmed = false } = {}) => {
            const hasText = Boolean(message.text);
            const hasAttachments = Boolean(message.files?.length);
            if (!historyReady || !(hasText || hasAttachments) || editingReport) return false;
            if (submitInFlightRef.current || status === 'submitted' || status === 'streaming') return false;
            submitInFlightRef.current = true;
            sendFailed.current = false;

            try {
                if (!confirmed && !(await confirmAi())) return false;
                if (mode === 'copilot' && !requestContext.tabId) return false;
                let chatIdForRequest = sessionId ?? null;
                if (mode === 'copilot' && !chatIdForRequest) {
                    try {
                        const session = await apiGetOrCreateCopilotSession({
                            envelope: copilotEnvelope ?? null,
                            errorMessage: t('Errors.FetchCopilotSession'),
                        });
                        chatIdForRequest = session.id;
                        onSessionCreated?.(session.id);
                    } catch (err: any) {
                        console.error('[chat] create copilot session failed', err);
                        toast.error(err?.message || t('Errors.CreateCopilotSession'));
                        return false;
                    }
                }

                posthog.capture('chat_message_sent', {
                    mode,
                    has_attachments: Boolean(message.files?.length),
                    has_table_context: Boolean(requestContext.table),
                    connection_id: requestContext.connectionId,
                });

                const requestOptions = {
                    body: {
                        ...requestContext,
                        chatId: chatIdForRequest,
                        writeChoice: message.writeChoice,
                        retryWriteRequestId: message.retryWriteRequestId,
                        references: message.references,
                        mentionSpans: message.mentionSpans,
                        outputIntent: message.outputIntent,
                        sourceMessageId: message.sourceMessageId,
                    },
                };

                pendingMessageId.current = message.id ?? crypto.randomUUID();
                await sendMessage(
                    {
                        id: pendingMessageId.current,
                        messageId: message.id && messages.some(item => item.id === message.id) ? message.id : undefined,
                        role: 'user',
                        parts: [{ type: 'text', text: message.text || t('Input.SentWithAttachments') }, ...message.files],
                        metadata: {
                            references: message.references,
                            mentionSpans: message.mentionSpans,
                            outputIntent: message.outputIntent,
                            sourceMessageId: message.sourceMessageId,
                        },
                    },
                    requestOptions,
                );
                if (mode === 'copilot' && !sendFailed.current) setInput(current => (current === message.text ? '' : current));
                return !sendFailed.current;
            } finally {
                pendingMessageId.current = null;
                submitInFlightRef.current = false;
            }
        },
        [editingReport, historyReady, confirmAi, status, mode, copilotEnvelope, requestContext, sessionId, onSessionCreated, t, sendMessage, messages],
    );

    useEffect(() => {
        if (!historyReady || !initialPrompt || busy || lastInitialPrompt.current === initialPrompt || (initialPrompt.id && initialPrompt.id === lastInitialPrompt.current?.id))
            return;
        lastInitialPrompt.current = initialPrompt;
        onInitialPromptConsumed?.();
        // The welcome composer already checked before uploading files and creating a session.
        void submitPrompt(initialPrompt, { confirmed: mode === 'global' }).then(sent => {
            if (sent) return;
            if (mode === 'global') setFailedInitialDraft(initialPrompt);
            else setInput(current => current || initialPrompt.text);
        });
    }, [historyReady, initialPrompt, mode, onInitialPromptConsumed, busy, submitPrompt]);

    const reportT = useTranslations('WorkDocuments');
    const continueChat = async (text: string, target: { resumeMessageId: string; restartDatabase?: RestartDatabase } | { documentId: string }) => {
        if (!historyReady || !sessionId || busy || submitInFlightRef.current) return;
        submitInFlightRef.current = true;
        try {
            if (!(await confirmAi())) return;
            pendingResume.current = 'resumeMessageId' in target ? target.resumeMessageId : undefined;
            pendingMessageId.current = crypto.randomUUID();
            await sendMessage(
                { id: pendingMessageId.current, role: 'user', parts: [{ type: 'text', text }] },
                {
                    body: {
                        ...requestContext,
                        chatId: sessionId,
                        ...('restartDatabase' in target && target.restartDatabase ? { database: target.restartDatabase.database, activeSchema: null, table: null } : {}),
                        ...target,
                    },
                },
            );
        } finally {
            pendingResume.current = undefined;
            pendingMessageId.current = null;
            submitInFlightRef.current = false;
        }
    };
    const composerScope = {
        connectionIds: scopeConnection ? [scopeConnection] : [],
        databasesByConnection: scopeConnection && requestContext.database ? { [scopeConnection]: requestContext.database } : {},
    };
    const writes = useWorkWrites(sessionId ?? null, composerScope, busy, messages, mode === 'global');
    const renderedMessages = writes.messages;
    const runIds = [
        ...new Set(
            messages.flatMap(message => {
                const metadata = message.metadata as { agentRunId?: string } | undefined;
                return metadata?.agentRunId ? [metadata.agentRunId] : [];
            }),
        ),
    ];

    return (
        <div className="relative flex h-full w-full flex-col p-4">
            {databaseDialog(
                messages,
                (resumeMessageId, restartDatabase, question) => void continueChat(question || reportT('ContinueUnfinished'), { resumeMessageId, restartDatabase }),
            )}
            <Conversation className="min-h-0 flex-1" contextRef={handleStickToBottomContextRef}>
                <ConversationContent className="mx-auto w-full max-w-5xl gap-2 px-2 pb-6 pt-2 lg:px-4 lg:pt-4">
                    {chatMessageRows(renderedMessages, busy).map(({ key, message, thread, tools }, messageIndex) => (
                        <div key={key}>
                            <MessageRenderer
                                candidates={candidatesFor(message.id)}
                                approval={writes.approvalFor(message.id)}
                                tools={tools}
                                sessionId={sessionId}
                                memoryConnections={knowledgeMode === 'none' ? null : [scopeConnection ?? '']}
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
                                messageIndex={messageIndex}
                                reports={reports.data?.documents}
                                messages={thread}
                                status={status}
                                mode={mode}
                                onCopySql={handleCopySql}
                                onSelectSuggestion={text => void submitPrompt({ text, files: [] })}
                                suggestionsDisabled={busy || editingReport}
                                onManualExecute={handleManualExecute}
                                onExecuteAction={onExecuteAction}
                                onOpenReport={(id, revision) => {
                                    void setReportRevision(revision ?? null);
                                    void setReportId(id);
                                }}
                                onContinue={messageId => void continueChat(reportT('ContinueUnfinished'), { resumeMessageId: messageId })}
                            />
                            {mode === 'global' && messageIndex < renderedMessages.length && (
                                <AgentMessageReports
                                    message={message}
                                    messages={renderedMessages}
                                    reports={reports.data?.documents ?? []}
                                    busy={busy}
                                    onOpen={(id, revision) => {
                                        void setReportRevision(revision ?? null);
                                        void setReportId(id);
                                    }}
                                />
                            )}
                        </div>
                    ))}

                    {writes.unmatchedCards}
                    {needsSetup && !reportId ? (
                        <AiSetupNotice canManage={canManage} consentRequired={consentRequired} />
                    ) : error && !isAiSetupError(error) && !isAiConsentError(error) ? (
                        <AssistantFallbackCard key="global-error" reason={error.message} />
                    ) : null}
                </ConversationContent>

                <ConversationScrollButton />
            </Conversation>

            <Sheet
                open={Boolean(reportId)}
                onOpenChange={async open => {
                    if (!open && (!reportRef.current || (await reportRef.current.requestLeave()))) void setReportId(null);
                }}
            >
                <SheetContent className="w-full p-0 sm:max-w-3xl">
                    <SheetTitle className="sr-only">{reportT('Reports')}</SheetTitle>
                    {reportId && needsSetup && <AiSetupNotice canManage={canManage} consentRequired={consentRequired} />}
                    {reportId && <WorkReport ref={reportRef} key={reportId} documentId={reportId} busy={busy} onEditingChange={setEditingReport} />}
                </SheetContent>
            </Sheet>
            <div className="mt-4">
                {mode === 'global' ? (
                    <AgentComposer
                        writes={writes.composer}
                        text={input}
                        restoreDraft={failedInitialDraft}
                        onTextChange={setInput}
                        onBeforeSubmit={confirmAi}
                        onSubmit={message => submitPrompt(message, { confirmed: true })}
                        onStop={() => void stop()}
                        scope={composerScope}
                        sourceNames={scopeConnection ? { [scopeConnection]: currentConnection?.connection?.name ?? scopeConnection } : {}}
                        chatId={sessionId}
                        runIds={runIds}
                        busy={busy}
                        disabled={!historyReady || editingReport}
                    >
                        <div className="px-3 pt-2">
                            <DatabaseSchemaSelect onDatabaseChange={() => setSelectedTable('')} onSchemaChange={() => setSelectedTable('')} />
                        </div>
                    </AgentComposer>
                ) : (
                    <PromptInput onSubmit={message => submitPrompt(message)} className="mt-1" globalDrop multiple>
                        <PromptInputBody>
                            <div className="flex flex-col gap-2 w-full">
                                <div className="flex items-start gap-2 w-full">
                                    <PromptInputTextarea
                                        placeholder={t('Input.CopilotPlaceholder')}
                                        value={input}
                                        onChange={e => setInput(e.target.value)}
                                        className="min-h-18 w-full resize-none border-0 bg-transparent text-sm focus-visible:outline-none focus-visible:ring-0"
                                    />
                                </div>
                            </div>
                        </PromptInputBody>

                        <PromptInputFooter className="justify-end">
                            <PromptInputSubmit status={busy ? status : 'ready'} onStop={() => void stop()} disabled={!busy && (!historyReady || !input.trim())} />
                        </PromptInputFooter>
                    </PromptInput>
                )}
            </div>
        </div>
    );
};

export default ChatBotComp;

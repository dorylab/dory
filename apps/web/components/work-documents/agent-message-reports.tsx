'use client';

import { AddAnswerToReport, type AnswerTarget } from './add-answer-to-report';
import { ChatReportButton } from '@/components/work-documents/chat-link';
import { useEffect } from 'react';
import type { UIMessage } from 'ai';
import type { WorkDocumentSummary } from '@dory/shared/types/work-document';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Check, FilePlus2, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { getChatResponseText } from '@/lib/agent-runs/chat-response';
import { hasUsableAssistantResponse } from '@/lib/ai/chat-response-state';
import { hasReportVersion, messageReportReference } from '@/lib/chat-context/message-report';
import type { ChatMetadata } from '@/lib/chat-context/types';
import { workRequest } from '@/lib/work-documents/client';
import { Badge } from '@/registry/new-york-v4/ui/badge';
import { Button } from '@/registry/new-york-v4/ui/button';
import { getToolName, getToolOutput } from '@/app/(app)/[organization]/[connectionId]/chatbot/thread/message-tool-compat';
import { DelayedLoader } from '@/components/ui/delayed-loader';

function reportPreview(document: WorkDocumentSummary) {
    const preview = (document.summary ?? '')
        .replace(/(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\1|$)/g, '')
        .split('\n')
        .filter(line => !/^\s*(?:#{1,6}\s|\||(?:[-:*]\s*){3,}$)/.test(line) && !/^\s*\S.*\|.*\|/.test(line))
        .join(' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_`]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return preview.startsWith(document.title) ? preview.slice(document.title.length).trim() : preview;
}

export function useChatReports(organization: string, chatId: string | null, busy: boolean) {
    const client = useQueryClient();
    const query = useQuery({
        queryKey: ['work-documents', organization, chatId],
        enabled: Boolean(chatId),
        queryFn: () => workRequest<{ documents: WorkDocumentSummary[] }>(`/api/work-documents?chatId=${encodeURIComponent(chatId!)}`),
        refetchInterval: busy ? 1500 : false,
    });
    useEffect(() => {
        if (!busy) void client.invalidateQueries({ queryKey: ['work-documents', organization, chatId] });
    }, [busy, chatId, client, organization]);
    return query;
}

export function getMessageReportIds(message: UIMessage): string[] {
    const ids = new Set<string>();
    const metadata = message.metadata as ChatMetadata | undefined;
    if (metadata?.reportDocumentId) ids.add(metadata.reportDocumentId);
    for (const part of message.parts) {
        const name = getToolName(part);
        if (!['createWorkReport', 'updateWorkReport', 'dory_finish_work'].includes(name ?? '')) continue;
        const output = getToolOutput(part);
        if (name === 'dory_finish_work' && output?.report && !output.reportSaved) continue;
        const id = output?.reportDocumentId ?? output?.id;
        if (typeof id === 'string') ids.add(id);
    }
    return [...ids];
}

export function reportsForMessage(message: UIMessage, messages: UIMessage[], reports: WorkDocumentSummary[]) {
    const index = messages.findIndex(item => item.id === message.id);
    const user = messages.slice(0, index).findLast(item => item.role === 'user');
    const userMetadata = user?.metadata as ChatMetadata | undefined;
    const metadata = message.metadata as ChatMetadata | undefined;
    const ids = getMessageReportIds(message);
    return reports.filter(report => {
        if (!hasReportVersion(report)) return false;
        if (!ids.includes(report.id) && report.sourceMessageId !== message.id && messages.some(item => item.role === 'assistant' && item.id === report.sourceMessageId))
            return false;
        return (
            ids.includes(report.id) || report.sourceMessageId === message.id || (report.sourceMessageId === (metadata?.userMessageId ?? user?.id) && !userMetadata?.sourceMessageId)
        );
    });
}

export function AgentMessageReports({
    message,
    messages,
    reports,
    busy,
    onOpen,
    onCreateFromAnswer,
    answerTarget,
}: {
    message: UIMessage;
    messages: UIMessage[];
    reports: WorkDocumentSummary[];
    busy: boolean;
    answerTarget?: AnswerTarget;
    onCreateFromAnswer?: (source: { id: string; preview: string }) => void;
    onOpen: (id: string, revision?: number) => void;
}) {
    const t = useTranslations('ChatComposer');
    const actions = useTranslations('WorkConversationActions');
    if (message.role !== 'assistant') return null;
    const meta = message.metadata as ChatMetadata | undefined;
    const reviewId =
        meta?.reportSave?.status === 'pending_review' || meta?.completion?.report?.pendingReview ? (meta.reportDocumentId ?? meta.completion?.report?.documentId) : undefined;
    if (reviewId) {
        return (
            <Button data-testid="work-review-report" type="button" variant="outline" size="sm" className="my-2" onClick={() => onOpen(reviewId)}>
                <FileText className="size-4" />
                {actions('Review')}
                <ArrowUpRight className="size-4" />
            </Button>
        );
    }
    const documents = reportsForMessage(message, messages, reports);
    const reference = messageReportReference(message, messages, reports);
    const generating = busy && messages.at(-1)?.id === message.id;
    if (!documents.length) {
        const prompt = messages.slice(0, messages.indexOf(message)).findLast(item => item.role === 'user');
        const intent = (prompt?.metadata as ChatMetadata | undefined)?.outputIntent;
        const anchor = (prompt?.metadata as ChatMetadata | undefined)?.references?.find(item => item.kind === 'report' && item.visualId);
        if (
            (answerTarget || onCreateFromAnswer) &&
            !busy &&
            (!meta?.completion || meta.completion.status === 'completed') &&
            !getMessageReportIds(message).length &&
            hasUsableAssistantResponse(message)
        ) {
            const reply = getChatResponseText(message.parts).trim();
            return (
                <>
                    {answerTarget && (
                        <AddAnswerToReport
                            source={{ ...answerTarget, anchor: anchor?.kind === 'report' ? anchor : undefined }}
                            message={message}
                            hasText={Boolean(reply.replace(/!\[[^\]]*\]\(dory:\/\/chart\/[^)]*\)/g, '').trim())}
                            onOpen={onOpen}
                        />
                    )}
                    {reply && onCreateFromAnswer && (
                        <Button
                            size="sm"
                            type="button"
                            variant="ghost"
                            className="mt-1 h-7 gap-1.5 px-2 text-xs text-muted-foreground"
                            onClick={() => onCreateFromAnswer({ id: message.id, preview: reply.slice(0, 90).replace(/\s+/g, ' ') })}
                        >
                            <FilePlus2 className="size-3.5" />
                            {actions('CreateFromAnswer')}
                        </Button>
                    )}
                </>
            );
        }
        return generating && (intent === 'report' || getMessageReportIds(message).length > 0) ? (
            <p role="status" className="my-3 flex items-center gap-2 text-sm text-muted-foreground">
                <DelayedLoader variant="inline" />
                {t('Generating')}
            </p>
        ) : null;
    }
    return (
        <div className="my-4 space-y-3" data-testid="message-reports">
            {documents.map(document => {
                const metadata = message.metadata as ChatMetadata | undefined;
                const completion = metadata?.completion?.report;
                const fixed = completion?.documentId === document.id ? completion : undefined;
                const revision = reference?.id === document.id ? reference.revision : undefined;
                const failed = metadata?.reportSave?.status === 'failed' || fixed?.saved === false;
                const preview = revision && revision !== document.revision ? undefined : reportPreview(document);
                const version =
                    (failed ? undefined : (metadata?.reportVersion ?? fixed?.version)) ?? (revision === undefined || revision === document.revision ? document.version : undefined);
                return (
                    <ChatReportButton
                        key={document.id}
                        type="button"
                        onOpen={onOpen}
                        report={{ id: document.id, revision: revision ?? document.revision }}
                        className="group flex w-full max-w-2xl cursor-pointer items-start gap-3 rounded-xl border border-border/70 bg-card p-4 text-left text-card-foreground shadow-xs transition-colors hover:border-primary/30 hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:gap-4 sm:p-5"
                    >
                        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground transition-colors group-hover:text-primary">
                            <FileText aria-hidden="true" className="size-5" />
                        </span>
                        <span className="min-w-0 flex-1">
                            <span className="flex items-start justify-between gap-3">
                                <span className="line-clamp-2 break-words text-sm font-semibold leading-6">{document.title}</span>
                                {version && (
                                    <Badge variant="secondary" className="mt-0.5 shrink-0 font-mono text-[11px] tabular-nums">
                                        v{version}
                                    </Badge>
                                )}
                            </span>
                            {preview && <span className="mt-1.5 line-clamp-2 break-words text-sm leading-6 text-muted-foreground">{preview}</span>}
                            <span className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-xs">
                                <span className="inline-flex items-center gap-1.5 text-muted-foreground" role={generating ? 'status' : undefined}>
                                    {document.status === 'ready' ? (
                                        <Check aria-hidden="true" className="size-3.5" />
                                    ) : generating ? (
                                        <DelayedLoader variant="inline" aria-hidden="true" className="size-3.5" />
                                    ) : null}
                                    {t(
                                        failed
                                            ? 'Incomplete'
                                            : generating
                                              ? document.status === 'ready'
                                                  ? 'UpdatingReport'
                                                  : 'Generating'
                                              : document.status === 'ready'
                                                ? 'ReportGenerated'
                                                : 'Incomplete',
                                    )}
                                </span>
                                <span className="inline-flex items-center gap-1 font-medium text-muted-foreground transition-colors group-hover:text-foreground">
                                    {t('OpenReport')}
                                    <ArrowUpRight aria-hidden="true" className="size-3.5" />
                                </span>
                            </span>
                        </span>
                    </ChatReportButton>
                );
            })}
        </div>
    );
}

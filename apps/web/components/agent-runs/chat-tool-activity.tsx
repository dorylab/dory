'use client';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';

import { ChatLink } from '@/components/work-documents/chat-link';
import { useState, type ReactNode } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { chatToolActivityState, mergeChatToolActivities, type ChatMessageTool, type ChatToolActivity, type ChatToolState } from '@/lib/agent-runs/chat-tool-activity';
import { AppliedKnowledgeList } from '@/components/knowledge-citations';
import { querySnapshotOptions } from '@/lib/agent-runs/query-snapshot';
import { getAgentActivityTitleKey, type AgentRunEventLike } from '@/lib/agent-runs/summary';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { SqlResultBody } from '@/components/@dory/ui/ai/sql-result';
import type { SqlResultBodyProps } from '@/components/@dory/ui/ai/sql-result/type';
import { Tool, ToolContent, ToolHeader } from '@/components/ai-elements/tool';

import { EditWorkQuery } from '@/components/work-documents/sql-handoff';
import { isChatWriteTool } from '@dory/shared/types/chat-checkpoints';
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceLine, TraceTitle } from '@/registry/new-york-v4/ui/trace';
import { ChatToolError } from './chat-tool-error';
import { TraceSql } from './trace-sql';

export type ChatMessageToolRow = ChatMessageTool & {
    title?: string;
    state: ChatToolState;
    content: ReactNode;
    input?: unknown;
    output?: unknown;
    errorText?: string;
    noResults?: boolean;
};

type SqlActions = {
    onCopySql: (sql: string) => Promise<void> | void;
    onManualExecute?: SqlResultBodyProps['onManualExecute'];
};

export function SavedSqlDetail({ workId, sessionId, open, onManualExecute }: SqlActions & { workId: string; sessionId: string; open: boolean }) {
    const viewer = useCurrentOrganizationAccess();
    const t = useTranslations('AgentRuns');
    const { organization } = useParams<{ organization: string }>();
    const {
        data: snapshot,
        isPending,
        isError,
        refetch,
    } = useQuery({
        ...querySnapshotOptions(organization, workId),
        enabled: open,
    });
    const data = snapshot?.sessions.find(item => item.session.sessionId === sessionId);
    if (isPending) return <DelayedLoader label={t('Chat.Loading')} />;
    if (isError || !data)
        return (
            <div className="space-y-2 text-muted-foreground">
                <p>{t('Chat.ResultUnavailable')}</p>
                <button className="underline" onClick={() => void refetch()}>
                    {t('Report.Retry')}
                </button>
            </div>
        );
    const set = data.queryResultSets[0];
    const rows = (data.results[0] ?? []).filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object' && !Array.isArray(row)));
    return (
        <div className="space-y-3">
            <TraceSql sql={data.session.sqlText} />
            <AppliedKnowledgeList
                citations={snapshot?.appliedKnowledge?.filter(
                    item => item.sessionId === sessionId && data.queryResultSets.some(set => set.setIndex === item.setIndex && set.resultSetId === item.resultSetId),
                )}
            />
            <EditWorkQuery workId={workId} sessionId={sessionId} open={open} />
            <SqlResultBody
                workResult={
                    viewer.data && !viewer.isError
                        ? {
                              key: JSON.stringify([viewer.data.organizationId, viewer.data.userId, workId, sessionId, set?.resultSetId ?? 0]),
                              canExport: !!viewer.data.permissions.exports?.run,
                              paginate: true,
                          }
                        : undefined
                }
                embedded
                onManualExecute={onManualExecute ?? (() => undefined)}
                manualPrimaryAction={onManualExecute ? undefined : <></>}
                manualMenuActions={onManualExecute ? undefined : <></>}
                result={{
                    type: 'sql-result',
                    ok: data.session.status === 'success',
                    sql: data.session.sqlText,
                    database: data.session.database,
                    columns: (set?.columns ?? []).map(column => ({ name: column.name, type: column.type ?? null })),
                    rowCount: set?.rowCount ?? rows.length,
                    previewRows: rows,
                    truncated: Boolean(set?.limited),
                    durationMs: data.session.durationMs ?? undefined,
                    ...(data.session.errorMessage ? { error: { message: data.session.errorMessage } } : {}),
                }}
            />
        </div>
    );
}

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
function text(value: unknown) {
    return typeof value === 'string' ? value : '';
}

function RecordedToolDetail({ activity, open, workId, ...actions }: SqlActions & { activity: ChatToolActivity; open: boolean; workId?: string }) {
    const t = useTranslations('AgentRuns');
    const event = activity.events.at(-1);
    const input = event?.inputSummary ?? {};
    const output = event?.outputSummary ?? {};
    const error = event?.errorMessage;
    if (error && chatToolActivityState(activity) === 'output-error') return <ChatToolError error={error} toolName={activity.toolName} />;
    if (activity.toolName === 'sqlRunner' && workId && typeof output.sessionId === 'string') {
        return <SavedSqlDetail workId={workId} sessionId={output.sessionId} open={open} {...actions} />;
    }
    if (activity.toolName === 'semantic_model_context' || activity.toolName === 'knowledge_rules_loaded') {
        return (
            <ul className="space-y-2">
                {activity.events.map((item, index) => {
                    const source = item.outputSummary ?? {};
                    const title = text(source.title) || text(item.inputSummary?.knowledgeModelId) || t('Timeline.Titles.loadedSemanticContext');
                    const revision = text(source.modelRevision) || text(source.revision);
                    return (
                        <li key={item.eventId ?? index}>
                            {source.deepLink ? (
                                <ChatLink className="underline underline-offset-4" href={text(source.deepLink)}>
                                    {title}
                                </ChatLink>
                            ) : (
                                <p>{title}</p>
                            )}
                            {revision ? <p className="mt-1 text-muted-foreground">{t('Chat.SourceRevision', { revision: revision.slice(0, 12) })}</p> : null}
                        </li>
                    );
                })}
            </ul>
        );
    }
    if (activity.toolName === 'search_assets') {
        const candidates = Array.isArray(output.candidates) ? output.candidates.map(record) : [];
        return (
            <div className="space-y-2">
                {input.query ? <p>{t('Chat.SearchQuery', { query: text(input.query) })}</p> : null}
                {typeof output.resultCount === 'number' ? (
                    <p className="text-muted-foreground">
                        {output.resultCount ? t('Chat.KnowledgeResults', { count: output.resultCount }) : t('Timeline.Titles.knowledgeNotFound')}
                    </p>
                ) : null}
                {candidates.map((asset, index) => (
                    <div key={text(asset.ref) || index} className="space-y-1">
                        <ChatLink className="font-medium underline underline-offset-4" href={text(asset.deepLink) || undefined}>
                            {text(asset.title) || text(asset.ref)}
                        </ChatLink>
                        {asset.summary ? <p className="text-muted-foreground">{text(asset.summary)}</p> : null}
                    </div>
                ))}
            </div>
        );
    }
    if (activity.toolName === 'read_asset') {
        return (
            <div className="space-y-2">
                <ChatLink className="underline underline-offset-4" href={text(output.deepLink) || undefined}>
                    {text(output.title) || text(output.ref) || text(input.ref)}
                </ChatLink>
                {output.revision ? <p className="text-muted-foreground">{t('Chat.SourceRevision', { revision: text(output.revision).slice(0, 12) })}</p> : null}
                {output.summary ? <p>{text(output.summary)}</p> : null}
            </div>
        );
    }
    if (activity.toolName === 'finishAnalysis' && event?.status === 'success' && !input.report) return <p>{t('Chat.ConclusionsSaved')}</p>;
    const fields = [
        ['Database', input.database],
        ['Table', input.table],
        ['Operation', input.operation],
        ['Action', input.actionId],
        ['Rows', output.rowCount],
        ['Results', output.resultCount],
    ] as const;
    return (
        <div className="space-y-2">
            <p className="text-muted-foreground">{t('Chat.RecordedStep')}</p>
            <dl className="space-y-1">
                {fields
                    .filter(([, value]) => value !== null && value !== undefined)
                    .map(([key, value]) => (
                        <div key={key} className="flex gap-2">
                            <dt className="text-muted-foreground">{t(`Chat.Fields.${key}`)}</dt>
                            <dd>{String(value)}</dd>
                        </div>
                    ))}
            </dl>
        </div>
    );
}

export function getChatToolActivityTitle(activity: ChatToolActivity<ChatMessageToolRow>, t: ReturnType<typeof useTranslations<'AgentRuns'>>) {
    const key = getAgentActivityTitleKey(activity.toolName);
    const mcpReport = activity.toolName === 'finishAnalysis' ? (activity.events.at(-1)?.inputSummary?.report as { read?: boolean; documentId?: string } | undefined) : undefined;
    if (activity.events.some(event => event.outputSummary?.rulesLoaded === true)) return t('Timeline.Titles.loadedKnowledgeRules');
    const directTitles = {
        readArtifact: 'ReadResult',
        queryAttachment: 'QueryData',
        dory_query_attachment: 'QueryData',
        readAttachment: 'ReadFile',
        searchAttachment: 'SearchFiles',
        dory_read_attachment: 'ReadFile',
        dory_search_attachment: 'SearchFiles',
        listConnections: 'ListSources',
    } as const;
    const directTitle = directTitles[activity.toolName as keyof typeof directTitles];
    if (directTitle) return t(`Chat.Tools.${directTitle}`);
    const reportTitle = mcpReport
        ? mcpReport.read
            ? 'ReadWork'
            : mcpReport.documentId
              ? 'UpdateWork'
              : 'CreateWork'
        : ({ createWorkReport: 'CreateWork', readWorkReport: 'ReadWork', updateWorkReport: 'UpdateWork' } as const)[
              activity.toolName as 'createWorkReport' | 'readWorkReport' | 'updateWorkReport'
          ];
    return reportTitle
        ? t(`Chat.Tools.${reportTitle}`)
        : activity.toolName === 'finishAnalysis'
          ? t('Chat.Tools.SaveConclusions')
          : activity.toolName === 'sqlRunner'
            ? t('Chat.Tools.QueryData')
            : (activity.message?.title ?? (key ? t(`Timeline.Titles.${key}`) : t('Chat.Tools.RunTool', { name: activity.toolName.replace(/^dory_/, '').replaceAll('_', ' ') })));
}

function RawToolDetails({ activity }: { activity: ChatToolActivity<ChatMessageToolRow> }) {
    const t = useTranslations('AgentRuns');
    const [open, setOpen] = useState(false);
    const { events, message } = activity;
    if (isChatWriteTool(activity.toolName) || (!events.length && message?.input == null && message?.output == null && !message?.errorText)) return null;
    return (
        <TraceCollapsible open={open} onOpenChange={setOpen}>
            <TraceCollapsibleTrigger>
                <TraceLine className="text-xs">
                    <TraceTitle>{t('Timeline.ShowRawDetails')}</TraceTitle>
                </TraceLine>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
                {open && (
                    <pre className="max-h-56 overflow-auto whitespace-pre-wrap text-xs">
                        {JSON.stringify(events.length ? events : { input: message?.input, output: message?.output, error: message?.errorText }, null, 2)}
                    </pre>
                )}
            </TraceCollapsibleContent>
        </TraceCollapsible>
    );
}

function ChatToolActivityRow({ activity, workId, ended, ...actions }: SqlActions & { activity: ChatToolActivity<ChatMessageToolRow>; workId?: string; ended: boolean }) {
    const t = useTranslations('AgentRuns');
    const [open, setOpen] = useState(false);
    const message = activity.message;
    const state = chatToolActivityState(activity, message?.state);
    const interrupted = ended && (state === 'input-available' || state === 'input-streaming');
    const noResults = state === 'output-available' && activity.toolName === 'search_assets' && (message?.noResults || activity.events.at(-1)?.outputSummary?.resultCount === 0);
    const title = getChatToolActivityTitle(activity, t);
    const querySession = activity.events.at(-1)?.outputSummary?.sessionId ?? record(message?.output).sessionId;
    const messageHasDetails = message && message.content != null && (state === message.state || ['output-available', 'output-error', 'output-denied'].includes(message.state));
    const label = interrupted
        ? 'Interrupted'
        : noResults
          ? 'NoMatches'
          : state === 'output-error' || state === 'output-denied'
            ? 'Failed'
            : state === 'output-available'
              ? 'Completed'
              : 'Running';
    return (
        <Tool open={open} onOpenChange={setOpen} className="mb-0" data-testid="chat-tool-activity" data-tool-name={activity.toolName} data-activity-id={activity.id}>
            <ToolHeader
                type="dynamic-tool"
                toolName={activity.toolName}
                title={title}
                state={interrupted ? 'output-error' : state}
                statusLabel={t(`Chat.ToolStatus.${label}`)}
                hideStatusLabel={label === 'Completed' || label === 'Running'}
            />
            <ToolContent>
                <div className="space-y-3 pb-2 text-sm">
                    {interrupted ? (
                        <p className="text-muted-foreground">{t('Chat.StepInterrupted')}</p>
                    ) : messageHasDetails ? (
                        message.content
                    ) : (
                        <RecordedToolDetail activity={activity} workId={workId} open={open} {...actions} />
                    )}
                    {messageHasDetails && !interrupted && activity.toolName === 'sqlRunner' && workId && typeof querySession === 'string' && (
                        <EditWorkQuery workId={workId} sessionId={querySession} open={open} />
                    )}
                    <RawToolDetails activity={activity} />
                </div>
            </ToolContent>
        </Tool>
    );
}

export function ChatToolActivityList({
    events = [],
    activities,
    tools,
    workId,
    ended = false,
    ...actions
}: SqlActions & { activities?: ChatToolActivity<ChatMessageToolRow>[]; events?: AgentRunEventLike[]; tools: ChatMessageToolRow[]; workId?: string; ended?: boolean }) {
    const rows = activities ?? mergeChatToolActivities(events, tools);
    return (
        <Trace className="gap-1" data-testid="chat-tool-group">
            {rows.map(activity => (
                <ChatToolActivityRow key={activity.id} activity={activity} workId={workId} ended={ended} {...actions} />
            ))}
        </Trace>
    );
}

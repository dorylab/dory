'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChatLink } from '@/components/work-documents/chat-link';
import { buttonVariants } from '@/registry/new-york-v4/ui/button';
import { skipToken, useQuery } from '@tanstack/react-query';
import { ChevronRight, Database, Wrench } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ChatCheckpoints } from '@dory/shared/types/chat-checkpoints';
import type { ChatProgressEntry } from '@dory/shared/types/chat-progress';
import { buildChatTimeline, chatTurnDuration, formatChatDuration, resolveChatTimeline, type ChatTimelineItem } from '@/lib/agent-runs/chat-timeline';
import { canonicalChatToolName, chatToolActivityState, type ChatToolActivity } from '@/lib/agent-runs/chat-tool-activity';
import { type AgentRunEventLike, type AgentRunWorkLike } from '@/lib/agent-runs/summary';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import type { SqlResultBodyProps } from '@/components/@dory/ui/ai/sql-result/type';
import { WorkAnswerMarkdown } from '@/components/work-documents/work-answer-markdown';
import { workRequest } from '@/lib/work-documents/client';
import { AppliedKnowledgeList } from '@/components/knowledge-citations';
import { appliedFromEvents } from '@/lib/agent-runs/applied-knowledge';
import { ChatToolActivityList, getChatToolActivityTitle, type ChatMessageToolRow } from './chat-tool-activity';

type Activity = {
    work: AgentRunWorkLike;
    events: AgentRunEventLike[];
    progress?: ChatProgressEntry[];
    checkpoints?: ChatCheckpoints | null;
    runHref: string;
    workspaceHref: string | null;
};
type Actions = { onCopySql: (sql: string) => Promise<void> | void; onManualExecute?: SqlResultBodyProps['onManualExecute'] };

export function ChatAnalysisProcess({
    streaming,
    failed = false,
    ended = !streaming,
    durationMs = null,
    startedAt,
    activityLabel,
    children,
    renderTimeline,
}: {
    streaming: boolean;
    failed?: boolean;
    ended?: boolean;
    durationMs?: number | null;
    startedAt?: number;
    activityLabel?: string;
    children?: ReactNode;
    renderTimeline?: (expanded: boolean) => ReactNode;
}) {
    const t = useTranslations('AgentRuns');
    const timelineId = useId();
    const [open, setOpen] = useState(!ended);
    const [mountedAt] = useState(Date.now);
    const [now, setNow] = useState(mountedAt);
    const previous = useRef<string | null>(null);
    const start = typeof startedAt === 'number' && Number.isFinite(startedAt) ? Math.min(startedAt, mountedAt) : mountedAt;
    const duration = formatChatDuration(ended ? durationMs : Math.max(0, now - start));
    const phase = !ended ? 'running' : failed ? 'failed' : 'completed';
    useEffect(() => {
        if (ended) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [ended]);
    useEffect(() => {
        if (previous.current !== null && previous.current !== phase) setOpen(phase === 'running');
        previous.current = phase;
    }, [phase]);
    return (
        <>
            <details className="group/analysis my-3 text-sm" open={open} data-testid="chat-analysis-process">
                <summary
                    data-testid={!ended ? 'work-response-pending' : undefined}
                    onClick={event => {
                        event.preventDefault();
                        setOpen(value => !value);
                    }}
                    aria-controls={renderTimeline ? timelineId : undefined}
                    className="flex cursor-pointer list-none items-center gap-2 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden"
                >
                    {phase === 'running' ? <DelayedLoader variant="inline" /> : <ChevronRight className="size-4 transition-transform group-open/analysis:rotate-90" />}
                    {!ended
                        ? activityLabel
                            ? `${activityLabel} · ${duration ?? '<1s'}`
                            : t('Chat.WorkingFor', { duration: duration ?? '<1s' })
                        : duration
                          ? t('Chat.WorkedFor', { duration })
                          : t(failed ? 'Chat.Process' : 'Chat.ProcessCompleted')}
                </summary>
                {!renderTimeline && <div className="mt-3 space-y-3">{children}</div>}
            </details>
            {renderTimeline && (
                <div id={timelineId} className="space-y-3" data-testid="chat-response-timeline">
                    {renderTimeline(open)}
                </div>
            )}
        </>
    );
}

function ToolGroup({ activities, ended, ...props }: Actions & { activities: ChatToolActivity<ChatMessageToolRow>[]; ended: boolean; workId?: string }) {
    const t = useTranslations('AgentRuns');
    const running = !ended && activities.some(row => ['input-available', 'input-streaming'].includes(chatToolActivityState(row, row.message?.state)));
    const [expanded, setExpanded] = useState(!ended);
    useEffect(() => {
        if (ended) setExpanded(false);
    }, [ended]);
    const categoryKeys = {
        read_asset: 'ReadKnowledge',
        search_assets: 'SearchKnowledge',
        semantic_model_context: 'ReadKnowledge',
        knowledge_rules_loaded: 'ReadKnowledge',
        exploreSchema: 'ExploreSchema',
        getSchemaGraph: 'ExploreSchema',
        sqlRunner: 'QueryData',
        readArtifact: 'ReadResults',
        listConnections: 'ListSources',
        chartBuilder: 'BuildCharts',
        queryAttachment: 'QueryData',
        dory_query_attachment: 'QueryData',
        readAttachment: 'ReadFiles',
        dory_read_attachment: 'ReadFiles',
        searchAttachment: 'SearchFiles',
        dory_search_attachment: 'SearchFiles',
    } as const;
    const groups = new Map<string, { category?: (typeof categoryKeys)[keyof typeof categoryKeys]; count: number }>();
    for (const activity of activities) {
        const category = categoryKeys[activity.toolName as keyof typeof categoryKeys];
        const key = category ?? getChatToolActivityTitle(activity, t);
        const prior = groups.get(key);
        groups.set(key, { category, count: (prior?.count ?? 0) + 1 });
    }
    const titles = [...groups].map(([title, { category, count }]) => (category ? t(`Chat.Groups.${category}`, { count }) : `${title} × ${count}`)).join(' · ');
    const ActivityIcon = activities.every(activity => ['exploreSchema', 'getSchemaGraph', 'sqlRunner', 'listConnections'].includes(activity.toolName)) ? Database : Wrench;
    return (
        <div>
            <details open={expanded} data-testid="chat-tool-group" className="group/actions text-sm">
                <summary
                    onClick={event => {
                        event.preventDefault();
                        setExpanded(value => !value);
                    }}
                    className="flex w-fit max-w-full cursor-pointer list-none items-center gap-2 rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden"
                >
                    {running ? <DelayedLoader variant="inline" className="size-3.5 shrink-0" /> : <ActivityIcon className="size-3.5 shrink-0" />}
                    <span>{titles}</span>
                    <ChevronRight className="size-3.5 shrink-0 transition-transform group-open/actions:rotate-90" />
                </summary>
                <div className="mt-2">{(expanded || ended) && <ChatToolActivityList activities={activities} tools={[]} ended={ended} {...props} />}</div>
            </details>
        </div>
    );
}

export function ChatTimeline({
    items,
    tools,
    events,
    ended,
    collapsed = false,
    ...actions
}: Actions & { items: ChatTimelineItem[]; tools: ChatMessageToolRow[]; events: AgentRunEventLike[]; ended: boolean; collapsed?: boolean; workId?: string }) {
    const { groups, unplaced } = buildChatTimeline(items, tools, events);
    return (
        <>
            {groups.map(group => (
                <div key={group.id} data-timeline-id={group.id} hidden={collapsed && !(group.kind === 'content' && group.persistent)}>
                    {group.kind === 'content' ? group.content : <ToolGroup activities={group.activities} ended={ended} {...actions} />}
                </div>
            ))}
            {unplaced.length > 0 && (
                <div hidden={collapsed}>
                    <ToolGroup activities={unplaced} ended={ended} {...actions} />
                </div>
            )}
        </>
    );
}

export function ChatRunActivity({
    run,
    streaming,
    tools,
    timeline,
    answer,
    renderFinalText,
    inlineResults = false,
    failed = false,
    responseError,
    hasCompletion = false,
    showLinks = true,
    summarySave,
    durationMs,
    ...actions
}: Actions & {
    run?: { workId: string; requestId: string };
    streaming: boolean;
    tools: ChatMessageToolRow[];
    timeline: ChatTimelineItem[];
    answer: ReactNode;
    renderFinalText: (text: string) => ReactNode;
    inlineResults?: boolean;
    failed?: boolean;
    responseError?: string;
    hasCompletion?: boolean;
    showLinks?: boolean;
    summarySave?: { status: string; error?: string };
    durationMs?: number;
}) {
    const t = useTranslations('AgentRuns');
    const workId = run?.workId;
    const requestId = run?.requestId;
    const { data, isError } = useQuery({
        queryKey: ['chat-run-activity', workId, requestId],
        queryFn: run
            ? ({ signal }) =>
                  workRequest<Activity | null>(`/api/chat/run-activity?workId=${encodeURIComponent(run.workId)}&requestId=${encodeURIComponent(run.requestId)}`, undefined, signal)
            : skipToken,
        refetchInterval: query =>
            streaming || (query.state.data?.work?.status === 'active' && (query.state.data.work.metadata?.chatTurn as { requestId?: string } | undefined)?.requestId === requestId)
                ? 750
                : false,
    });
    const events = (data?.events ?? []).filter(event => event.toolName !== 'chat_progress');
    const turn = data?.work?.metadata?.chatTurn as { requestId?: string; summarySaved?: boolean; responseSaved?: boolean; startedAt?: string; finishedAt?: string } | undefined;
    const ended = !streaming && (!data?.work || data.work.status !== 'active' || turn?.requestId !== requestId);
    const saveFailed = summarySave?.status === 'failed' || events.some(event => event.toolName === 'dory_finish_work' && event.status === 'error' && !event.inputSummary?.report);
    const incomplete = saveFailed || (data?.work?.status === 'error' && turn && turn.requestId === requestId && turn.summarySaved === true && !turn.responseSaved);
    const interrupted = failed || incomplete || (turn?.requestId === requestId && data?.work?.status === 'error');
    const checkpointEntries = data?.checkpoints?.entries;
    const progress = checkpointEntries ?? data?.progress ?? [];
    const localItems: ChatTimelineItem[] = [];
    const localTools: ChatMessageToolRow[] = [];
    let finalText = checkpointEntries ? data?.progress?.findLast(entry => entry.phase === 'final')?.text : undefined;
    for (const entry of progress) {
        if (entry.kind === 'text') {
            if (entry.phase === 'final') finalText = entry.text;
            else if (entry.text) localItems.push({ id: entry.id, kind: 'content', content: <WorkAnswerMarkdown>{entry.text}</WorkAnswerMarkdown> });
        } else {
            const name = canonicalChatToolName(entry.toolName ?? '');
            const sourceId = events.find(event => event.eventId === entry.eventId)?.inputSummary?.toolCallId;
            const source = tools.find(tool => tool.toolCallId === sourceId);
            localTools.push({
                ...source,
                toolCallId: entry.id,
                toolName: name,
                state: entry.state === 'completed' ? 'output-available' : entry.state === 'failed' ? 'output-error' : 'input-available',
                content: source?.content ?? null,
            });
            localItems.push({ id: entry.id, kind: 'tool', toolCallId: entry.id });
            if (checkpointEntries && typeof sourceId === 'string') localItems.push(...timeline.filter(item => item.kind === 'content' && item.relatedToolCallId === sourceId));
        }
    }
    // Local call IDs are linked by the actual MCP response. Until then the CLI
    // lifecycle row is authoritative; don't show a second polling copy.
    const visibleEvents = checkpointEntries
        ? events.filter(event => checkpointEntries.some(entry => entry.eventId === event.eventId))
        : progress.length && !ended
          ? events.filter(
                event =>
                    progress.some(entry => entry.eventId === event.eventId) ||
                    event.inputSummary?.activitySource === 'automatic' ||
                    event.toolName === 'semantic_model_context' ||
                    event.toolName === 'knowledge_rules_loaded',
            )
          : events;
    const { items, tools: rows, fromMessages } = resolveChatTimeline(timeline, tools, localItems, localTools);
    const mappedEvents = fromMessages
        ? visibleEvents
        : visibleEvents.map(event => {
              const entry = progress.find(entry => entry.eventId === event.eventId && entry.kind === 'tool');
              return entry ? { ...event, inputSummary: { ...event.inputSummary, toolCallId: entry.id } } : event;
          });
    const count = buildChatTimeline(items, rows, mappedEvents).count;
    const hasProcess = items.length > 0 || count > 0;
    return (
        <>
            {(streaming || hasProcess) && (
                <ChatAnalysisProcess
                    streaming={streaming}
                    activityLabel={(() => {
                        const current = rows.findLast(row => ['input-available', 'input-streaming'].includes(row.state ?? ''));
                        return current
                            ? t(
                                  `Chat.Current.${current.toolName === 'queryAttachment' ? 'attachment' : ['updateWorkReport', 'createWorkReport', 'dory_finish_work'].includes(current.toolName) ? 'report' : current.toolName === 'chartBuilder' ? 'chart' : current.toolName === 'sqlRunner' ? 'query' : 'source'}`,
                              )
                            : undefined;
                    })()}
                    ended={ended}
                    failed={interrupted}
                    durationMs={run ? chatTurnDuration(durationMs, turn, run.requestId) : durationMs}
                    startedAt={turn && turn.requestId === requestId && turn.startedAt ? Date.parse(turn.startedAt) : undefined}
                    renderTimeline={
                        inlineResults
                            ? expanded => <ChatTimeline items={items} tools={rows} events={mappedEvents} ended={ended} collapsed={!expanded} workId={workId} {...actions} />
                            : undefined
                    }
                >
                    {isError && <p className="text-destructive">{t('Chat.LoadFailed')}</p>}
                    <ChatTimeline items={items} tools={rows} events={mappedEvents} ended={ended} workId={workId} {...actions} />
                </ChatAnalysisProcess>
            )}
            {showLinks && ended && data && hasProcess && (
                <div className="mb-3 flex flex-wrap gap-2">
                    <ChatLink href={data.runHref} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                        {t('Chat.ViewRun')}
                    </ChatLink>
                    {data.workspaceHref && (
                        <ChatLink href={data.workspaceHref} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
                            {t('Chat.OpenWorkspace')}
                        </ChatLink>
                    )}
                </div>
            )}
            {ended && incomplete && <p className="mb-3 text-sm text-muted-foreground">{t('Chat.Incomplete')}</p>}
            {finalText && !hasCompletion && !(inlineResults && fromMessages) ? renderFinalText(finalText) : answer}
            {workId && ended && !interrupted && <AppliedKnowledgeList citations={appliedFromEvents(events, workId).filter(item => item.requestId === requestId)} showQuery />}
            {finalText && responseError && !hasCompletion && (
                <p role="alert" className="text-sm text-destructive">
                    {responseError}
                </p>
            )}
        </>
    );
}

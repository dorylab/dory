'use client';

import { useQueries, type QueryClient } from '@tanstack/react-query';
import type { SqlHandoffHistoryEntry, SqlHandoffHistoryItem, SqlHandoffPreview } from '@dory/shared/types/sql-handoff';
import type { WorkProject } from '@dory/shared/types/work-project';
import type { UIMessage } from 'ai';
import { ChevronDown, FileDiff } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { useCurrentOrganizationAccess, useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import { Button } from '@/registry/new-york-v4/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/registry/new-york-v4/ui/collapsible';
import { SqlRevision } from './sql-revision';

type Handoff = { messageId: string; handoffId: string };
type Card = { items?: SqlHandoffHistoryItem[]; loading?: boolean; retry?: () => void };

function historyRequest(organizationId: string, chatId: string, messageIds: string[], signal: AbortSignal) {
    return executeActionClient<SqlHandoffHistoryEntry[]>(
        'work.listSqlHandoffHistory',
        { chatId, messageIds },
        { organizationId, signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) },
    );
}

// A network error can arrive after the user message and its handoff were committed.
export async function isHandoffBound(client: QueryClient, organizationId: string, chatId: string, messageId: string, handoffId: string) {
    return client.fetchQuery({
        queryKey: ['sql-handoff-bound', organizationId, chatId, messageId, handoffId],
        retry: false,
        gcTime: 0,
        staleTime: 0,
        queryFn: async ({ signal }) => {
            const [record] = await historyRequest(organizationId, chatId, [messageId], signal);
            return record?.available && record.messageId === messageId && record.handoffId === handoffId;
        },
    });
}

export type PendingSqlHandoff = { messageId: string; userId: string; preview: SqlHandoffPreview };

export function useSqlHandoffHistory(messages: UIMessage[], chatId: string, userId: string | undefined, project: WorkProject | undefined, pending: PendingSqlHandoff | null) {
    const organizationId = useOrganizationId();
    const access = useCurrentOrganizationAccess();
    const authorized = access.isSuccess && !!userId && userId === access.data.userId;
    const batches: Handoff[][] = [];
    const cards = new Map<string, Card>();
    for (const message of messages) {
        if (message.role !== 'user') continue;
        const handoffId = (message.metadata as { sqlHandoffId?: unknown } | undefined)?.sqlHandoffId;
        if (typeof handoffId !== 'string' || !handoffId) continue;
        if (!authorized) {
            cards.set(message.id, { loading: access.isPending });
            continue;
        }
        // Only the in-flight send may use the composer preview. A retained draft
        // or a previously visited conversation is never a history data source.
        if (
            pending?.messageId === message.id &&
            pending.userId === userId &&
            pending.preview.chatId === chatId &&
            pending.preview.projectId === (project?.id ?? null) &&
            pending.preview.handoffId === handoffId
        ) {
            cards.set(message.id, {
                items: pending.preview.evidence.items.map(({ title, sourceArtifactId, artifactId, original, result }) => ({
                    title,
                    sourceArtifactId,
                    artifactId,
                    resultSetId: result.resultSetId,
                    setIndex: result.setIndex,
                    originalSql: original.sql,
                    revisedSql: result.sql,
                    rowCount: result.rowCount,
                    resultAvailable: true,
                })),
            });
            continue;
        }
        if (!batches.length || batches[batches.length - 1].length === 50) batches.push([]);
        batches[batches.length - 1].push({ messageId: message.id, handoffId });
    }
    const queries = useQueries({
        queries: batches.map(batch => {
            const messageIds = batch.map(row => row.messageId);
            return {
                queryKey: [
                    'sql-handoff-history',
                    organizationId,
                    userId,
                    project?.id,
                    project?.revision,
                    chatId,
                    access.data?.permissions,
                    access.data?.sourceScope?.read,
                    messageIds,
                ],
                queryFn: ({ signal }: { signal: AbortSignal }) => historyRequest(organizationId, chatId, messageIds, signal),
                retry: false,
                gcTime: 0,
                staleTime: 0,
                refetchOnMount: 'always' as const,
                refetchOnWindowFocus: 'always' as const,
            };
        }),
    });
    batches.forEach((batch, index) => {
        const query = queries[index];
        for (const { messageId, handoffId } of batch) {
            // Do not show previously cached SQL during permission checks or after an error.
            if (query.isFetching || query.isPending) cards.set(messageId, { loading: true });
            else if (query.isError) cards.set(messageId, { retry: () => void query.refetch() });
            else {
                const record = query.data.find(row => row.messageId === messageId);
                cards.set(messageId, { items: record?.available && record.handoffId === handoffId ? record.items : undefined });
            }
        }
    });
    return cards;
}

export function SqlHandoffHistoryCard({ card }: { card?: Card }) {
    const t = useTranslations('SqlHandoff');
    if (!card) return null;
    const { loading, items, retry } = card;
    return (
        <Collapsible data-testid="sql-handoff-history" className="w-fit min-w-0 max-w-full rounded-lg border bg-card text-xs text-card-foreground">
            {items?.length ? (
                <>
                    <CollapsibleTrigger className="group/attachment flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-start font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                        <FileDiff className="size-4 shrink-0 text-muted-foreground" />
                        {t('Attachment', { count: items.length })}
                        <ChevronDown className="ms-auto size-3.5 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/attachment:rotate-180" />
                    </CollapsibleTrigger>
                    <CollapsibleContent className="grid w-[40rem] max-w-full min-w-0 gap-3 border-t p-3">
                        {items.map(item => (
                            <div key={item.resultSetId} className="min-w-0 space-y-2">
                                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-muted-foreground">
                                    <span className="min-w-0 wrap-anywhere">{item.title}</span>
                                    <span>{item.resultAvailable ? t('Result', { index: item.setIndex + 1, count: item.rowCount }) : t('ResultUnavailable')}</span>
                                </div>
                                <SqlRevision before={item.originalSql} after={item.revisedSql} />
                            </div>
                        ))}
                    </CollapsibleContent>
                </>
            ) : (
                <div role="status" className="flex items-center gap-2 px-3 py-2 text-muted-foreground">
                    {loading ? t('LoadingChanges') : t('HistoryUnavailable')}
                    {retry && (
                        <Button type="button" variant="outline" size="xs" onClick={retry}>
                            {t('Retry')}
                        </Button>
                    )}
                </div>
            )}
        </Collapsible>
    );
}

'use client';

import type { AgentWorkSummary } from '@dory/shared/types/agent-work';
import type { WorkReasoningEffort } from '@dory/shared/types/chat';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import type { WorkProject } from '@dory/shared/types/work-project';
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { useLocale } from 'next-intl';

import type { ChatSessionItem } from '@/app/(app)/[organization]/[connectionId]/chatbot/core/types';
import { workRequest } from '@/lib/work-documents/client';

import type { AgentConnection, AgentKnowledge } from './agent-scope-picker';

export type AgentSession = ChatSessionItem & {
    workModelConfigId?: string | null;
    workModelId?: string | null;
    workReasoningEffort?: WorkReasoningEffort | null;
    connectionId: string | null;
    activeDatabase?: string | null;
    scope: AnalysisScope | null;
    projectId?: string | null;
    projectSelection?: AnalysisScope | null;
    projectRevision?: number | null;
};

type WorkPage = {
    projects?: WorkProject[];
    connections?: AgentConnection[];
    models?: AgentKnowledge[];
    sessions: AgentSession[];
    works?: AgentWorkSummary[];
    recentIds?: string[];
    nextCursor?: string | null;
};

function refreshInterval(rows?: AgentWorkSummary[]) {
    if (rows?.some(work => work.status === 'running' || work.titlePending)) return 1500;
    return rows?.some(work => work.needsInput === 'approval' || work.unreadRequestId) ? 15000 : false;
}

function mergePages({ pages }: InfiniteData<WorkPage>): WorkPage {
    const first = pages[0];
    if (pages.length === 1) return first;
    // Project and pinned rows can also arrive on later pages. Keep their first position.
    const sessions = new Map<string, AgentSession>();
    const works = new Map<string, AgentWorkSummary>();
    const recentIds = new Set<string>();
    for (const page of pages) {
        for (const session of page.sessions) if (!sessions.has(session.id)) sessions.set(session.id, session);
        for (const work of page.works ?? []) if (!works.has(work.id)) works.set(work.id, work);
        for (const id of page.recentIds ?? []) recentIds.add(id);
    }
    return { ...first, sessions: [...sessions.values()], works: [...works.values()], recentIds: [...recentIds] };
}

type CachedList = WorkPage | { works: AgentWorkSummary[] };

export function updateWorkPages(client: QueryClient, organization: string, update: (page: CachedList) => CachedList) {
    client.setQueriesData<InfiniteData<CachedList> | CachedList>({ queryKey: ['data-agent', organization] }, data => {
        if (!data) return data;
        return 'pages' in data ? { ...data, pages: data.pages.map(update) } : update(data);
    });
}

export function useAgentSessions(organization: string, busy: boolean, candidateId?: string | null) {
    const locale = useLocale();
    const client = useQueryClient();
    const key = ['data-agent', organization, locale];
    const list = useInfiniteQuery({
        queryKey: key,
        initialPageParam: null as string | null,
        queryFn: ({ pageParam, signal }) => {
            if (!pageParam) return workRequest<WorkPage>('/api/data-agent', undefined, signal);
            // A running conversation refreshes the first page every 1.5s. Reuse inactive older pages between refreshes.
            return client.fetchQuery({
                queryKey: [...key, 'recents', pageParam],
                queryFn: ({ signal }) => workRequest<WorkPage>(`/api/data-agent?view=recents&cursor=${encodeURIComponent(pageParam)}`, undefined, signal),
                staleTime: query => refreshInterval(query.state.data?.works) || 60000,
                retry: false,
            });
        },
        getNextPageParam: page => page.nextCursor,
        select: mergePages,
        retry: false,
        refetchOnWindowFocus: 'always',
        refetchInterval: query => (busy ? 1500 : refreshInterval(query.state.data?.pages.flatMap(page => page.works ?? []))),
    });
    // A deep link or a search result may point beyond the last loaded page.
    const missing = Boolean(candidateId && list.hasNextPage && !list.data?.sessions.some(item => item.id === candidateId));
    const selected = useQuery({
        queryKey: [...key, 'session', candidateId],
        queryFn: ({ signal }) => workRequest<WorkPage>(`/api/data-agent?view=session&id=${encodeURIComponent(candidateId ?? '')}`, undefined, signal),
        enabled: missing,
        refetchInterval: query => refreshInterval(query.state.data?.works),
    });
    const page = list.data;
    const extra = missing && selected.data;
    const data = page && extra ? { ...page, sessions: [...page.sessions, ...extra.sessions], works: [...(page.works ?? []), ...(extra.works ?? [])] } : page;
    const loadingSelection = missing && selected.isPending;
    return {
        data,
        isPending: list.isPending || loadingSelection,
        isSuccess: Boolean(data) && !loadingSelection,
        error: (list.isFetchNextPageError ? null : list.error) ?? (missing ? selected.error : null),
        recents: {
            ids: page?.recentIds,
            searchKey: [...key, 'search'],
            hasMore: list.hasNextPage,
            fetching: list.isFetching,
            loading: list.isFetchingNextPage,
            failed: list.isFetchNextPageError,
            load: list.fetchNextPage,
        },
    };
}

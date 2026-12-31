'use client';

import type { UIMessage } from 'ai';
import type { Candidate, CandidateUpdate } from '@dory/shared/types/knowledge-candidate';
import type { KnowledgeTarget } from '@dory/shared/types/knowledge-object';
import { useMutation, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';

import { privateOptions } from './memory-client';

type Filter = { sourceKeys: string[]; preferences?: true } | { target: KnowledgeTarget; connectionId: string; knowledgeModelId: string | null } | { preferences: true };

export function useCandidateAccess() {
    const access = useCurrentOrganizationAccess();
    const member = access.isSuccess && access.data?.isMember ? access.data : undefined;
    const organizationId = member?.organizationId;
    const userId = member?.userId;
    const identity = ['private-insights', organizationId, userId] as const;
    const canRead = (id: string | null) =>
        !!member && (!id || !!(member.permissions.connection.read && member.permissions.data.read && (!member.sourceScope || member.sourceScope.read.includes(id))));
    return { member, organizationId, identity, canRead };
}

function listOptions(access: ReturnType<typeof useCandidateAccess>, filter: Filter) {
    const { member, identity, organizationId, canRead } = access;
    const connectionId = 'connectionId' in filter ? filter.connectionId : null;
    return {
        ...privateOptions,
        queryKey: [...identity, member?.sourceScope?.read, member?.permissions.knowledge.read, filter],
        enabled: canRead(connectionId),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
            executeActionClient<Candidate[]>('knowledge.listCandidates', filter, { organizationId, currentConnectionId: connectionId, signal }),
    };
}

// Source records are loaded privately, never serialized into chat messages or audit rows.
export function useSourceCandidates(sourceKeys: string[], preferencesOnly = false) {
    const access = useCandidateAccess();
    const filters: Filter[] = [];
    for (let i = 0; i < sourceKeys.length; i += 50) filters.push({ sourceKeys: sourceKeys.slice(i, i + 50), ...(preferencesOnly && { preferences: true as const }) });
    const queries = useQueries({ queries: filters.map(filter => listOptions(access, filter)) });
    const groups = new Map<string, Candidate[]>();
    queries.forEach((query, index) => {
        if (!query.isSuccess || !Array.isArray(query.data)) return;
        const keys = new Set(sourceKeys.slice(index * 50, index * 50 + 50));
        for (const entry of query.data) {
            if (!access.canRead(entry.connectionId) || entry.status !== 'pending' || (preferencesOnly && entry.kind !== 'preference')) continue;
            for (const key of entry.sourceKeys) {
                if (keys.has(key)) groups.set(key, [...(groups.get(key) ?? []), entry]);
            }
        }
    });
    return groups;
}

export function useCandidates(filter: Exclude<Filter, { sourceKeys: string[] }>) {
    const access = useCandidateAccess();
    const query = useQuery(listOptions(access, filter));
    const rows = query.isSuccess && Array.isArray(query.data) ? query.data.filter(entry => access.canRead(entry.connectionId)) : [];
    return { rows, query };
}

export function refreshCandidates(cache: QueryClient, organizationId?: string, userId?: string) {
    return cache.invalidateQueries({ queryKey: ['private-insights', organizationId, userId] });
}

export function useCandidateChange(candidate: Candidate) {
    const { member, organizationId } = useCandidateAccess();
    const cache = useQueryClient();
    return useMutation({
        ...privateOptions,
        mutationFn: (change: Omit<CandidateUpdate, 'id' | 'expectedRevision'>) =>
            executeActionClient<Candidate>('knowledge.updateCandidate', { ...change, id: candidate.id, expectedRevision: candidate.revision }, { organizationId }),
        onSettled: async (_result, _error, change) => {
            await refreshCandidates(cache, organizationId, member?.userId);
            if (change.action === 'associate') {
                await cache.invalidateQueries({ queryKey: ['knowledge-objects', organizationId, member?.userId, candidate.connectionId] });
            }
        },
    });
}

export function useMessageCandidates(messages: UIMessage[], busy: boolean, enabled: boolean | 'preferences') {
    const completed = enabled ? messages.filter((message, i) => message.role === 'assistant' && (!busy || i < messages.length - 1)) : [];
    const bySource = useSourceCandidates(
        completed.flatMap(message => ['work:' + message.id, 'handoff:' + message.id]),
        enabled === 'preferences',
    );
    return (messageId: string) => {
        const rows = [...(bySource.get('work:' + messageId) ?? []), ...(bySource.get('handoff:' + messageId) ?? [])];
        return rows.filter((entry, i) => rows.findIndex(other => other.id === entry.id) === i);
    };
}

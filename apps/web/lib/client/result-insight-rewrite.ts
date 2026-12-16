'use client';

import { useGuestAi } from '@/components/guest-ai';
import { useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import type { InsightRewriteRequest, InsightRewriteResponse } from './result-set-insights';

export function useResultInsightRewrite(request: InsightRewriteRequest | null, connectionId?: string | null) {
    const organizationId = useOrganizationId();
    const client = useQueryClient();
    const guestAi = useGuestAi();
    const key = ['result-insights', organizationId, connectionId, request] as const;
    const forceRefresh = useRef(false);
    const query = useQuery({
        queryKey: key,
        enabled: Boolean(guestAi.enabled && request && connectionId),
        staleTime: 0,
        refetchOnMount: 'always',
        retry: false,
        queryFn: async ({ signal }) => {
            const previous = client.getQueryData<InsightRewriteResponse | null>(key);
            const knownRevision = forceRefresh.current ? undefined : previous?.revision;
            forceRefresh.current = false;
            const result = await executeActionClient<InsightRewriteResponse | { unchanged: true } | null>(
                'ai.resultInsights',
                { ...request, connectionId, knownRevision },
                { currentConnectionId: connectionId, signal },
            );
            return result && 'unchanged' in result ? (previous ?? null) : result;
        },
    });
    async function refresh() {
        if (!(await guestAi.confirm())) return;
        forceRefresh.current = true;
        return query.refetch();
    }
    return { rewritten: query.isFetching || query.isError ? null : (query.data ?? null), loading: query.isFetching, refresh };
}

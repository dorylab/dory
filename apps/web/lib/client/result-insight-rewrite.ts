'use client';

import { useGuestAi } from '@/components/guest-ai';
import { aiErrorMessage } from '@/lib/ai/errors';
import { useAiAvailability, useAutomaticAi } from '@/lib/client/ai-availability';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import type { InsightRewriteRequest, InsightRewriteResponse } from './result-set-insights';

export function useResultInsightRewrite(request: InsightRewriteRequest | null, connectionId?: string | null) {
    const organizationId = useOrganizationId();
    const client = useQueryClient();
    const guestAi = useGuestAi();
    const automaticAi = useAutomaticAi('workspace-analysis');
    const { confirm, handleError } = useAiAvailability('workspace-analysis');
    const t = useTranslations('TableStats');
    const key = ['result-insights', organizationId, connectionId, request] as const;
    const forceRefresh = useRef(false);
    const query = useQuery({
        queryKey: key,
        meta: { silentError: true },
        enabled: Boolean(automaticAi && request && connectionId),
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
        if (!(await confirm({ toast: true }))) return;
        forceRefresh.current = true;
        const result = await query.refetch({ cancelRefetch: false });
        if (result.error && !handleError(result.error, { toast: true })) {
            toast.error(guestAi.message(aiErrorMessage(result.error)) || t('Insights failed'));
        }
        return result;
    }
    return { rewritten: query.isFetching || query.isError ? null : (query.data ?? null), loading: query.isFetching, refresh };
}

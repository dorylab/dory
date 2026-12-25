'use client';

import { useGuestAi } from '@/components/guest-ai';
import { aiErrorMessage } from '@/lib/ai/errors';
import { useAiAvailability } from '@/lib/client/ai-availability';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { executeActionClient } from '@/lib/actions/client';
import type { InsightRewriteRequest, InsightRewriteResponse } from './result-set-insights';

export function useResultInsightRewrite(request: InsightRewriteRequest | null, connectionId?: string | null) {
    const organizationId = useOrganizationId();
    const client = useQueryClient();
    const guestAi = useGuestAi();
    const { confirm, handleError } = useAiAvailability('workspace-analysis');
    const t = useTranslations('TableStats');
    const canGenerate = Boolean(connectionId && request && (request.facts.length || request.patterns.length || request.sampleRows?.length));
    const query = useQuery({
        queryKey: ['result-insights', organizationId, connectionId, request],
        meta: { silentError: true },
        // Generating a rewrite spends AI credits. Only the explicit button may start it.
        enabled: false,
        retry: false,
        queryFn: async ({ signal, queryKey }) => {
            // A result switch can cancel this query while the consent dialog is open.
            if (!canGenerate || !(await confirm({ toast: true })) || signal.aborted) {
                return client.getQueryData<InsightRewriteResponse | null>(queryKey) ?? null;
            }
            const result = await executeActionClient<InsightRewriteResponse | null>(
                'ai.resultInsights',
                { ...request, connectionId },
                { currentConnectionId: connectionId, signal },
            );
            if (!result && !signal.aborted) toast.error(t('Insights failed'));
            return result;
        },
    });

    async function refresh() {
        if (!canGenerate || query.isFetching) return;
        const result = await query.refetch({ cancelRefetch: false });
        if (result.error && !handleError(result.error, { toast: true })) {
            toast.error(guestAi.message(aiErrorMessage(result.error)) || t('Insights failed'));
        }
        return result;
    }
    return { rewritten: query.data ?? null, loading: query.isFetching, canGenerate, refresh };
}

'use client';

import { isDesktopRuntime } from '@dory/shared/runtime';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { getOrganizationBillingStatus } from '@/lib/billing/api';
import type { OrganizationPlan } from '@/lib/billing/types';
import { Badge } from '@/registry/new-york-v4/ui/badge';

export function useTeamPlan(teamId: string, userId?: string) {
    const query = useQuery({
        queryKey: ['team-plan', userId, teamId],
        queryFn: async () => (await getOrganizationBillingStatus(teamId)).plan,
        enabled: Boolean(teamId && userId),
        meta: { silentError: isDesktopRuntime() },
        networkMode: 'online',
        staleTime: 60_000,
        retry: false,
    });
    return query.isSuccess ? query.data : undefined;
}

export function TeamPlanBadge({ plan, id }: { plan?: OrganizationPlan; id?: string }) {
    const t = useTranslations('OrganizationSettings.Billing.Plan');
    if (plan !== 'hobby' && plan !== 'pro') return null;
    return (
        <Badge id={id} variant={plan === 'pro' ? 'default' : 'secondary'} className="h-4 px-1.5 py-0 text-[10px] leading-none">
            {t(plan === 'pro' ? 'Pro' : 'Hobby')}
        </Badge>
    );
}

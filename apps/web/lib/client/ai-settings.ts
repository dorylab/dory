'use client';

import { useParams } from 'next/navigation';
import { canManageAiSettings } from '@/lib/ai/availability';
import { authClient } from '@/lib/auth-client';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';

export function useAiSettings() {
    const { organization } = useParams<{ organization: string }>();
    const access = useCurrentOrganizationAccess();
    const { data: session } = authClient.useSession();
    const member = !access.isError && access.data?.isMember ? access.data : undefined;
    return {
        organization,
        userId: member?.userId,
        organizationId: member?.organizationId,
        href: `/${organization}/settings/ai`,
        canManage: canManageAiSettings(member, !session?.user || isAnonymousUser(session.user)),
    };
}

import { isDesktopRuntime } from '@dory/shared/runtime';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import QueryClientWrapper from '@/components/@dory/ui/query-client-wrapper/query-client-wrapper';
import { hasDesktopAnonymousRecovery } from '@/lib/auth/anonymous-recovery';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { getSessionFromRequest } from '@/lib/auth/session';
import WelcomePageClient from './page.client';

export default async function WelcomePage() {
    if (!isDesktopRuntime()) redirect('/sign-in');

    const session = await getSessionFromRequest();
    if (session && (!isAnonymousUser(session.user) || resolveCurrentOrganizationId(session))) redirect('/');

    return (
        <QueryClientWrapper>
            <WelcomePageClient pendingUserId={session?.user.id} canRecover={hasDesktopAnonymousRecovery(await headers())} />
        </QueryClientWrapper>
    );
}

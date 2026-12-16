import { isDesktopRuntime } from '@dory/shared/runtime';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import QueryClientWrapper from '@/components/@dory/ui/query-client-wrapper/query-client-wrapper';
import { getSessionFromRequest } from '@/lib/auth/session';
import { notFound, redirect } from 'next/navigation';
import CreateOrganizationClient from './page.client';

export default async function CreateOrganizationPage() {
    if (isDesktopRuntime()) notFound();
    const session = await getSessionFromRequest();
    if (!session || isAnonymousUser(session.user)) {
        redirect('/sign-in?callbackURL=%2Fcreate-organization');
    }

    return (
        <QueryClientWrapper key={session.user.id}>
            <CreateOrganizationClient />
        </QueryClientWrapper>
    );
}

import { redirect } from 'next/navigation';
import { signedOutPath } from '@/lib/auth/entry';
import { getAppBootstrapState } from '@/lib/server/app-bootstrap';
import SWRConfigWrapper from '@/components/@dory/ui/swr-config-wrapper';
import QueryClientWrapper from '@/components/@dory/ui/query-client-wrapper/query-client-wrapper';
import { UserLocaleSync } from '@/components/user-locale-sync';
import { SessionRecoverySync } from '@/components/session-recovery-sync';

export default async function AppRootLayout({ children }: { children: React.ReactNode }) {
    const bootstrap = await getAppBootstrapState();
    if (!bootstrap.session) redirect(signedOutPath());

    return (
        <SWRConfigWrapper>
            <QueryClientWrapper key={bootstrap.session.user.id}>
                <UserLocaleSync userId={bootstrap.session.user.id} />
                <SessionRecoverySync
                    initialUserId={bootstrap.session.user.id}
                    initialActiveOrganizationId={bootstrap.activeOrganizationId}
                    initialOrganizationId={bootstrap.organization?.id ?? null}
                />
                {children}
            </QueryClientWrapper>
        </SWRConfigWrapper>
    );
}

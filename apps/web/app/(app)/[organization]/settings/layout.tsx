import type { ReactNode } from 'react';

import { isBillingSettingsVisibleForServer } from '@dory/shared/runtime';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { getSessionFromRequest } from '@/lib/auth/session';
import { OrganizationSettingsShell } from './organization-settings-shell';

export default async function SettingsLayout({ children }: { children: ReactNode }) {
    const session = await getSessionFromRequest();
    return (
        <OrganizationSettingsShell userId={session?.user.id ?? ''} guest={!session?.user || isAnonymousUser(session.user)} showBilling={isBillingSettingsVisibleForServer()}>
            {children}
        </OrganizationSettingsShell>
    );
}

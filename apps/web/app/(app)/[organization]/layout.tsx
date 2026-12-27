import { WorkReportRollout } from '@/components/work-documents/work-report-rollout';
import { disabledWorkReportStages } from '@/lib/server/work-report-rollout';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import type { User } from 'better-auth';
import type React from 'react';
import { getAppBootstrapState } from '@/lib/server/app-bootstrap';
import { isPlatformAdmin } from '@/lib/server/platform-admin';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { signedOutPath } from '@/lib/auth/entry';
import { isServerAppsEnabled, isDesktopRuntime, isEnterpriseLicenseForServer } from '@dory/shared/runtime';
import { AppContentShell } from './components/app-sidebar/app-content-shell';
import { WorkspaceActivation } from './components/workspace-activation';
import { OrganizationAppShell } from './components/organization-app-shell';

export default async function TeamLayout({
    children,
    workspaceDrawer,
    settingsModal,
    params,
}: {
    children: React.ReactNode;
    workspaceDrawer: React.ReactNode;
    settingsModal: React.ReactNode;
    params: Promise<{ organization: string }>;
}) {
    const cookieStore = await cookies();
    const defaultOpen = cookieStore.get('sidebar_state')?.value !== 'false';
    const teamParam = (await params)?.organization;
    const bootstrap = await getAppBootstrapState({ organizationSlugOrId: teamParam });
    const session = bootstrap.session;

    if (!session) {
        redirect(signedOutPath());
    }

    const currentOrganizationId = bootstrap.activeOrganizationId;

    const organization = bootstrap.organization;
    if (!organization) {
        if (isDesktopRuntime()) redirect(currentOrganizationId ? '/' : signedOutPath());
        if (!currentOrganizationId && isAnonymousUser(session.user)) redirect('/sign-in');
        redirect('/create-organization');
    }

    if (organization.id !== currentOrganizationId) {
        return <WorkspaceActivation id={organization.id} name={organization.name} />;
    }

    return (
        <OrganizationAppShell
            serverApps={isServerAppsEnabled() && !isAnonymousUser(session.user) && (isPlatformAdmin(session) ? 'admin' : 'member')}
            defaultOpen={defaultOpen}
            initialUser={session.user as User}
            organizationId={organization.id}
            enterpriseLicense={isEnterpriseLicenseForServer()}
        >
            <WorkReportRollout disabled={disabledWorkReportStages()}>
                <AppContentShell settingsModal={settingsModal}>
                    {children}
                    {workspaceDrawer}
                </AppContentShell>
            </WorkReportRollout>
        </OrganizationAppShell>
    );
}

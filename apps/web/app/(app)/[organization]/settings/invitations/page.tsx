import { isDesktopRuntime } from '@dory/shared/runtime';
import { notFound, redirect } from 'next/navigation';

export default async function OrganizationSettingsInvitationsPage({ params }: { params: Promise<{ organization: string }> }) {
    if (isDesktopRuntime()) notFound();
    const { organization } = await params;

    redirect(`/${organization}/settings/members?tab=invitations`);
}

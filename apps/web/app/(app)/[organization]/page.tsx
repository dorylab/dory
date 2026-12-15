import { firstWorkspacePage } from '@/lib/organization/feature-navigation';
import { resolveOrganizationAccess } from '@/lib/server/authz';
import { redirect } from 'next/navigation';
import { getAppBootstrapState } from '@/lib/server/app-bootstrap';
import { signedOutPath } from '@/lib/auth/entry';

export default async function Page({ params }: { params: Promise<{ organization: string }> }) {
    const { organization } = await params;
    const bootstrap = await getAppBootstrapState({ organizationSlugOrId: organization });
    if (!bootstrap.session) redirect(signedOutPath());
    const access = bootstrap.organization && await resolveOrganizationAccess(bootstrap.organization.id, bootstrap.session.user.id);
    redirect(`/${bootstrap.organization?.slug ?? organization}/${firstWorkspacePage(access?.permissions)}`);
}

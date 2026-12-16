import { redirect } from 'next/navigation';
import { getAppBootstrapState } from '@/lib/server/app-bootstrap';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { signedOutPath } from '@/lib/auth/entry';

export default async function Page() {
    const bootstrap = await getAppBootstrapState();
    const session = bootstrap.session;

    if (!session) redirect(signedOutPath());
    const currentOrganizationId = bootstrap.activeOrganizationId;

    if (!currentOrganizationId) {
        const fallbackOrganization = bootstrap.organization;
        if (fallbackOrganization) {
            redirect(`/${fallbackOrganization.slug}`);
        }

        if (isAnonymousUser(session.user)) {
            redirect(signedOutPath());
        }

        redirect('/organization/accept-invitation');
    }

    redirect(`/${bootstrap.organization?.slug ?? currentOrganizationId}`);
}

import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { isLocalUser } from '@/lib/auth/local-user';
import { getSessionFromRequest } from '@/lib/auth/session';
import { getFirstOrganizationForUserState, getOrganizationBySlugOrIdState } from '@/lib/server/organization';

type SessionLike = Awaited<ReturnType<typeof getSessionFromRequest>>;

export type AppBootstrapOrganization = {
    id: string;
    slug: string;
    name: string;
} | null;

export type AppBootstrapState = {
    session: SessionLike;
    activeOrganizationId: string | null;
    organization: AppBootstrapOrganization;
};

export async function getAppBootstrapState(options?: { organizationSlugOrId?: string | null }): Promise<AppBootstrapState> {
    const session = await getSessionFromRequest();
    const activeOrganizationId = resolveCurrentOrganizationId(session);

    // A local sign-in may have succeeded just before workspace setup was interrupted.
    // Let the welcome page resume bootstrap without looking for a cloud organization.
    if (!session?.user?.id || (!activeOrganizationId && isLocalUser(session.user))) {
        return {
            session,
            activeOrganizationId,
            organization: null,
        };
    }

    const organizationState = options?.organizationSlugOrId
        ? await getOrganizationBySlugOrIdState(options.organizationSlugOrId, session.user.id)
        : activeOrganizationId
          ? await getOrganizationBySlugOrIdState(activeOrganizationId, session.user.id)
          : await getFirstOrganizationForUserState(session.user.id);

    return {
        session,
        activeOrganizationId,
        organization: organizationState.organization,
    };
}

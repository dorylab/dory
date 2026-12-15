import { headers } from 'next/headers';
import { boundDesktopSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { desktopWorkspaceAccess } from './desktop-workspace';
import { resolveLocalOrganizationAccess } from './authz.local';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { getSessionFromRequest } from '@/lib/auth/session';
import { fetchDesktopCloud } from '@/lib/server/desktop-cloud';
import { finalizeDesktopOrganizationAccessResult, type CloudOrganizationAccessAttempt, type DesktopOrganizationAccessResult } from './authz.desktop.shared';
import type { OrganizationAccess } from './types';

export type { DesktopOrganizationAccessResolution, DesktopOrganizationAccessResult } from './authz.desktop.shared';

async function fetchCloudOrganizationAccess(organizationId: string): Promise<CloudOrganizationAccessAttempt> {
    const cloudResponse = await fetchDesktopCloud(`/api/organization/access?organizationId=${encodeURIComponent(organizationId)}`);

    console.log('[authz][desktop] fetchCloudOrganizationAccess:start', {
        organizationId,
        cloudState: cloudResponse.state,
        cloudBaseUrl: cloudResponse.baseUrl,
    });

    if (cloudResponse.state !== 'available') {
        return { status: cloudResponse.state };
    }

    const { response } = cloudResponse;

    console.log('[authz][desktop] fetchCloudOrganizationAccess:response', {
        organizationId,
        status: response.status,
        ok: response.ok,
    });

    if (response.status === 401 || response.status === 403) {
        return { status: 'denied' };
    }

    if (!response.ok) {
        return { status: 'unreachable' };
    }

    const payload = (await response.json().catch(() => null)) as { code?: number; data?: { access?: OrganizationAccess | null } } | null;

    if (payload?.code !== 0) {
        return { status: 'denied' };
    }

    if (!payload.data?.access?.isMember) {
        return { status: 'denied' };
    }

    return {
        status: 'granted',
        access: {
            ...payload.data.access,
            sourceScope: null,
            source: 'desktop_cloud',
        },
    };
}

export async function resolveDesktopOrganizationAccessResult(organizationId: string, userId: string): Promise<DesktopOrganizationAccessResult> {
    const session = await getSessionFromRequest();
    const sessionUserId = session?.user?.id ?? null;
    const activeOrganizationId = resolveCurrentOrganizationId(session);
    if (sessionUserId !== userId || activeOrganizationId !== organizationId) {
        return { status: sessionUserId ? 'denied' : 'unauthenticated', access: null };
    }
    const snapshot = boundDesktopSnapshot(await headers());
    const localAccess = snapshot
        ? desktopWorkspaceAccess(snapshot, organizationId, userId)
        : isAnonymousUser(session?.user)
          ? await resolveLocalOrganizationAccess(organizationId, userId)
          : null;
    if (localAccess) return { status: 'granted_locally', access: localAccess };
    if (!snapshot && isAnonymousUser(session?.user)) return { status: 'denied', access: null };
    return finalizeDesktopOrganizationAccessResult({
        organizationId,
        userId,
        sessionUserId,
        activeOrganizationId,
        cloudAttempt: await fetchCloudOrganizationAccess(organizationId),
    });
}

export async function resolveDesktopOrganizationAccess(organizationId: string, userId: string): Promise<OrganizationAccess | null> {
    const result = await resolveDesktopOrganizationAccessResult(organizationId, userId);
    return result.access;
}

export async function resolveDesktopCloudActionAccess(organizationId: string, userId: string) {
    const session = await getSessionFromRequest();
    if (session?.user.id !== userId || resolveCurrentOrganizationId(session) !== organizationId || isAnonymousUser(session.user)) return null;
    const snapshot = boundDesktopSnapshot(await headers());
    const cloudId = snapshot ? snapshot.activeOrganizationId : organizationId;
    if (!cloudId) return null;
    const result = await fetchCloudOrganizationAccess(cloudId);
    if (result.status !== 'granted' || result.access.userId !== userId || result.access.organizationId !== cloudId) return null;
    // Authorization is live, execution remains scoped to this account's device workspace.
    return { ...result.access, organizationId, organization: snapshot?.localWorkspace ?? result.access.organization };
}

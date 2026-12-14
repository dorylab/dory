import type { DesktopAuthSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { canManageOrganizationBilling } from './authz';

// The local workspace may have a different ID and slug from the organization paying for the plan.
export function resolveDesktopBillingTarget(snapshot: DesktopAuthSnapshot | null, route: string) {
    const workspace = snapshot?.localWorkspace;
    if (!snapshot?.sessionBinding || snapshot.user.isAnonymous || !workspace || (route !== workspace.slug && route !== workspace.id)) return null;

    const { organization, activeOrganizationId, access, user } = snapshot;
    if (!organization?.slug || !activeOrganizationId || organization.id !== activeOrganizationId) return null;

    // Only controls visibility. The cloud checks membership and authorizes each billing request.
    const canManage = Boolean(access?.isMember && access.userId === user.id && access.organizationId === organization.id && canManageOrganizationBilling(access.role));
    return { id: organization.id, slug: organization.slug, canManage };
}

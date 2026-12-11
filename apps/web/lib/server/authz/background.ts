import type { DBService } from '@dory/database';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { hasCapability, type OrganizationCapability } from '@dory/shared/types/organization';
import { readDesktopAuthSnapshot } from '../../auth/desktop-auth-snapshot';
import { desktopWorkspaceAccess } from './desktop-workspace';
import { resolveDesktopTicketAccess } from './desktop-ticket-client';

export async function resolveBackgroundAccess(db: DBService, organizationId: string, userId: string) {
    if (isDesktopRuntime() || process.env.DORY_STORAGE_PROFILE === 'desktop') {
        const snapshot = readDesktopAuthSnapshot();
        if (snapshot?.localWorkspace && snapshot.user.id === userId) return desktopWorkspaceAccess(snapshot, organizationId, userId);
        const guest = await db.organizations.resolveAnonymousAccess(organizationId, userId);
        if (guest) return guest;
        return resolveDesktopTicketAccess(organizationId, userId);
    }
    return db.organizations.resolveAccess(organizationId, userId);
}

export async function requireBackgroundPermission(db: DBService, organizationId: string, userId: string | null, ...capabilities: OrganizationCapability[]) {
    const access = userId && (await resolveBackgroundAccess(db, organizationId, userId));
    if (!access || !capabilities.every(capability => hasCapability(access.permissions, capability))) throw new Error('Organization access denied.');
}

export async function requireBackgroundSource(
    db: DBService,
    organizationId: string,
    userId: string | null,
    connectionId: string | null,
    level: 'read' | 'write',
    ...capabilities: OrganizationCapability[]
) {
    const access = userId ? await resolveBackgroundAccess(db, organizationId, userId) : null;
    if (
        !access ||
        !capabilities.every(capability => hasCapability(access.permissions, capability)) ||
        (!isDesktopRuntime() && access.sourceScope && (!connectionId || !access.sourceScope[level].includes(connectionId)))
    ) {
        throw new Error('Data source access denied.');
    }
}

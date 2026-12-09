import type { DBService } from '@dory/database';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { hasCapability, type OrganizationCapability } from '@dory/shared/types/organization';
import { resolveDesktopTicketAccess } from './desktop-ticket-client';

export async function resolveBackgroundAccess(db: DBService, organizationId: string, userId: string) {
    return isDesktopRuntime() || process.env.DORY_STORAGE_PROFILE === 'desktop'
        ? resolveDesktopTicketAccess(organizationId, userId)
        : db.organizations.resolveAccess(organizationId, userId);
}

export async function requireBackgroundPermission(db: DBService, organizationId: string, userId: string | null, ...capabilities: OrganizationCapability[]) {
    const access = userId && (await resolveBackgroundAccess(db, organizationId, userId));
    if (!access || !capabilities.every(capability => hasCapability(access.permissions, capability))) throw new Error('Organization access denied.');
}

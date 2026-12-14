import { getDBService } from '@dory/database';
import type { OrganizationAccess } from './types';

export async function resolveLocalOrganizationAccess(organizationId: string, userId: string): Promise<OrganizationAccess | null> {
    const db = await getDBService();
    const access = await db.organizations.resolveAccess(organizationId, userId);
    if (access) return access;
    const organization = await db.organizations.getOrganizationBySlugOrId(organizationId);
    return organization && organization.id !== organizationId ? db.organizations.resolveAccess(organization.id, userId) : null;
}

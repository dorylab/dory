import { shouldProxyAuthRequest } from '@/lib/auth/auth-proxy';
import { resolveDesktopOrganizationAccess } from './authz.desktop';
import { resolveLocalOrganizationAccess } from './authz.local';
import type { OrganizationAccess } from './types';

export type { OrganizationAccess, OrganizationAccessRole } from './types';
export type { DesktopOrganizationAccessResolution } from './authz.desktop';

export function resolveOrganizationAccess(organizationId: string, userId: string): Promise<OrganizationAccess | null> {
    return shouldProxyAuthRequest() ? resolveDesktopOrganizationAccess(organizationId, userId) : resolveLocalOrganizationAccess(organizationId, userId);
}

export function canReadWorkspace(access: Pick<OrganizationAccess, 'isMember' | 'permissions'> | null): boolean {
    return Boolean(access?.isMember && access.permissions.workspace.read);
}

export function canWriteWorkspace(access: Pick<OrganizationAccess, 'isMember' | 'permissions'> | null): boolean {
    return Boolean(access?.isMember && access.permissions.workspace.write);
}

export function canManageConnections(access: Pick<OrganizationAccess, 'isMember' | 'permissions'> | null): boolean {
    return Boolean(
        access?.isMember &&
            (access.permissions.connection.create ||
                access.permissions.connection.update ||
                access.permissions.connection.delete),
    );
}

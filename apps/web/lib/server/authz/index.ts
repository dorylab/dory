import { shouldProxyAuthRequest } from '@/lib/auth/auth-proxy';
import { resolveDesktopDirectoryAccess, resolveDesktopOrganizationAccess } from './authz.desktop';
import { resolveLocalOrganizationAccess } from './authz.local';
import type { OrganizationAccess } from './types';

export type { OrganizationAccess, OrganizationAccessRole } from './types';
export type { DesktopOrganizationAccessResolution } from './authz.desktop';

export function resolveOrganizationAccess(organizationId: string, userId: string): Promise<OrganizationAccess | null> {
    return shouldProxyAuthRequest() ? resolveDesktopOrganizationAccess(organizationId, userId) : resolveLocalOrganizationAccess(organizationId, userId);
}

export function resolveOrganizationDirectoryAccess(organizationId: string, userId: string) {
    return shouldProxyAuthRequest() ? resolveDesktopDirectoryAccess(organizationId, userId) : resolveLocalOrganizationAccess(organizationId, userId);
}

export function canReadWork(access: Pick<OrganizationAccess, 'isMember' | 'permissions'> | null): boolean {
    return Boolean(access?.isMember && access.permissions.work?.read);
}

export function canWriteReport(access: Pick<OrganizationAccess, 'isMember' | 'permissions'> | null): boolean {
    return Boolean(access?.isMember && access.permissions.report?.write);
}

export function canManageConnections(access: Pick<OrganizationAccess, 'isMember' | 'permissions'> | null): boolean {
    return Boolean(
        access?.isMember &&
            (access.permissions.connection.create ||
                access.permissions.connection.update ||
                access.permissions.connection.delete),
    );
}

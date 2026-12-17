import type { OrganizationAccess } from './types';

export function canManageResultSetStorage(access: OrganizationAccess | null): boolean {
    return Boolean(access?.isMember && (access.permissions.organization.update || (access.source === 'local' && access.isDeviceWorkspace)));
}

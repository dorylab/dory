import { organizationPermissionMap, organizationStatements } from '@dory/shared/types/organization';
import type { DesktopAuthSnapshot } from '../../auth/desktop-auth-snapshot';
import type { OrganizationAccess } from './types';

export function desktopWorkspaceAccess(snapshot: DesktopAuthSnapshot, organizationId: string, userId: string): OrganizationAccess | null {
    const workspace = snapshot.localWorkspace;
    if (!workspace || !snapshot.sessionBinding || workspace.id !== organizationId || snapshot.user.id !== userId) return null;
    return {
        source: 'local',
        isDeviceWorkspace: true,
        sourceScope: null,
        organizationId,
        userId,
        organization: workspace,
        isMember: true,
        // Ownership is local to this account's device workspace. Cloud grants stay separate.
        role: snapshot.user.isAnonymous ? null : 'owner',
        permissions: organizationPermissionMap({
            ...organizationStatements,
            organization: ['read'],
            member: [],
            ac: [],
            invitation: [],
            billing: [],
        }),
    };
}

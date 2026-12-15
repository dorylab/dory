import { organizationPermissionMap, organizationStatements } from '@dory/shared/types/organization';
import type { DesktopAuthSnapshot } from '../../auth/desktop-auth-snapshot';
import type { OrganizationAccess } from './types';

export function desktopWorkspaceAccess(snapshot: DesktopAuthSnapshot, organizationId: string, userId: string): OrganizationAccess | null {
    const workspace = snapshot.localWorkspace;
    if (!workspace || !snapshot.sessionBinding || workspace.id !== organizationId || snapshot.user.id !== userId) return null;
    return {
        source: 'local',
        sourceScope: null,
        organizationId,
        userId,
        organization: workspace,
        isMember: true,
        role: null,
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

import { getRuntimeForServer } from '@dory/shared/runtime';
import { resolveOrganizationAccess } from '../authz';
import { appPermissions } from './permissions';

export async function isDockerAppAdmin(organizationId: string | null, userId: string) {
    if (!organizationId || getRuntimeForServer() !== 'docker') return false;
    const access = await resolveOrganizationAccess(organizationId, userId);
    return access?.organizationId === organizationId && access.userId === userId && appPermissions(access).dockerAdmin;
}

import { createAccessControl } from 'better-auth/plugins';
import { builtinGrants, organizationStatements } from '@dory/shared/types/organization';

export { getOrganizationPermissionMap } from '@dory/shared/types/organization';
export const organizationAc = createAccessControl(organizationStatements);
export const organizationRoles = {
    owner: organizationAc.newRole(builtinGrants.owner),
    admin: organizationAc.newRole(builtinGrants.admin),
    member: organizationAc.newRole(builtinGrants.member),
    dataAnalyst: organizationAc.newRole(builtinGrants.dataAnalyst),
    viewer: organizationAc.newRole(builtinGrants.viewer),
};

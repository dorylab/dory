import { coversSourcePolicy } from '@dory/shared/types/source-scope';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { NextRequest } from 'next/server';
import { withUserHandler } from '@/app/api/utils/with-organization-handler';
import { proxyCloudRequest, shouldProxyCloudRequest } from '@/lib/auth/auth-proxy';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { builtinGrants, validCustomGrants, type OrganizationGrants, type OrganizationPermissionResource } from '@dory/shared/types/organization';

const list = withUserHandler(async ({ req, session, db, userId }) => {
    const org = resolveCurrentOrganizationId(session);
    if (!org || org !== req.nextUrl.searchParams.get('organizationId')) return Response.json({ message: 'Organization changed' }, { status: 409 });
    const access = await db.organizations.resolveAccess(org, userId);
    if (!access) return Response.json({ message: 'Forbidden' }, { status: 403 });
    const { permissions } = access;
    const [custom, usage, policies] = await Promise.all([
        db.organizations.listRoles(org),
        permissions.ac.read ? db.organizations.listRoleUsage(org) : [],
        db.organizations.listSourcePolicies(org),
    ]);
    const roles = [
        ...Object.entries(builtinGrants).map(([role, permission]) => ({ role, permission: permission as OrganizationGrants, builtin: true })),
        ...custom.flatMap(row => {
            const permission: unknown = JSON.parse(row.permission);
            return validCustomGrants(permission) ? [{ id: row.id, role: row.role, permission, builtin: false }] : [];
        }),
    ];
    return Response.json(
        roles.flatMap(role => {
            const manageable =
                role.role !== 'owner' &&
                coversSourcePolicy(policies.get(access.role) ?? { mode: 'none' }, policies.get(role.role) ?? { mode: 'none' }) &&
                Object.entries(role.permission).every(([key, grants]) => {
                    const allowed: Record<string, boolean> = permissions[key as OrganizationPermissionResource];
                    return grants.every(action => allowed[action]);
                });
            const assignable = manageable && (role.builtin || process.env.DORY_CUSTOM_ROLE_ASSIGNMENT_ENABLED !== 'false');
            if (!permissions.ac.read && !(manageable && (permissions.member.update || permissions.invitation.create))) return [];
            return [{ ...role, manageable, assignable, count: usage.find(item => item.role === role.role)?.count ?? 0 }];
        }),
    );
});

export function GET(req: NextRequest) {
    if (isDesktopRuntime()) return new Response(null, { status: 404 });
    return shouldProxyCloudRequest() ? proxyCloudRequest(req) : list(req);
}

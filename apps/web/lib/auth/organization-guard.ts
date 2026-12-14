import { coversSourcePolicy } from '@dory/shared/types/source-scope';
import { APIError } from 'better-auth/api';
import { getDBService } from '@dory/database';
import { builtinGrants, isBuiltinRole, validCustomGrants, validRoleKey, type OrganizationPermissionMap } from '@dory/shared/types/organization';

const mutations = new Set([
    'invite-member',
    'add-member',
    'update-member-role',
    'remove-member',
    'leave',
    'accept-invitation',
    'cancel-invitation',
    'create-role',
    'update-role',
    'delete-role',
    'update',
    'delete',
]);
function forbidden(): never {
    throw new APIError('FORBIDDEN', { message: 'This operation exceeds your team permissions.' });
}
function invalid(): never {
    throw new APIError('BAD_REQUEST', { message: 'Invalid team role or target.' });
}

type Session = { user: { id: string }; session: { activeOrganizationId?: unknown } };
export async function guardOrganizationOperation(
    path: string,
    body: Record<string, unknown> | undefined,
    query: Record<string, unknown> | undefined,
    getSession: () => Promise<Session | null>,
) {
    const op = path.slice('/organization/'.length);
    const directory = op === 'list-members' || op === 'get-full-organization';
    if (!mutations.has(op) && !directory && op !== 'list-invitations') return;
    const session = await getSession();
    if (!session) throw new APIError('UNAUTHORIZED');
    const db = (await getDBService()).organizations;
    const input = body ?? {};
    const invite = typeof input.invitationId === 'string' ? await db.getInvitation(input.invitationId) : undefined;
    const requested = input.organizationId ?? query?.organizationId ?? session.session.activeOrganizationId;
    const org = invite?.organizationId ?? requested;
    if (typeof org !== 'string') return invalid();
    if (query?.organizationSlug) {
        const selected = await db.getOrganizationBySlugOrId(String(query.organizationSlug));
        if (selected?.id !== org) forbidden();
    }
    const userId = session.user.id;
    const assigning = ['invite-member', 'add-member', 'update-member-role', 'accept-invitation'].includes(op);
    const assignedRole = op === 'accept-invitation' ? invite?.role : input.role;
    if (assigning && typeof assignedRole === 'string' && !isBuiltinRole(assignedRole) && process.env.DORY_CUSTOM_ROLE_ASSIGNMENT_ENABLED === 'false') {
        throw new APIError('FORBIDDEN', { message: 'Custom role assignment is temporarily disabled.' });
    }
    if (op === 'accept-invitation') {
        if (!invite || !validRoleKey(invite.role) || invite.role === 'owner') invalid();
        if (!isBuiltinRole(invite.role) && !(await db.getRole(org, invite.role))) invalid();
    }
    const access = await db.resolveAccess(org, op === 'accept-invitation' ? invite!.inviterId : userId);
    if (!access) return forbidden();
    const permissions = access.permissions;
    if (directory && !permissions.member.read) forbidden();
    if (op === 'list-invitations') {
        if (!permissions.invitation.read) forbidden();
        return db.listInvitations(org);
    }
    if (op === 'delete' && access.role !== 'owner') forbidden();
    if (op === 'leave' && access.role === 'owner') forbidden();
    if (op === 'update' && !permissions.organization.update) forbidden();
    if (['create-role', 'update-role', 'delete-role'].includes(op)) {
        if (access.role !== 'admin' && access.role !== 'owner') forbidden();
        if (op === 'delete-role') {
            const role = typeof input.roleName === 'string' ? await db.getRole(org, input.roleName) : (await db.listRoles(org)).find(role => role.id === input.roleId);
            if (!role) invalid();
            if (await db.roleInUse(org, role.role)) throw new APIError('CONFLICT', { message: 'Reassign members and revoke pending invitations before deleting this role.' });
        }
        if (op === 'create-role' && (!validRoleKey(input.role) || isBuiltinRole(input.role) || !validCustomGrants(input.permission))) invalid();
        if (op === 'update-role') {
            const data = input.data as { roleName?: unknown; permission?: unknown } | undefined;
            if (!data || data.roleName !== undefined || !validCustomGrants(data.permission)) invalid();
        }
    }
    async function canDelegate(role: unknown) {
        if (!validRoleKey(role) || role === 'owner') forbidden();
        if (access?.sourceScope && role !== access.role) {
            const [actor, target] = await Promise.all([db.getSourcePolicy(org as string, access.role), db.getSourcePolicy(org as string, role)]);
            if (!coversSourcePolicy(actor, target)) forbidden();
        }
        const grants = isBuiltinRole(role) ? builtinGrants[role] : JSON.parse((await db.getRole(org as string, role))?.permission ?? 'null');
        if (!isBuiltinRole(role) && !validCustomGrants(grants)) invalid();
        for (const [key, actions] of Object.entries(grants)) {
            const allowed: Record<string, boolean> = permissions[key as keyof OrganizationPermissionMap];
            if (!(actions as string[]).every(action => allowed?.[action] === true)) forbidden();
        }
    }
    if (op === 'accept-invitation') {
        if (!permissions.invitation.create) forbidden();
        await canDelegate(invite!.role);
        return;
    }
    if (op === 'invite-member' || op === 'add-member' || op === 'update-member-role') await canDelegate(input.role);
    if (op === 'add-member' && !permissions.member.create) forbidden();
    if (op === 'invite-member' && typeof input.email === 'string') {
        const pending = await db.pendingInvitation(org, input.email);
        if (pending) await canDelegate(pending.role);
    }
    if (op === 'cancel-invitation' && invite) await canDelegate(invite.role);
    if (op === 'update-member-role' || op === 'remove-member') {
        const target = await db.findMember(org, String(input.memberId ?? input.memberIdOrEmail));
        if (!target || target.userId === userId) forbidden();
        await canDelegate(target.role);
    }
}

import { and, eq, isNull, or } from 'drizzle-orm';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { sourceLevel } from '@dory/shared/types/source-scope';
import { canUploadFiles } from '@dory/shared/utils/upload-account';
import type { DbExecutor } from '../../../types';
import { connections, organizationMembers, organizations, roleSourcePolicies, uploadedSources, user } from '../../schemas';
import { sourceDirectory } from '../organization/source-access';

export async function uploadActor(db: DbExecutor, organizationId: string, userId: string, lock = false) {
    const m = organizationMembers;
    const query = db
        .select({ memberId: m.id, role: m.role, owner: organizations.ownerUserId, email: user.email, isAnonymous: user.isAnonymous })
        .from(m)
        .innerJoin(user, eq(user.id, m.userId))
        .innerJoin(organizations, eq(m.organizationId, organizations.id))
        .where(and(eq(m.organizationId, organizationId), eq(m.userId, userId), or(isNull(m.status), eq(m.status, 'active'))));
    // Role and source-tag changes lock the organization for update. Keep
    // both the membership and the policy stable until publication commits.
    const [actor] = await (lock ? query.for('share') : query);
    const canManage = actor?.role === 'admin' || (actor?.role === 'owner' && actor.owner === userId);
    if (!actor || !canUploadFiles(actor) || (!canManage && actor.role !== 'member')) throw new DatabaseError('File upload access denied.', 403);
    return { memberId: actor.memberId, canManage };
}

export async function uploadTarget(db: DbExecutor, organizationId: string, userId: string, connectionId: string, lock = false) {
    const actor = await uploadActor(db, organizationId, userId, lock);
    const u = uploadedSources;
    const query = db
        .select({ source: u, name: connections.name, path: connections.path })
        .from(u)
        .innerJoin(connections, eq(connections.id, u.connectionId))
        .where(and(eq(connections.organizationId, organizationId), eq(u.connectionId, connectionId), isNull(connections.deletedAt)));
    const [row] = await (lock ? query.for('update', { of: u }) : query);
    if (!row || (!actor.canManage && row.source.memberId !== actor.memberId)) throw new DatabaseError('File upload access denied.', 403);

    // A role's explicit read grant takes precedence over the uploader's
    // replacement capability. Never widen the SQL write scope.
    let readOnly = row.source.locked || row.source.tables.some(table => table.sourceFile !== undefined);
    if (!actor.canManage) {
        const [role] = await db
            .select()
            .from(roleSourcePolicies)
            .where(and(eq(roleSourcePolicies.organizationId, organizationId), eq(roleSourcePolicies.role, 'member')));
        if (role?.policy.mode === 'rules') {
            const descriptor = (await sourceDirectory(db, organizationId)).sources.find(s => s.id === connectionId);
            if (!descriptor || sourceLevel(role.policy, descriptor) === 'read') readOnly = true;
        }
    }
    return { ...actor, ...row, canReplace: !readOnly };
}

import { and, eq, isNull, or, inArray } from 'drizzle-orm';
import type { PostgresDBClient } from '@dory/shared';
import { isBuiltinRole, validCustomGrants, type OrganizationGrants } from '@dory/shared/types/organization';
import type { SourceDirectory, SourcePolicy } from '@dory/shared/types/source-scope';
import { isPluginConnection } from '@getdory/app-protocol';
import {
    appConnections,
    appSourceTagAssignments,
    connections,
    organizationMembers,
    organizationRole,
    organizations,
    roleSourcePolicies,
    sourceAccessTags,
    sourceTagAssignments,
} from '../../schemas';

type Reader = Pick<PostgresDBClient, 'select'>;

export async function sourceDirectory(db: Reader, organizationId: string): Promise<SourceDirectory> {
    const rows = await db
        .select({ id: connections.id, name: connections.name, type: connections.type, environment: connections.environment, tagId: sourceAccessTags.id })
        .from(connections)
        .leftJoin(sourceTagAssignments, eq(sourceTagAssignments.connectionId, connections.id))
        .leftJoin(sourceAccessTags, and(eq(sourceAccessTags.id, sourceTagAssignments.tagId), eq(sourceAccessTags.organizationId, organizationId)))
        .where(and(eq(connections.organizationId, organizationId), isNull(connections.deletedAt)))
        .unionAll(
            db
                .select({ id: appConnections.id, name: appConnections.name, type: appConnections.driverId, environment: appConnections.environment, tagId: sourceAccessTags.id })
                .from(appConnections)
                .leftJoin(appSourceTagAssignments, eq(appSourceTagAssignments.connectionId, appConnections.id))
                .leftJoin(sourceAccessTags, and(eq(sourceAccessTags.id, appSourceTagAssignments.tagId), eq(sourceAccessTags.organizationId, organizationId)))
                .where(eq(appConnections.organizationId, organizationId)),
        )
        .orderBy(connections.name);
    const tags = await db
        .select({ id: sourceAccessTags.id, name: sourceAccessTags.name })
        .from(sourceAccessTags)
        .where(eq(sourceAccessTags.organizationId, organizationId))
        .orderBy(sourceAccessTags.name);
    const sources = new Map<string, SourceDirectory['sources'][number]>();
    for (const { id, name, type, environment, tagId } of rows) {
        const source = sources.get(id) ?? { id, name, type, environment, tagIds: [] };
        if (tagId) source.tagIds.push(tagId);
        sources.set(id, source);
    }
    return { sources: [...sources.values()], tags };
}

export type ScopeChange =
    | { action: 'policy'; role: string; roleId?: string; permission?: OrganizationGrants; policy: SourcePolicy }
    | { action: 'createTag'; name: string }
    | { action: 'deleteTag'; id: string }
    | { action: 'assignTags'; connectionId: string; tagIds: string[] };

export class SourceAccessError extends Error {
    constructor(
        message: string,
        readonly status = 400,
    ) {
        super(message);
    }
}

export async function changeSourceAccess(db: PostgresDBClient, organizationId: string, actorId: string, change: ScopeChange) {
    await db.transaction(async tx => {
        await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, organizationId)).for('update');
        const [actor] = await tx
            .select({ id: organizationMembers.id })
            .from(organizationMembers)
            .where(
                and(
                    eq(organizationMembers.organizationId, organizationId),
                    eq(organizationMembers.userId, actorId),
                    inArray(organizationMembers.role, ['owner', 'admin']),
                    or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active')),
                ),
            )
            .for('share');
        if (!actor) throw new SourceAccessError('Team administrator permission required.', 403);
        const directory = await sourceDirectory(tx, organizationId);
        const sourceIds = new Set(directory.sources.map(s => s.id));
        const tagIds = new Set(directory.tags.map(t => t.id));
        switch (change.action) {
            case 'policy': {
                const { role, policy } = change;
                if (role === 'owner' || role === 'admin') throw new SourceAccessError('This role has full access.');
                if (change.permission !== undefined && (isBuiltinRole(role) || !validCustomGrants(change.permission))) {
                    throw new SourceAccessError('Invalid custom role permissions.');
                }
                if (!isBuiltinRole(role)) {
                    const [custom] = await tx
                        .select({ id: organizationRole.id })
                        .from(organizationRole)
                        .where(and(eq(organizationRole.role, role), eq(organizationRole.organizationId, organizationId)))
                        .for('share');
                    if (!custom || (change.roleId && change.roleId !== custom.id)) throw new SourceAccessError('Unknown role.', 409);
                    if (change.permission !== undefined) {
                        await tx
                            .update(organizationRole)
                            .set({ permission: JSON.stringify(change.permission), updatedAt: new Date() })
                            .where(eq(organizationRole.id, custom.id));
                    }
                }
                if (policy.mode === 'rules' && policy.rules.some(r => r.connectionIds.some(id => !sourceIds.has(id)) || r.tagIds.some(id => !tagIds.has(id)))) {
                    throw new SourceAccessError('Unknown data source or tag.');
                }
                await tx
                    .insert(roleSourcePolicies)
                    .values({ organizationId, role, policy })
                    .onConflictDoUpdate({
                        target: [roleSourcePolicies.organizationId, roleSourcePolicies.role],
                        set: { policy },
                    });
                break;
            }
            case 'createTag':
                if (directory.tags.some(tag => tag.name === change.name)) throw new SourceAccessError('Tag already exists.');
                await tx.insert(sourceAccessTags).values({ organizationId, name: change.name });
                break;
            case 'deleteTag':
                if (!tagIds.has(change.id)) throw new SourceAccessError('Unknown tag.');
                await tx.delete(sourceAccessTags).where(and(eq(sourceAccessTags.id, change.id), eq(sourceAccessTags.organizationId, organizationId)));
                break;
            case 'assignTags': {
                if (!sourceIds.has(change.connectionId) || change.tagIds.some(id => !tagIds.has(id))) throw new SourceAccessError('Unknown data source or tag.');
                const assignments = isPluginConnection(change.connectionId) ? appSourceTagAssignments : sourceTagAssignments;
                await tx.delete(assignments).where(eq(assignments.connectionId, change.connectionId));
                if (change.tagIds.length) await tx.insert(assignments).values([...new Set(change.tagIds)].map(tagId => ({ tagId, connectionId: change.connectionId })));
                break;
            }
        }
    });
}

import { resolveSourceScope, type SourcePolicy } from '@dory/shared/types/source-scope';
import { changeSourceAccess, sourceDirectory, type ScopeChange } from './source-access';
export { SourceAccessError } from './source-access';
import { connections, uploadedSources, comparisonRuns, queryRuns, resultSets, resultSetExports, roleSourcePolicies } from '../../schemas';
import { getClient } from '@dory/database/postgres/client';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { PostgresDBClient } from '@dory/shared';
import { and, inArray, count, eq, gt, ilike, isNull, or, sql } from 'drizzle-orm';
import { organizations } from '@dory/database/schema';
import { organizationMembers, organizationRole, invitation, session, user } from '../../schemas';
import { translateDatabase } from '@dory/database/i18n';

import { builtinGrants, isBuiltinRole, organizationPermissionMap, validCustomGrants, validRoleKey } from '@dory/shared/types/organization';

export const DEFAULT_RESULT_SET_RETENTION_DAYS = 7;
export const ALLOWED_RESULT_SET_RETENTION_DAYS = [1, 3, 7, 14, 30, 90] as const;
export const GIB_BYTES = 1024 ** 3;

export const DEFAULT_RESULT_SET_MAX_STORAGE_BYTES = 5 * GIB_BYTES;
export const ALLOWED_RESULT_SET_MAX_STORAGE_BYTES = [1, 5, 10, 25, 50].map(value => value * GIB_BYTES) as readonly number[];

export type ResultSetRetentionDays = (typeof ALLOWED_RESULT_SET_RETENTION_DAYS)[number];

type OrganizationMetadata = {
    resultSets?: {
        retentionDays?: number;
        maxStorageBytes?: number;
    };
    [key: string]: unknown;
};

export function isAllowedResultSetRetentionDays(value: unknown): value is ResultSetRetentionDays {
    return typeof value === 'number' && ALLOWED_RESULT_SET_RETENTION_DAYS.includes(value as ResultSetRetentionDays);
}

export function normalizeResultSetRetentionDays(value: unknown): ResultSetRetentionDays {
    return isAllowedResultSetRetentionDays(value) ? value : DEFAULT_RESULT_SET_RETENTION_DAYS;
}

export function isAllowedResultSetMaxStorageBytes(value: unknown): value is number {
    return typeof value === 'number' && ALLOWED_RESULT_SET_MAX_STORAGE_BYTES.includes(value);
}

export function normalizeResultSetMaxStorageBytes(value: unknown): number {
    return isAllowedResultSetMaxStorageBytes(value) ? value : DEFAULT_RESULT_SET_MAX_STORAGE_BYTES;
}

function parseOrganizationMetadata(raw?: string | null): OrganizationMetadata {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as OrganizationMetadata) : {};
    } catch {
        return {};
    }
}

function serializeOrganizationMetadata(metadata: OrganizationMetadata) {
    return JSON.stringify(metadata);
}

export function getResultSetRetentionDaysFromOrganizationMetadata(raw?: string | null): ResultSetRetentionDays {
    return normalizeResultSetRetentionDays(parseOrganizationMetadata(raw).resultSets?.retentionDays);
}

export function getResultSetMaxStorageBytesFromOrganizationMetadata(raw?: string | null): number {
    return normalizeResultSetMaxStorageBytes(parseOrganizationMetadata(raw).resultSets?.maxStorageBytes);
}

export class PostgresOrganizationsRepository {
    private db!: PostgresDBClient;
    async init(client?: PostgresDBClient) {
        try {
            this.db = client ?? ((await getClient()) as PostgresDBClient);
            if (!this.db) {
                throw new DatabaseError(translateDatabase('Database.Errors.ConnectionFailed'), 500);
            }
        } catch (e) {
            console.error(translateDatabase('Database.Logs.InitFailed'), e);
            throw new DatabaseError(translateDatabase('Database.Errors.InitFailed'), 500);
        }
    }

    async resultSourceIds(organizationId: string, kind: 'session' | 'result' | 'export', id: string) {
        // A comparison or an attachment can have more than one source. Without complete
        // provenance it is unavailable to a scoped role.
        const selection = {
            connectionId: resultSets.connectionId,
            comparisonId: resultSets.comparisonId,
            comparisonRunId: resultSets.comparisonRunId,
            attachment: resultSets.attachmentSource,
        };
        const sets =
            kind === 'export'
                ? await this.db
                      .select(selection)
                      .from(resultSetExports)
                      .innerJoin(resultSets, eq(resultSets.id, resultSetExports.resultSetId))
                      .where(and(eq(resultSetExports.organizationId, organizationId), eq(resultSets.organizationId, organizationId), eq(resultSetExports.id, id)))
                : await this.db
                      .select(selection)
                      .from(resultSets)
                      .where(and(eq(resultSets.organizationId, organizationId), kind === 'result' ? eq(resultSets.id, id) : eq(resultSets.sessionId, id)));
        const runIds = [...new Set(sets.flatMap(row => (row.comparisonRunId ? [row.comparisonRunId] : [])))];
        const snapshots = runIds.length
            ? await this.db
                  .select({ id: comparisonRuns.id, snapshot: comparisonRuns.configurationSnapshot })
                  .from(comparisonRuns)
                  .where(and(eq(comparisonRuns.organizationId, organizationId), inArray(comparisonRuns.id, runIds)))
            : [];
        const byRun = new Map(snapshots.map(row => [row.id, row.snapshot]));
        const ids = sets.flatMap(row => {
            if (row.attachment) return [null];
            if (!row.comparisonRunId && !row.comparisonId) return [row.connectionId];
            const snapshot = row.comparisonRunId && byRun.get(row.comparisonRunId);
            return snapshot ? [snapshot.source.connectionId, snapshot.target.connectionId] : [null];
        });
        if (kind === 'session') {
            const runs = await this.db
                .select({ id: queryRuns.connectionId })
                .from(queryRuns)
                .where(and(eq(queryRuns.organizationId, organizationId), eq(queryRuns.sessionId, id)));
            ids.push(...runs.map(run => run.id));
        }
        return ids;
    }

    async listSourcePolicies(organizationId: string) {
        const rows = await this.db
            .select({ role: roleSourcePolicies.role, policy: roleSourcePolicies.policy })
            .from(roleSourcePolicies)
            .where(eq(roleSourcePolicies.organizationId, organizationId));
        const policies = new Map(rows.map(row => [row.role, row.policy]));
        policies.set('owner', { mode: 'all' });
        policies.set('admin', { mode: 'all' });
        return policies;
    }

    async getSourcePolicy(organizationId: string, role: string): Promise<SourcePolicy> {
        if (role === 'owner' || role === 'admin') return { mode: 'all' };
        const [row] = await this.db
            .select({ policy: roleSourcePolicies.policy })
            .from(roleSourcePolicies)
            .where(and(eq(roleSourcePolicies.organizationId, organizationId), eq(roleSourcePolicies.role, role)));
        return row?.policy ?? { mode: 'none' };
    }

    sourceDirectory(organizationId: string) {
        return sourceDirectory(this.db, organizationId);
    }

    changeSourceAccess(organizationId: string, actorId: string, change: ScopeChange) {
        return changeSourceAccess(this.db, organizationId, actorId, change);
    }

    async resolveAccess(organizationId: string, userId: string) {
        const [row] = await this.db
            .select({
                organization: organizations,
                memberId: organizationMembers.id,
                role: organizationMembers.role,
                permission: organizationRole.permission,
                policy: roleSourcePolicies.policy,
            })
            .from(organizations)
            .innerJoin(organizationMembers, and(eq(organizationMembers.organizationId, organizations.id), eq(organizationMembers.userId, userId)))
            .leftJoin(organizationRole, and(eq(organizationRole.organizationId, organizations.id), eq(organizationRole.role, organizationMembers.role)))
            .leftJoin(roleSourcePolicies, and(eq(roleSourcePolicies.organizationId, organizations.id), eq(roleSourcePolicies.role, organizationMembers.role)))
            .where(and(eq(organizations.id, organizationId), or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active'))));
        if (!row || !validRoleKey(row.role) || (row.role === 'owner' && row.organization.ownerUserId !== userId)) return null;
        const grants: unknown = isBuiltinRole(row.role) ? builtinGrants[row.role] : JSON.parse(row.permission ?? 'null');
        if (!isBuiltinRole(row.role) && !validCustomGrants(grants)) return null;
        const { id, name, slug } = row.organization;
        const policy: SourcePolicy = row.role === 'owner' || row.role === 'admin' ? { mode: 'all' } : (row.policy ?? { mode: 'none' });
        const sourceScope = resolveSourceScope(policy, policy.mode === 'rules' ? (await this.sourceDirectory(id)).sources : []);
        if (sourceScope && row.role === 'member') {
            const uploads = await this.db
                .select({ id: connections.id })
                .from(uploadedSources)
                .innerJoin(connections, eq(connections.id, uploadedSources.connectionId))
                .where(and(eq(uploadedSources.memberId, row.memberId), eq(connections.organizationId, id), isNull(connections.deletedAt)));
            sourceScope.read = [...new Set([...sourceScope.read, ...uploads.map(item => item.id)])];
        }
        return {
            source: 'local' as const,
            sourceScope,
            userId,
            organizationId: id,
            organization: { id, name, slug },
            isMember: true,
            role: row.role,
            permissions: organizationPermissionMap(isBuiltinRole(row.role) ? builtinGrants[row.role] : validCustomGrants(grants) ? grants : {}),
        };
    }

    async resolveAnonymousAccess(organizationId: string, userId: string) {
        const [guest] = await this.db
            .select({ id: user.id })
            .from(user)
            .where(and(eq(user.id, userId), eq(user.isAnonymous, true)));
        return guest ? this.resolveAccess(organizationId, userId) : null;
    }

    async resolveSessionAccess(sessionId: string, organizationId: string) {
        const [row] = await this.db
            .select({ userId: session.userId })
            .from(session)
            .where(and(eq(session.id, sessionId), eq(session.activeOrganizationId, organizationId), gt(session.expiresAt, new Date())));
        return row ? this.resolveAccess(organizationId, row.userId) : null;
    }

    async memberPage(organizationId: string, search: string, offset: number) {
        const term = '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
        const filter = and(eq(organizationMembers.organizationId, organizationId), search ? or(ilike(user.name, term), ilike(user.email, term)) : undefined);
        const [members, [size]] = await Promise.all([
            this.db
                .select({ id: organizationMembers.id, userId: user.id, name: user.name, email: user.email, role: organizationMembers.role, status: organizationMembers.status })
                .from(organizationMembers)
                .innerJoin(user, eq(user.id, organizationMembers.userId))
                .where(filter)
                .orderBy(user.name, user.id)
                .limit(25)
                .offset(offset),
            this.db.select({ total: count() }).from(organizationMembers).innerJoin(user, eq(user.id, organizationMembers.userId)).where(filter),
        ]);
        return { members, total: size.total };
    }

    async listRoles(organizationId: string) {
        return this.db.select().from(organizationRole).where(eq(organizationRole.organizationId, organizationId)).orderBy(organizationRole.role);
    }

    async getRole(organizationId: string, key: string) {
        const [row] = await this.db
            .select()
            .from(organizationRole)
            .where(and(eq(organizationRole.organizationId, organizationId), eq(organizationRole.role, key)));
        return row ?? null;
    }

    async findMember(organizationId: string, idOrEmail: string) {
        const [row] = await this.db
            .select({ id: organizationMembers.id, userId: user.id, role: organizationMembers.role })
            .from(organizationMembers)
            .innerJoin(user, eq(user.id, organizationMembers.userId))
            .where(
                and(
                    eq(organizationMembers.organizationId, organizationId),
                    idOrEmail.includes('@') ? eq(user.email, idOrEmail.toLowerCase()) : eq(organizationMembers.id, idOrEmail),
                ),
            );
        return row;
    }

    async getInvitation(id: string) {
        const [row] = await this.db.select().from(invitation).where(eq(invitation.id, id));
        return row;
    }

    async listInvitations(organizationId: string) {
        return this.db.select().from(invitation).where(eq(invitation.organizationId, organizationId)).orderBy(invitation.createdAt, invitation.id);
    }

    async hasPendingInvitationForEmail(email: string) {
        const [match] = await this.db
            .select({ id: invitation.id })
            .from(invitation)
            .where(and(eq(invitation.email, email.trim().toLowerCase()), eq(invitation.status, 'pending'), gt(invitation.expiresAt, new Date())))
            .limit(1);
        return Boolean(match);
    }

    async pendingInvitation(organizationId: string, email: string) {
        const [row] = await this.db
            .select()
            .from(invitation)
            .where(
                and(
                    eq(invitation.organizationId, organizationId),
                    eq(invitation.email, email.toLowerCase()),
                    eq(invitation.status, 'pending'),
                    gt(invitation.expiresAt, new Date()),
                ),
            );
        return row;
    }

    async roleInUse(organizationId: string, role: string) {
        const [members, invites] = await Promise.all([
            this.db
                .select({ id: organizationMembers.id })
                .from(organizationMembers)
                .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.role, role)))
                .limit(1),
            this.db
                .select({ id: invitation.id })
                .from(invitation)
                .where(and(eq(invitation.organizationId, organizationId), eq(invitation.role, role), eq(invitation.status, 'pending'), gt(invitation.expiresAt, new Date())))
                .limit(1),
        ]);
        return members.length > 0 || invites.length > 0;
    }

    async listRoleUsage(organizationId: string) {
        return this.db
            .select({ role: organizationMembers.role, count: sql<number>`count(*)::int` })
            .from(organizationMembers)
            .where(eq(organizationMembers.organizationId, organizationId))
            .groupBy(organizationMembers.role);
    }

    async deleteOwnedOrganization(organizationId: string, userId: string) {
        return this.db.transaction(async tx => {
            const [owner] = await tx
                .select({ id: organizations.id })
                .from(organizations)
                .where(and(eq(organizations.id, organizationId), eq(organizations.ownerUserId, userId)))
                .for('update');
            if (!owner) return false;
            await tx.delete(invitation).where(eq(invitation.organizationId, organizationId));
            await tx.delete(organizations).where(eq(organizations.id, organizationId));
            return true;
        });
    }

    async transferOwnership(organizationId: string, userId: string, memberId: string) {
        return this.db.transaction(async tx => {
            const [org] = await tx.select().from(organizations).where(eq(organizations.id, organizationId)).for('update');
            if (org?.ownerUserId !== userId) return 'forbidden';
            const members = await tx.select().from(organizationMembers).where(eq(organizationMembers.organizationId, organizationId)).for('update');
            const owners = members.filter(member => member.role === 'owner');
            const target = members.find(member => member.id === memberId);
            if (
                owners.length !== 1 ||
                owners[0].userId !== userId ||
                !target ||
                target.userId === userId ||
                [owners[0], target].some(m => m.status != null && m.status !== 'active')
            )
                return 'conflict';
            await tx.update(organizationMembers).set({ role: 'admin' }).where(eq(organizationMembers.id, owners[0].id));
            await tx.update(organizationMembers).set({ role: 'owner' }).where(eq(organizationMembers.id, target.id));
            await tx.update(organizations).set({ ownerUserId: target.userId, updatedAt: new Date() }).where(eq(organizations.id, organizationId));
            return 'transferred';
        });
    }

    async listByUser(userId: string) {
        return this.db.select().from(organizationMembers).where(eq(organizationMembers.userId, userId));
    }

    async getOrganizationBySlugOrId(value: string) {
        const rows = await this.db
            .select()
            .from(organizations)
            .where(or(eq(organizations.id, value), eq(organizations.slug, value)))
            .limit(1);

        return rows[0] ?? null;
    }

    async getOrganizationOwnerEmail(organizationId: string): Promise<string | null> {
        const rows = await this.db
            .select({
                email: user.email,
            })
            .from(organizations)
            .innerJoin(user, eq(user.id, organizations.ownerUserId))
            .where(eq(organizations.id, organizationId))
            .limit(1);

        return rows[0]?.email ?? null;
    }

    async getResultSetRetentionDays(organizationId: string): Promise<ResultSetRetentionDays> {
        const rows = await this.db.select({ metadata: organizations.metadata }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
        return getResultSetRetentionDaysFromOrganizationMetadata(rows[0]?.metadata);
    }

    async getResultSetStorageSettings(organizationId: string): Promise<{ retentionDays: ResultSetRetentionDays; maxStorageBytes: number }> {
        const rows = await this.db.select({ metadata: organizations.metadata }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
        return {
            retentionDays: getResultSetRetentionDaysFromOrganizationMetadata(rows[0]?.metadata),
            maxStorageBytes: getResultSetMaxStorageBytesFromOrganizationMetadata(rows[0]?.metadata),
        };
    }

    async setResultSetRetentionDays(organizationId: string, retentionDays: ResultSetRetentionDays): Promise<ResultSetRetentionDays> {
        const rows = await this.db.select({ metadata: organizations.metadata }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
        const metadata = parseOrganizationMetadata(rows[0]?.metadata);
        metadata.resultSets = {
            ...(metadata.resultSets ?? {}),
            retentionDays,
        };

        await this.db
            .update(organizations)
            .set({
                metadata: serializeOrganizationMetadata(metadata),
                updatedAt: new Date(),
            })
            .where(eq(organizations.id, organizationId));

        return retentionDays;
    }

    async setResultSetStorageSettings(
        organizationId: string,
        input: { retentionDays?: ResultSetRetentionDays; maxStorageBytes?: number },
    ): Promise<{ retentionDays: ResultSetRetentionDays; maxStorageBytes: number }> {
        const rows = await this.db.select({ metadata: organizations.metadata }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
        const metadata = parseOrganizationMetadata(rows[0]?.metadata);
        const current = metadata.resultSets ?? {};
        metadata.resultSets = {
            ...current,
            ...(input.retentionDays === undefined ? {} : { retentionDays: input.retentionDays }),
            ...(input.maxStorageBytes === undefined ? {} : { maxStorageBytes: input.maxStorageBytes }),
        };

        await this.db
            .update(organizations)
            .set({ metadata: serializeOrganizationMetadata(metadata), updatedAt: new Date() })
            .where(eq(organizations.id, organizationId));

        return {
            retentionDays: normalizeResultSetRetentionDays(metadata.resultSets.retentionDays),
            maxStorageBytes: normalizeResultSetMaxStorageBytes(metadata.resultSets.maxStorageBytes),
        };
    }

    async isUserInOrganization(userId: string, organizationId: string): Promise<boolean> {
        const rows = await this.db
            .select({ exists: organizationMembers.organizationId })
            .from(organizationMembers)
            .where(
                and(
                    eq(organizationMembers.organizationId, organizationId),
                    eq(organizationMembers.userId, userId),
                    or(eq(organizationMembers.status, 'active'), isNull(organizationMembers.status)),
                ),
            )
            .limit(1);

        return rows.length > 0;
    }
}

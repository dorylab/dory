import { randomUUID } from 'node:crypto';
import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';

import { user } from '../../schemas/auth-schema';
import { organizationMembers as members } from '../../schemas/organizations/organization-members';
import { reportShareDevices as devices, reportShareBindings as bindings, reportShareUploads as uploads } from '../../schemas/report-shares';
import { lockReportSource, type ShareOwner } from './source';

type DeviceRequest = Pick<typeof devices.$inferSelect, 'id' | 'challenge' | 'expiresAt'>;
type Binding = typeof bindings.$inferSelect;
type Target = ShareOwner & { id: string };
type TaskKey = ShareOwner & { operationId: string };
type Upload = Pick<typeof uploads.$inferSelect, 'organizationId' | 'userId' | 'operationId' | 'documentId' | 'revision' | 'bindingId' | 'digest' | 'kind' | 'title' | 'expiresAt'>;
const bindingOwner = (scope: ShareOwner) => and(eq(bindings.organizationId, scope.organizationId), eq(bindings.userId, scope.userId));
const taskOwner = (scope: ShareOwner) => and(eq(uploads.organizationId, scope.organizationId), eq(uploads.userId, scope.userId));
const taskKey = (key: TaskKey) => and(taskOwner(key), eq(uploads.operationId, key.operationId));
const activeMember = and(eq(members.organizationId, devices.organizationId), eq(members.userId, devices.userId), or(isNull(members.status), eq(members.status, 'active')));

async function wake(db: Pick<PostgresDBClient, 'update'>, scope: ShareOwner, bindingId?: string) {
    await db
        .update(uploads)
        .set({ retryAt: new Date(), error: null })
        .where(and(taskOwner(scope), eq(uploads.state, 'revoking'), bindingId === undefined ? undefined : eq(uploads.bindingId, bindingId)));
}

export class ReportShareDevicesRepository {
    constructor(private readonly db: PostgresDBClient) {}

    async start({ id, challenge, expiresAt }: DeviceRequest) {
        await this.db.delete(devices).where(lte(sql`coalesce(${devices.tokenExpiresAt}, ${devices.expiresAt})`, sql`now()`));
        await this.db.insert(devices).values({ id, challenge, expiresAt });
    }

    async request(id: string) {
        const [request] = await this.db
            .select({
                id: devices.id,
                challenge: devices.challenge,
                expiresAt: devices.expiresAt,
                status: devices.status,
                organizationId: devices.organizationId,
                userId: devices.userId,
            })
            .from(devices)
            .where(and(eq(devices.id, id), gt(devices.expiresAt, sql`now()`)));
        return request ?? null;
    }

    async decide(input: Target & { approved: boolean }) {
        const [approved] = await this.db
            .update(devices)
            .set({
                userId: input.userId,
                organizationId: input.organizationId,
                status: input.approved ? 'approved' : 'denied',
            })
            .where(
                and(
                    eq(devices.id, input.id),
                    eq(devices.status, 'pending'),
                    gt(devices.expiresAt, sql`now()`),
                    sql`exists (select 1 from members where organization_id=${input.organizationId} and user_id=${input.userId} and (status is null or status='active'))`,
                ),
            )
            .returning({ id: devices.id });
        return Boolean(approved);
    }

    async exchange(input: DeviceRequest & { tokenHash: string }) {
        return this.db.transaction(async tx => {
            const [approval] = await tx
                .select({ userId: members.userId, organizationId: members.organizationId, userEmail: user.email })
                .from(devices)
                .innerJoin(members, activeMember)
                .innerJoin(user, eq(members.userId, user.id))
                .where(and(eq(devices.id, input.id), eq(devices.status, 'approved'), eq(devices.challenge, input.challenge), gt(devices.expiresAt, sql`now()`)))
                .for('update', { of: devices });
            if (!approval || input.expiresAt.getTime() <= Date.now()) return null;
            await tx.update(devices).set({ tokenHash: input.tokenHash, tokenExpiresAt: input.expiresAt, status: 'consumed' }).where(eq(devices.id, input.id));
            return approval;
        });
    }

    async authenticate(tokenHash: string) {
        const [grant] = await this.db
            .select({ userId: members.userId, organizationId: members.organizationId, expiresAt: devices.tokenExpiresAt })
            .from(devices)
            .innerJoin(members, activeMember)
            .where(and(eq(devices.tokenHash, tokenHash), eq(devices.status, 'consumed'), gt(devices.tokenExpiresAt, sql`now()`)));
        return grant?.expiresAt ? { ...grant, expiresAt: grant.expiresAt } : null;
    }

    async disconnect(tokenHash: string) {
        await this.db.delete(devices).where(eq(devices.tokenHash, tokenHash));
    }

    async bindings(scope: ShareOwner) {
        return this.db.select().from(bindings).where(bindingOwner(scope)).orderBy(desc(bindings.active), asc(bindings.label));
    }

    async binding(scope: ShareOwner & { id?: string }) {
        const [binding] = await this.db
            .select()
            .from(bindings)
            .where(and(bindingOwner(scope), scope.id === undefined ? eq(bindings.active, true) : eq(bindings.id, scope.id)));
        return binding ?? null;
    }

    async bind(input: Omit<Binding, 'id' | 'active' | 'credentialEncrypted'> & { credentialEncrypted: string }) {
        const { organizationId, userId, origin, remoteOrganizationId, remoteUserId, label, credentialEncrypted } = input;
        return this.db.transaction(async tx => {
            await tx
                .update(bindings)
                .set({ active: false })
                .where(and(bindingOwner(input), eq(bindings.active, true)));
            const [binding] = await tx
                .insert(bindings)
                .values({ organizationId, userId, origin, remoteOrganizationId, remoteUserId, label, credentialEncrypted, active: true })
                .onConflictDoUpdate({
                    target: [bindings.organizationId, bindings.userId, bindings.origin, bindings.remoteOrganizationId, bindings.remoteUserId],
                    set: { label, credentialEncrypted, active: true },
                })
                .returning();
            // An exact match reuses its old id. A different service, account or organization never inherits its jobs.
            await wake(tx, input, binding.id);
            return binding;
        });
    }

    async activate(input: Target) {
        await this.db.transaction(async tx => {
            await tx
                .update(bindings)
                .set({ active: false })
                .where(and(bindingOwner(input), eq(bindings.active, true)));
            const [binding] = await tx
                .update(bindings)
                .set({ active: true })
                .where(and(bindingOwner(input), eq(bindings.id, input.id), isNotNull(bindings.credentialEncrypted)))
                .returning({ id: bindings.id });
            if (!binding) throw new DatabaseError('Reconnect the original sharing account.', 401);
            await wake(tx, input, binding.id);
        });
    }

    async unbind(input: Target) {
        await this.db
            .update(bindings)
            .set({ active: false, credentialEncrypted: null })
            .where(and(bindingOwner(input), eq(bindings.id, input.id)));
    }

    async beginUpload(input: Upload) {
        const { organizationId, userId, operationId, documentId, revision, bindingId, digest, kind, title, expiresAt } = input;
        return this.db.transaction(async tx => {
            await lockReportSource(tx, input);
            const [binding] = await tx
                .select({ id: bindings.id })
                .from(bindings)
                .where(and(bindingOwner(input), eq(bindings.id, input.bindingId), eq(bindings.active, true), isNotNull(bindings.credentialEncrypted)))
                .for('share');
            if (!binding) throw new DatabaseError('Sharing account changed.', 409);
            const [created] = await tx
                .insert(uploads)
                .values({ organizationId, userId, operationId, documentId, revision, bindingId, digest, kind, title, expiresAt })
                .onConflictDoNothing()
                .returning();
            if (created) return created;
            const [prior] = await tx.select().from(uploads).where(taskKey(input)).for('share');
            if (
                !prior ||
                prior.bindingId !== input.bindingId ||
                prior.digest !== input.digest ||
                prior.documentId !== input.documentId ||
                prior.revision !== input.revision ||
                prior.kind !== input.kind
            )
                throw new DatabaseError('Operation conflict.', 409);
            if (prior.state === 'revoking' || prior.state === 'revoked') throw new DatabaseError('Operation terminated.', 410);
            return prior;
        });
    }

    async task(key: TaskKey) {
        const [row] = await this.db.select().from(uploads).where(taskKey(key));
        return row ?? null;
    }

    async tasks(scope: ShareOwner & { documentId?: string }) {
        return this.db
            .select()
            .from(uploads)
            .where(and(taskOwner(scope), scope.documentId === undefined ? undefined : eq(uploads.documentId, scope.documentId)))
            .orderBy(desc(uploads.createdAt));
    }

    async confirmUpload(input: TaskKey & { shareId: string; expiresAt: Date }) {
        const [task] = await this.db
            .update(uploads)
            .set({ shareId: input.shareId, expiresAt: input.expiresAt, state: 'active' })
            .where(and(taskKey(input), or(eq(uploads.state, 'uploading'), and(eq(uploads.state, 'active'), eq(uploads.shareId, input.shareId)))))
            .returning();
        return task ?? null;
    }

    async queueRevocation(key: TaskKey) {
        const [task] = await this.db
            .update(uploads)
            .set({ state: 'revoking', retryAt: new Date() })
            .where(and(taskKey(key), inArray(uploads.state, ['active', 'uploading'])))
            .returning();
        return task ?? this.task(key);
    }

    async wakeRevocations(scope: ShareOwner) {
        await wake(this.db, scope);
    }

    async nextRevocationAt() {
        const [row] = await this.db
            .select({ at: sql<string | null>`min(greatest(${uploads.retryAt}, ${uploads.leaseUntil}))` })
            .from(uploads)
            .where(eq(uploads.state, 'revoking'));
        return row?.at ? new Date(row.at).getTime() : null;
    }

    async claimRevocation(now = new Date()) {
        return this.db.transaction(async tx => {
            const [next] = await tx
                .select({ organizationId: uploads.organizationId, userId: uploads.userId, operationId: uploads.operationId })
                .from(uploads)
                .where(and(eq(uploads.state, 'revoking'), lte(uploads.retryAt, now), or(isNull(uploads.leaseUntil), lte(uploads.leaseUntil, now))))
                .orderBy(asc(uploads.retryAt), asc(uploads.operationId))
                .limit(1)
                .for('update', { skipLocked: true });
            if (!next) return null;
            const leaseId = randomUUID();
            const [task] = await tx
                .update(uploads)
                .set({ leaseId, leaseUntil: new Date(+now + 90_000) })
                .where(taskKey(next))
                .returning();
            return { ...task, leaseId };
        });
    }

    async finishRevocation(input: { operationId: string; leaseId: string; error?: NonNullable<typeof uploads.$inferSelect.error>; retryAt?: Date }) {
        const [row] = await this.db
            .update(uploads)
            .set({
                state: input.error ? 'revoking' : 'revoked',
                leaseId: null,
                leaseUntil: null,
                attempts: sql`${uploads.attempts} + 1`,
                error: input.error ?? null,
                retryAt: input.retryAt ?? new Date(Date.now() + 60_000),
            })
            .where(and(eq(uploads.operationId, input.operationId), eq(uploads.leaseId, input.leaseId), eq(uploads.state, 'revoking'), gt(uploads.leaseUntil, sql`now()`)))
            .returning({ operationId: uploads.operationId });
        return Boolean(row);
    }
}

import { and, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import { workActionApprovals, workWriteBatches as batches, workWritePolicies as policies, workWriteSessions as sessions } from '@dory/database/postgres/schemas';
import type { PostgresDBClient } from '@dory/shared';
import type { WorkVerification, WorkWritePolicy, WorkWriteStep, WorkWriteBatchStatus } from '@dory/shared/types/work-write';
import { newEntityId } from '@dory/shared/id';

type Owner = { organizationId: string; userId: string; sessionId: string };
const owned = (o: Owner) => and(eq(sessions.sessionId, o.sessionId), eq(sessions.organizationId, o.organizationId), eq(sessions.userId, o.userId));
const approvalLifetime = 15 * 60 * 1000;

export class WorkWriteRepository {
    constructor(private db: PostgresDBClient) {}

    async policy(organizationId: string, channel: 'work' | 'standalone' = 'standalone') {
        const [row] = await this.db.select().from(policies).where(eq(policies.organizationId, organizationId));
        // Work grants are per conversation. Keep the revision so revocation still
        // invalidates pending actions, but apply the legacy flags only to standalone clients.
        if (channel === 'work') return { organizationId, writable: true, allowFull: true, revision: row?.revision ?? 'default' };
        return row ?? { organizationId, writable: false, allowFull: false, revision: 'default' };
    }

    async setPolicy(organizationId: string, value: WorkWritePolicy) {
        const policy = { writable: value.writable, allowFull: value.writable && value.allowFull, revision: newEntityId() };
        await this.db.transaction(async tx => {
            await tx
                .insert(policies)
                .values({ organizationId, ...policy })
                .onConflictDoUpdate({ target: policies.organizationId, set: policy });
            // Re-enabling a setting must not revive old grants, even in inactive conversations.
            await tx
                .update(workActionApprovals)
                .set({ status: 'expired', encryptedInput: null })
                .where(
                    and(
                        eq(workActionApprovals.organizationId, organizationId),
                        inArray(workActionApprovals.actionId, ['connection.createLocalSample', 'migration.execute', 'schema.renameTable']),
                        eq(workActionApprovals.status, 'pending'),
                    ),
                );
            await tx
                .update(sessions)
                .set({
                    mode: policy.writable ? sql`case when mode='full' then 'ask' else mode end` : 'read',
                    targets: [],
                    policyRevision: policy.revision,
                    revision: newEntityId(),
                })
                .where(eq(sessions.organizationId, organizationId));
        });
        return policy;
    }

    async session(owner: Owner) {
        const [row] = await this.db.select().from(sessions).where(owned(owner));
        return row;
    }

    async save(value: typeof sessions.$inferInsert, previous?: string) {
        const [row] = previous
            ? await this.db
                  .update(sessions)
                  .set(value)
                  .where(and(owned(value), eq(sessions.revision, previous)))
                  .returning()
            : await this.db.insert(sessions).values(value).onConflictDoNothing().returning();
        if (!row) throw new Error('Work permissions changed. Refresh and try again.');
        return row;
    }

    async propose(value: typeof batches.$inferInsert) {
        const [row] = await this.db.insert(batches).values(value).onConflictDoNothing().returning();
        return row;
    }

    async list(owner: Owner, revision: string) {
        const cutoff = new Date(Date.now() - approvalLifetime);
        const current = sql`exists (${this.db
            .select({ id: sessions.sessionId })
            .from(sessions)
            .where(and(owned(owner), eq(sessions.revision, revision)))})`;
        await this.db
            .update(batches)
            .set({ status: 'expired', steps: [] })
            .where(
                and(
                    current,
                    eq(batches.sessionId, owner.sessionId),
                    eq(batches.status, 'pending'),
                    sql`(${batches.revision} <> ${revision} or ${batches.updatedAt} < ${cutoff.toISOString()}::timestamptz)`,
                ),
            );
        await this.db
            .update(batches)
            .set({ status: 'unknown' })
            .where(and(current, eq(batches.sessionId, owner.sessionId), eq(batches.status, 'running'), lt(batches.updatedAt, cutoff)));
        return this.db
            .select({
                id: batches.id,
                updatedAt: batches.updatedAt,
                requestId: batches.requestId,
                connectionId: batches.connectionId,
                connection: batches.connection,
                database: batches.database,
                status: batches.status,
                steps: batches.steps,
            })
            .from(batches)
            .innerJoin(sessions, eq(sessions.sessionId, batches.sessionId))
            .where(and(owned(owner), eq(sessions.revision, revision)))
            .orderBy(desc(sql`${batches.status} in ('pending','running')`), desc(batches.updatedAt))
            .limit(20);
    }

    async claim(owner: Owner, id: string, revision: string, approve: boolean) {
        const [row] = await this.db
            .update(batches)
            .set({ status: approve ? 'running' : 'rejected', updatedAt: new Date(), ...(!approve ? { steps: [] } : {}) })
            .where(
                and(
                    eq(batches.id, id),
                    eq(batches.sessionId, owner.sessionId),
                    eq(batches.revision, revision),
                    eq(batches.status, 'pending'),
                    sql`${batches.updatedAt} > now() - interval '15 minutes'`,
                    sql`exists (${this.db
                        .select({ id: sessions.sessionId })
                        .from(sessions)
                        .where(and(owned(owner), eq(sessions.revision, revision), ne(sessions.mode, 'read')))})`,
                ),
            )
            .returning();
        return row;
    }

    async pluginOutcomes(owner: Owner, ids: string[]) {
        return this.db
            .select({ id: batches.id, connectionId: batches.connectionId, steps: batches.steps, updatedAt: batches.updatedAt })
            .from(batches)
            .innerJoin(sessions, eq(sessions.sessionId, batches.sessionId))
            .where(and(owned(owner), inArray(batches.id, ids), eq(batches.status, 'success')));
    }

    async finishVerification(id: string, verification: WorkVerification) {
        await this.db
            .update(batches)
            .set({ steps: sql`jsonb_set(${batches.steps}, '{0,verification}', ${JSON.stringify(verification)}::jsonb)`, updatedAt: new Date() })
            .where(and(eq(batches.id, id), eq(batches.status, 'success'), sql`${batches.steps} #>> '{0,verification,status}' = 'checking'`));
    }

    async progress(id: string, steps: WorkWriteStep[], status: WorkWriteBatchStatus) {
        const [saved] = await this.db
            .update(batches)
            .set({ status, steps: steps.map(({ check: _check, ...step }) => ({ ...step, params: [] })), updatedAt: new Date() })
            .where(and(eq(batches.id, id), eq(batches.status, 'running')))
            .returning({ id: batches.id });
        if (!saved) throw new Error('Write interrupted. Verify the database before retrying.');
    }
}

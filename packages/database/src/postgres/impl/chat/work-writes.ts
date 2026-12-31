import { and, desc, eq, inArray, lt, ne, notExists, sql } from 'drizzle-orm';
import { workActionApprovals, workWriteBatches as batches, workWritePolicies as policies, workWriteSessions as sessions } from '@dory/database/postgres/schemas';
import type { PostgresDBClient } from '@dory/shared';
import type { RejectedWriteSummary, WorkVerification, WorkWritePolicy, WorkWriteStep, WorkWriteBatchStatus } from '@dory/shared/types/work-write';
import { newEntityId } from '@dory/shared/id';

type Owner = { organizationId: string; userId: string; sessionId: string };
const owned = (o: Owner) => and(eq(sessions.sessionId, o.sessionId), eq(sessions.organizationId, o.organizationId), eq(sessions.userId, o.userId));
const approvalLifetime = 15 * 60 * 1000;

// Lock the turn while a proposal is recorded. A late model response must never
// inherit automatic execution from a different turn in the same conversation.
export async function lockWriteTurn(
    tx: Pick<PostgresDBClient, 'select'>,
    turn: { sessionId: string; requestId: string; revision?: string; userId?: string; organizationId?: string },
) {
    const [session] = await tx
        .select({ mode: sessions.mode, approvalOnlyRequestId: sessions.approvalOnlyRequestId })
        .from(sessions)
        .where(
            and(
                eq(sessions.sessionId, turn.sessionId),
                eq(sessions.requestId, turn.requestId),
                ne(sessions.mode, 'read'),
                turn.revision !== undefined ? eq(sessions.revision, turn.revision) : undefined,
                turn.organizationId !== undefined ? eq(sessions.organizationId, turn.organizationId) : undefined,
                turn.userId !== undefined ? eq(sessions.userId, turn.userId) : undefined,
            ),
        )
        .for('share');
    if (!session || (session.approvalOnlyRequestId !== null && session.approvalOnlyRequestId !== turn.requestId)) throw new Error('Inactive Work write request.');
    return { mode: session.mode, approvalOnly: session.approvalOnlyRequestId === turn.requestId };
}

// A restricted proposal is never adopted by a later turn or by a changed grant.
export const staleWriteReview = sql`${batches.approvalOnly} and
    (${sessions.requestId} is distinct from ${batches.requestId} or ${sessions.approvalOnlyRequestId} is distinct from ${batches.requestId})`;

// Only a confirmed failure before the first submission is editable. Check
// all siblings, including approvals outside the 20-item activity window.
async function findEditableRequests(db: Pick<PostgresDBClient, 'select'>, owner: Owner, revision: string, requestIds: string[]) {
    if (!requestIds.length) return [];
    const eligible = await db
        .select({ requestId: batches.requestId })
        .from(batches)
        .innerJoin(sessions, eq(sessions.sessionId, batches.sessionId))
        .where(
            and(
                owned(owner),
                eq(sessions.revision, revision),
                ne(sessions.mode, 'read'),
                inArray(batches.requestId, requestIds),
                notExists(
                    db
                        .select({ id: workActionApprovals.id })
                        .from(workActionApprovals)
                        .where(and(eq(workActionApprovals.sessionId, owner.sessionId), eq(workActionApprovals.requestId, batches.requestId))),
                ),
            ),
        )
        .groupBy(batches.requestId).having(sql`bool_and(
            ${batches.revision} = ${revision} and ${batches.status} = 'failed'
            and coalesce(${batches.steps}->0 @> '{"status":"failed","notSubmitted":true}'::jsonb, false)
            and not jsonb_path_exists(${batches.steps}, '$[*].affected')
            and not jsonb_path_exists(${batches.steps}, '$[1 to last].status')
        )`);
    return eligible.map(row => row.requestId);
}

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
                    approvalOnlyRequestId: null,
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

    async save(value: typeof sessions.$inferInsert, previous?: string, retryWriteRequestId?: string) {
        const marker = value.approvalOnlyRequestId;
        if (marker != null && (!marker || marker !== value.requestId)) throw new Error('Invalid approval request.');
        // Re-saving preferences cannot lift the restriction on the current
        // request. Starting another request clears it without changing mode.
        const update = (db: Pick<PostgresDBClient, 'update'>, expected: string) =>
            db
                .update(sessions)
                .set({
                    ...value,
                    approvalOnlyRequestId:
                        marker ??
                        (value.requestId === undefined ? undefined : sql`case when ${sessions.requestId} = ${value.requestId} then ${sessions.approvalOnlyRequestId} end`),
                })
                .where(and(owned(value), eq(sessions.revision, expected), retryWriteRequestId !== undefined ? eq(sessions.mode, value.mode) : undefined))
                .returning();
        if (retryWriteRequestId !== undefined) {
            if (!retryWriteRequestId || !previous || !marker || retryWriteRequestId === marker || value.revision !== previous) throw new Error('Invalid approval request.');
            // UPDATE takes the turn lock shared by proposal creation. Recheck
            // after waiting for earlier tools, rolling back if one submitted.
            return this.db.transaction(async tx => {
                const [row] = await update(tx, previous);
                if (!row || !(await findEditableRequests(tx, value, previous, [retryWriteRequestId])).length) throw new Error('Write request is no longer editable.');
                return row;
            });
        }
        const [row] = previous ? await update(this.db, previous) : await this.db.insert(sessions).values(value).onConflictDoNothing().returning();
        if (!row) throw new Error('Work permissions changed. Refresh and try again.');
        return row;
    }

    async propose(value: typeof batches.$inferInsert) {
        return this.db.transaction(async tx => {
            const { approvalOnly } = await lockWriteTurn(tx, value);
            if (approvalOnly && value.status !== 'pending') throw new Error('Manual approval required.');
            const [row] = await tx
                .insert(batches)
                .values({ ...value, approvalOnly })
                .onConflictDoNothing()
                .returning();
            return row;
        });
    }

    editableRequestIds(owner: Owner, revision: string, requestIds: string[]) {
        return findEditableRequests(this.db, owner, revision, requestIds);
    }

    // A duplicate references the unique proposal, even outside the latest 20 Work cards.
    async receipt(owner: Owner, revision: string, messageId: string, connectionId: string, database: string) {
        const [row] = await this.db
            .select({ id: batches.id, status: batches.status })
            .from(batches)
            .innerJoin(sessions, eq(sessions.sessionId, batches.sessionId))
            .where(
                and(
                    owned(owner),
                    eq(sessions.revision, revision),
                    eq(batches.revision, revision),
                    eq(batches.messageId, messageId),
                    eq(batches.connectionId, connectionId),
                    eq(batches.database, database),
                ),
            );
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
                    sql`(${batches.revision} <> ${revision} or ${batches.updatedAt} <= ${cutoff.toISOString()}::timestamptz
                        or exists (${this.db
                            .select({ id: sessions.sessionId })
                            .from(sessions)
                            .where(and(owned(owner), staleWriteReview))}))`,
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
                rejectedSummary: sql<RejectedWriteSummary | null>`case when ${batches.revision} = ${sessions.revision} then ${batches.rejectedSummary} end`,
                approvalOnly: batches.approvalOnly,
            })
            .from(batches)
            .innerJoin(sessions, eq(sessions.sessionId, batches.sessionId))
            .where(and(owned(owner), eq(sessions.revision, revision)))
            .orderBy(desc(sql`${batches.status} in ('pending','running')`), desc(batches.updatedAt))
            .limit(20);
    }

    async claim(owner: Owner, id: string, revision: string, approve: boolean, automatic = false) {
        const [row] = await this.db
            .update(batches)
            // Project from the original steps and erase all execution material
            // in the very same UPDATE. Never retain SQL or parameter values.
            .set({
                status: approve ? 'running' : 'rejected',
                updatedAt: new Date(),
                ...(!approve
                    ? {
                          steps: [],
                          rejectedSummary: sql`(select jsonb_agg(jsonb_build_object(
                        'kind', case when step->>'kind' = 'plugin' then coalesce(step->>'pluginMethod','plugin') else step->>'kind' end,
                        'table', step->>'table'
                    ) order by ordinal) from jsonb_array_elements(${batches.steps}) with ordinality as parts(step, ordinal))`,
                      }
                    : {}),
            })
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
                        .where(
                            and(
                                owned(owner),
                                eq(sessions.revision, revision),
                                ne(sessions.mode, 'read'),
                                sql`not (${staleWriteReview})`,
                                automatic
                                    ? and(
                                          eq(sessions.mode, 'full'),
                                          eq(sessions.requestId, batches.requestId),
                                          eq(batches.approvalOnly, false),
                                          sql`${sessions.approvalOnlyRequestId} is null`,
                                      )
                                    : undefined,
                            ),
                        )})`,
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

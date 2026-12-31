import { and, desc, eq, exists, inArray, isNull, not, notExists, sql } from 'drizzle-orm';
import type { PostgresDBClient } from '@dory/shared';
import { applyApprovalReceipts, pendingApprovalRequestId } from '@dory/shared/utils/approval-completion';
import type { WorkActionApproval, WorkActionResult, WorkWriteBatchStatus } from '@dory/shared/types/work-write';
import { chatMessages, chatSessions, workActionApprovals as approvals, workWriteBatches as batches, workWriteSessions as sessions, works } from '@dory/database/postgres/schemas';
import { historyOwner } from '../organization/history-access';
import { lockWriteTurn, staleWriteReview } from './work-writes';

type Owner = { organizationId: string; userId: string; sessionId: string };
const owned = (o: Owner) => and(eq(approvals.sessionId, o.sessionId), eq(approvals.organizationId, o.organizationId), eq(approvals.userId, o.userId));
const recent = sql`${approvals.updatedAt} > now() - interval '15 minutes'`;

export class WorkActionRepository {
    constructor(private db: PostgresDBClient) {}

    // Scope is checked inside the claim statement as well as before execution.
    // A chat can have more than one Work after a project context is reset.
    private current(owner: Omit<Owner, 'sessionId'> & { sessionId: string | typeof approvals.sessionId }) {
        return and(
            recent,
            exists(
                this.db
                    .select({ id: works.workId })
                    .from(works)
                    .innerJoin(chatSessions, eq(chatSessions.id, owner.sessionId))
                    .innerJoin(sessions, eq(sessions.sessionId, chatSessions.id))
                    .where(
                        and(
                            eq(sessions.organizationId, owner.organizationId),
                            eq(sessions.userId, owner.userId),
                            sql`(${sessions.mode} = 'ask' or (${sessions.mode} = 'full' and ${approvals.approvalOnly}))`,
                            sql`(${approvals.approvalOnly} = (${sessions.approvalOnlyRequestId} is not distinct from ${approvals.requestId}))`,
                            eq(sessions.requestId, approvals.requestId),
                            eq(works.workId, approvals.workId),
                            eq(works.organizationId, owner.organizationId),
                            historyOwner(works, owner.userId),
                            isNull(works.archivedAt),
                            inArray(works.status, ['active', 'completed']),
                            sql`${works.metadata}->>'source' = 'internal_chat'`,
                            sql`${works.metadata}->>'chatId' = ${owner.sessionId}`,
                            sql`${works.metadata}->'chatTurn'->>'requestId' = ${approvals.requestId}`,
                            eq(chatSessions.organizationId, owner.organizationId),
                            historyOwner(chatSessions, owner.userId),
                            eq(chatSessions.type, 'global'),
                            isNull(chatSessions.archivedAt),
                        ),
                    ),
            ),
            notExists(
                this.db
                    .select({ id: chatMessages.id })
                    .from(chatMessages)
                    .where(
                        and(
                            eq(chatMessages.organizationId, owner.organizationId),
                            eq(chatMessages.sessionId, owner.sessionId),
                            eq(chatMessages.role, 'user'),
                            sql`${chatMessages.createdAt} > ${approvals.updatedAt}`,
                        ),
                    ),
            ),
        )!;
    }

    // Project all outcomes for the requested turns, independent of the UI's 20-card
    // window. This read neither claims proposals nor exposes input or SQL parameters.
    async receipts(owner: Pick<Owner, 'organizationId' | 'userId'>, targets: { sessionId: string; requestId: string }[]) {
        const rows: { sessionId: string; requestId: string; status: WorkWriteBatchStatus; partialWrite: boolean }[] = [];
        const authorized = and(eq(chatSessions.organizationId, owner.organizationId), historyOwner(chatSessions, owner.userId));
        const current = this.current({ ...owner, sessionId: approvals.sessionId });
        for (let i = 0; i < targets.length; i += 256) {
            const pairs = sql.join(
                targets.slice(i, i + 256).map(({ sessionId, requestId }) => sql`(${sessionId}, ${requestId})`),
                sql`, `,
            );
            const actions = this.db
                .select({
                    sessionId: approvals.sessionId,
                    requestId: approvals.requestId,
                    partialWrite: sql<boolean>`false`,
                    status: sql<WorkWriteBatchStatus>`case
                        when ${approvals.status} = 'pending' and not (${current}) then 'expired'
                        when ${approvals.status} = 'running' and not (${recent}) then 'unknown'
                        else ${approvals.status} end`,
                })
                .from(approvals)
                .innerJoin(chatSessions, eq(chatSessions.id, approvals.sessionId))
                .where(
                    and(
                        authorized,
                        eq(approvals.organizationId, owner.organizationId),
                        eq(approvals.userId, owner.userId),
                        sql`(${approvals.sessionId}, ${approvals.requestId}) in (${pairs})`,
                    ),
                );
            const writes = this.db
                .select({
                    sessionId: batches.sessionId,
                    requestId: batches.requestId,
                    // Keep a confirmed earlier statement visible to Work list/history without returning step details.
                    partialWrite: sql<boolean>`case when ${batches.status} in ('failed','unknown','running')
                        then jsonb_path_exists(${batches.steps}, '$[*] ? (@.status == "success" || @.affected > 0)')
                        else false end`,
                    status: sql<WorkWriteBatchStatus>`case
                        when ${batches.status} = 'pending' and (${staleWriteReview} or ${batches.revision} <> ${sessions.revision} or ${batches.updatedAt} <= now() - interval '15 minutes') then 'expired'
                        when ${batches.status} = 'running' and ${batches.updatedAt} <= now() - interval '15 minutes' then 'unknown'
                        else ${batches.status} end`,
                })
                .from(batches)
                .innerJoin(sessions, eq(sessions.sessionId, batches.sessionId))
                .innerJoin(chatSessions, eq(chatSessions.id, batches.sessionId))
                .where(
                    and(
                        authorized,
                        eq(sessions.organizationId, owner.organizationId),
                        eq(sessions.userId, owner.userId),
                        sql`(${batches.sessionId}, ${batches.requestId}) in (${pairs})`,
                    ),
                );
            // Different proposals often have the same status. Preserve their count.
            rows.push(...(await actions.unionAll(writes)));
        }
        return rows;
    }

    /** Decorate previously loaded message or Work metadata only. Keep generation-time snapshots intact. */
    async projectCompletions(owner: Pick<Owner, 'organizationId' | 'userId'>, turns: { sessionId: string; metadata: unknown }[]) {
        const targets = turns.flatMap(({ sessionId, metadata }) => {
            const requestId = pendingApprovalRequestId(metadata);
            return requestId ? [{ sessionId, requestId }] : [];
        });
        const rows = await this.receipts(owner, targets);
        const key = (sessionId: string, requestId: string) => JSON.stringify([sessionId, requestId]);
        const byTurn = new Map<string, typeof rows>();
        for (const row of rows) {
            const id = key(row.sessionId, row.requestId);
            const receipts = byTurn.get(id) ?? [];
            receipts.push(row);
            byTurn.set(id, receipts);
        }
        return <T>(sessionId: string, metadata: T, includeApprovalState = false) => {
            const requestId = pendingApprovalRequestId(metadata);
            if (!requestId) return metadata;
            const receipts = byTurn.get(key(sessionId, requestId)) ?? [];
            const projected = applyApprovalReceipts(metadata, receipts);
            // Both states map to APPROVAL_PENDING in the transcript. Only pending needs a decision.
            if (!includeApprovalState) return projected;
            const approvalState = receipts.some(row => row.status === 'pending') ? 'pending' : receipts.some(row => row.status === 'running') ? 'running' : undefined;
            return { ...projected, approvalState };
        };
    }

    async propose(value: typeof approvals.$inferInsert, revision?: string) {
        return this.db.transaction(async tx => {
            let approvalOnly = false;
            if (value.status === 'pending' || value.status === 'running') {
                const grant = await lockWriteTurn(tx, { ...value, revision });
                approvalOnly = grant.approvalOnly;
                if (value.status === 'running' && (grant.mode !== 'full' || approvalOnly)) throw new Error('Manual approval required.');
            }
            const [row] = await tx
                .insert(approvals)
                .values({ ...value, approvalOnly })
                .onConflictDoNothing()
                .returning({ id: approvals.id });
            return row;
        });
    }

    async list(owner: Owner) {
        await this.db
            .update(approvals)
            .set({ status: 'expired', encryptedInput: null })
            .where(and(owned(owner), eq(approvals.status, 'pending'), not(this.current(owner))));
        await this.db
            .update(approvals)
            .set({ status: 'unknown', encryptedInput: null, reason: 'unknown' })
            .where(and(owned(owner), eq(approvals.status, 'running'), not(recent)));
        return this.db
            .select({
                id: approvals.id,
                fingerprint: approvals.fingerprint,
                updatedAt: approvals.updatedAt,
                requestId: approvals.requestId,
                actionId: approvals.actionId,
                approvalOnly: approvals.approvalOnly,
                status: approvals.status,
                encryptedInput: approvals.encryptedInput,
                result: approvals.result,
                reason: approvals.reason,
            })
            .from(approvals)
            .where(owned(owner))
            .orderBy(desc(sql`${approvals.status} in ('pending','running')`), desc(approvals.updatedAt))
            .limit(20);
    }

    async claim(owner: Owner, id: string, approve: boolean) {
        const [row] = await this.db
            .update(approvals)
            .set({ status: approve ? 'running' : 'rejected', updatedAt: sql`now()`, ...(!approve ? { encryptedInput: null } : {}) })
            .where(and(owned(owner), eq(approvals.id, id), eq(approvals.status, 'pending'), this.current(owner)))
            .returning();
        return row;
    }

    async settle(owner: Owner, id: string, status: 'success' | 'failed' | 'unknown', result?: WorkActionResult, reason?: WorkActionApproval['reason']) {
        const [saved] = await this.db
            .update(approvals)
            .set({ status, encryptedInput: null, updatedAt: sql`now()`, result, reason })
            .where(and(owned(owner), eq(approvals.id, id), eq(approvals.status, 'running')))
            .returning({ id: approvals.id });
        if (!saved) throw new Error('Action interrupted. Verify the workspace before retrying.');
    }
}

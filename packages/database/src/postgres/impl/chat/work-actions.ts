import { and, desc, eq, exists, inArray, isNull, not, notExists, sql } from 'drizzle-orm';
import type { PostgresDBClient } from '@dory/shared';
import type { StudioActionResult, WorkActionApproval, WorkActionResult } from '@dory/shared/types/work-write';
import { chatMessages, chatSessions, workActionApprovals as approvals, workWriteSessions as sessions, works } from '@dory/database/postgres/schemas';
import { historyOwner } from '../organization/history-access';

type Owner = { organizationId: string; userId: string; sessionId: string };
const owned = (o: Owner) => and(eq(approvals.sessionId, o.sessionId), eq(approvals.organizationId, o.organizationId), eq(approvals.userId, o.userId));
const recent = sql`${approvals.updatedAt} > now() - interval '15 minutes'`;

export class WorkActionRepository {
    constructor(private db: PostgresDBClient) {}

    // Scope is checked inside the claim statement as well as before execution.
    // A chat can have more than one Work after a project context is reset.
    private current(owner: Owner) {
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
                            eq(sessions.mode, 'ask'),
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

    async propose(value: typeof approvals.$inferInsert) {
        const [row] = await this.db.insert(approvals).values(value).onConflictDoNothing().returning({ id: approvals.id });
        return row;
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
                requestId: approvals.requestId,
                actionId: approvals.actionId,
                status: approvals.status,
                encryptedInput: approvals.encryptedInput,
                result: approvals.result,
                fingerprint: approvals.fingerprint,
                updatedAt: approvals.updatedAt,
                reason: approvals.reason,
            })
            .from(approvals)
            .where(owned(owner))
            .orderBy(desc(sql`${approvals.status} in ('pending','running')`), desc(approvals.updatedAt))
            .limit(20);
    }

    async studioOutcomes(owner: Owner, ids: string[]) {
        if (!ids.length) return [];
        return this.db
            .select({ id: approvals.id, result: approvals.result, updatedAt: approvals.updatedAt })
            .from(approvals)
            .where(and(owned(owner), inArray(approvals.id, ids), eq(approvals.actionId, 'query.studioChange'), eq(approvals.status, 'success')));
    }

    async claim(owner: Owner, id: string, approve: boolean) {
        const [row] = await this.db
            .update(approvals)
            .set({ status: approve ? 'running' : 'rejected', updatedAt: sql`now()`, ...(!approve ? { encryptedInput: null } : {}) })
            .where(and(owned(owner), eq(approvals.id, id), eq(approvals.status, 'pending'), this.current(owner)))
            .returning();
        return row;
    }

    // A completed write cannot be claimed again. Verification can only finalize its own pending check.
    async finishStudioVerification(owner: Owner, id: string, result: StudioActionResult) {
        await this.db
            .update(approvals)
            .set({ result, updatedAt: sql`now()` })
            .where(
                and(
                    owned(owner),
                    eq(approvals.id, id),
                    eq(approvals.actionId, 'query.studioChange'),
                    eq(approvals.status, 'success'),
                    sql`${approvals.result}->'verification'->>'status' = 'checking'`,
                ),
            );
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

import { randomUUID } from 'node:crypto';
import { and, asc, eq, getTableColumns, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { KnowledgeProposalDraft } from '@dory/shared/types/knowledge-proposal';
import type { SqlHandoffEvidence } from '@dory/shared/types/sql-handoff';

import { chatMessages as messages, chatSessions as sessions } from '../../schemas/chat';
import { knowledgeProposalTasks as tasks, knowledgeProposals as proposals, sqlHandoffs as handoffs } from '../../schemas/knowledge-writeback';
import { workDocuments as reports, workDocumentVersions as versions } from '../../schemas/work-documents';
import { works } from '../../schemas/works';
import { historyOwner } from '../organization/history-access';
import type { QueryDatabase } from '../sql-console/save-queries';

export type Owner = { organizationId: string; userId: string };
type Chat = Owner & { chatId: string };
type Message = Chat & { messageId: string };
type Lease = { id: string; leaseToken: string };

const inChat = (input: Owner & { chatId?: string }) =>
    and(eq(handoffs.userId, input.userId), eq(handoffs.organizationId, input.organizationId), input.chatId !== undefined ? eq(handoffs.chatId, input.chatId) : undefined);
const visible = () =>
    and(
        eq(sessions.id, handoffs.chatId),
        eq(sessions.organizationId, handoffs.organizationId),
        eq(sessions.userId, handoffs.userId),
        sql`${sessions.projectId} is not distinct from ${handoffs.projectId}`,
        isNull(sessions.archivedAt),
        eq(sessions.type, 'global'),
    );
export const visibleChat = (userId: string) => and(visible(), historyOwner(sessions, userId));
const available = (input: Lease) =>
    and(eq(tasks.id, input.id), eq(tasks.status, 'running'), eq(tasks.leaseToken, input.leaseToken), gt(tasks.leaseExpiresAt, sql`clock_timestamp()`));

// The message transaction already holds the chat lock. An idempotent replay may
// reuse its original evidence, but cannot attach a different draft to old text.
export async function bindSqlHandoff(tx: Pick<QueryDatabase, 'insert' | 'select' | 'update'>, input: Message & { id: string; context?: Record<string, unknown>; replay: boolean }) {
    const [row] = await tx
        .select({ messageId: handoffs.messageId, available: gt(handoffs.expiresAt, sql`clock_timestamp()`) })
        .from(handoffs)
        .innerJoin(sessions, visible())
        .where(and(inChat(input), eq(handoffs.id, input.id)))
        .for('update', { of: handoffs });
    if (!row || (input.replay ? row.messageId !== input.messageId : row.messageId !== null || !row.available)) {
        throw new DatabaseError('SQL handoff expired, changed or already used.', 409);
    }
    if (input.replay) return;
    await tx.update(handoffs).set({ messageId: input.messageId }).where(eq(handoffs.id, input.id));
    await tx.insert(tasks).values({ id: input.id, context: input.context ?? {} });
}

function messageHandoffs(db: Pick<QueryDatabase, 'select'>, input: Message) {
    return db
        .select({ id: handoffs.id })
        .from(handoffs)
        .innerJoin(sessions, visibleChat(input.userId))
        .where(and(inChat(input), eq(handoffs.messageId, input.messageId)));
}

// Publish the task in the same transaction as the completed assistant response.
// A crash after commit leaves a queued task for the next worker to recover.
export async function releaseSqlHandoff(tx: Pick<QueryDatabase, 'select' | 'update'>, input: Message & { id?: string; skip?: boolean }) {
    const [row] = await tx
        .update(tasks)
        .set({ status: input.skip ? 'skipped' : 'queued' })
        .where(and(input.id ? eq(tasks.id, input.id) : undefined, inArray(tasks.id, messageHandoffs(tx, input)), eq(tasks.status, 'waiting')))
        .returning({ id: tasks.id });
    return Boolean(row);
}

export class SqlHandoffStore {
    constructor(protected readonly db: QueryDatabase) {}

    async createHandoff(input: Chat & { id?: string; projectId: string | null; evidence: SqlHandoffEvidence; expiresAt: Date }) {
        if (!input.evidence.items.length || !(input.expiresAt.getTime() > Date.now())) throw new DatabaseError('Invalid SQL handoff.', 400);
        return this.db.transaction(async tx => {
            const [chat] = await tx
                .select({ projectId: sessions.projectId })
                .from(sessions)
                .where(
                    and(
                        eq(sessions.id, input.chatId),
                        eq(sessions.organizationId, input.organizationId),
                        eq(sessions.type, 'global'),
                        historyOwner(sessions, input.userId),
                        isNull(sessions.archivedAt),
                    ),
                )
                .for('share');
            if (!chat || chat.projectId !== input.projectId) throw new DatabaseError('Chat unavailable.', 404);
            const { id, organizationId, userId, chatId, projectId, evidence, expiresAt } = input;
            const [row] = await tx.insert(handoffs).values({ id, organizationId, userId, chatId, projectId, evidence, expiresAt }).returning();
            return row!;
        });
    }

    async getHandoff(input: Owner & { id: string; chatId?: string }) {
        const [row] = await this.db
            .select(getTableColumns(handoffs))
            .from(handoffs)
            .innerJoin(sessions, visibleChat(input.userId))
            .where(and(eq(handoffs.id, input.id), inChat(input), or(sql`${handoffs.messageId} is not null`, gt(handoffs.expiresAt, sql`clock_timestamp()`))));
        return row ?? null;
    }

    /** Sent corrections outlive drafts and result storage. Neither proposals nor an assistant reply are required. */
    async listHandoffHistory(input: Chat & { messageIds: string[] }) {
        if (!input.messageIds.length) return [];
        return this.db
            .select({
                messageId: messages.id,
                handoffId: handoffs.id,
                projectId: handoffs.projectId,
                evidence: handoffs.evidence,
                workId: works.workId,
                reportScope: versions.scope,
            })
            .from(handoffs)
            .innerJoin(sessions, visibleChat(input.userId))
            .innerJoin(
                messages,
                and(
                    eq(messages.id, handoffs.messageId),
                    eq(messages.organizationId, handoffs.organizationId),
                    eq(messages.sessionId, handoffs.chatId),
                    eq(messages.userId, handoffs.userId),
                    eq(messages.role, 'user'),
                    sql`${messages.metadata}->>'sqlHandoffId' = ${handoffs.id}`,
                ),
            )
            .leftJoin(
                works,
                and(
                    eq(works.organizationId, handoffs.organizationId),
                    historyOwner(works, input.userId),
                    isNull(works.archivedAt),
                    sql`${works.workId} = ${handoffs.evidence}->>'workId'`,
                    sql`(${handoffs.evidence}->>'source' = 'report' or
                        (${works.metadata}->>'source' = 'internal_chat' and ${works.metadata}->>'chatId' = ${handoffs.chatId}))`,
                ),
            )
            .leftJoin(
                reports,
                and(
                    eq(reports.organizationId, handoffs.organizationId),
                    historyOwner(reports, input.userId),
                    isNull(reports.archivedAt),
                    sql`${reports.id} = ${handoffs.evidence} #>> '{report,documentId}'`,
                ),
            )
            .leftJoin(
                versions,
                and(
                    eq(versions.documentId, reports.id),
                    sql`${versions.revision}::text = ${handoffs.evidence} #>> '{report,revision}'`,
                    sql`coalesce(${versions.sourceChatId}, ${reports.chatId}) = ${handoffs.chatId}`,
                ),
            )
            .where(and(inChat(input), inArray(handoffs.messageId, input.messageIds)));
    }

    async release(input: Message & { skip?: boolean }) {
        return releaseSqlHandoff(this.db, input);
    }

    async retry(input: Message) {
        const [row] = await this.db
            .update(tasks)
            .set({ status: 'queued', error: null })
            .where(and(inArray(tasks.id, messageHandoffs(this.db, input)), eq(tasks.status, 'failed')))
            .returning({ id: tasks.id });
        return !!row;
    }

    async claim({ leaseMs = 120_000 }: { leaseMs?: number } = {}) {
        return this.db.transaction(async tx => {
            await tx.delete(handoffs).where(and(isNull(handoffs.messageId), lte(handoffs.expiresAt, sql`clock_timestamp()`)));
            const [row] = await tx
                .select({ handoff: handoffs })
                .from(tasks)
                .innerJoin(handoffs, eq(handoffs.id, tasks.id))
                .where(or(eq(tasks.status, 'queued'), and(eq(tasks.status, 'running'), lte(tasks.leaseExpiresAt, sql`clock_timestamp()`))))
                .orderBy(asc(tasks.createdAt), asc(tasks.id))
                .limit(1)
                .for('update', { of: tasks, skipLocked: true });
            if (!row) return null;
            const leaseToken = randomUUID();
            const [task] = await tx
                .update(tasks)
                .set({ status: 'running', leaseToken, leaseExpiresAt: sql`clock_timestamp()+${leaseMs} * interval '1 millisecond'`, attempts: sql`${tasks.attempts}+1` })
                .where(eq(tasks.id, row.handoff.id))
                .returning();
            return { ...task!, leaseToken, handoff: row.handoff };
        });
    }

    async complete(input: Lease & { proposals: KnowledgeProposalDraft[] }) {
        return this.db.transaction(async tx => {
            const [task] = await tx
                .update(tasks)
                .set({ status: input.proposals.length ? 'ready' : 'skipped', leaseToken: null, leaseExpiresAt: null, error: null })
                .where(available(input))
                .returning({ id: tasks.id });
            if (!task) return false;
            if (input.proposals.length) await tx.insert(proposals).values(input.proposals.map((payload, position) => ({ handoffId: task.id, position, payload })));
            return true;
        });
    }

    async fail(input: Lease & { error: string }) {
        const [row] = await this.db
            .update(tasks)
            .set({ status: 'failed', error: input.error.slice(0, 1000), leaseToken: null, leaseExpiresAt: null })
            .where(available(input))
            .returning({ id: tasks.id });
        return !!row;
    }

    async getTask(input: Message) {
        const [task] = await this.db
            .select()
            .from(tasks)
            .where(inArray(tasks.id, messageHandoffs(this.db, input)));
        if (!task) return null;
        const entries = await this.db.select().from(proposals).where(eq(proposals.handoffId, task.id)).orderBy(asc(proposals.position));
        return { ...task, proposals: entries };
    }

    async getProposal(input: Owner & { id: string }) {
        const [row] = await this.db
            .select({ ...getTableColumns(proposals), handoff: handoffs })
            .from(proposals)
            .innerJoin(handoffs, eq(handoffs.id, proposals.handoffId))
            .innerJoin(sessions, visibleChat(input.userId))
            .where(and(eq(proposals.id, input.id), inChat(input)));
        return row ?? null;
    }

    async dismiss(input: Owner & { id: string }) {
        const allowed = this.db.select({ id: handoffs.id }).from(handoffs).innerJoin(sessions, visibleChat(input.userId)).where(inChat(input));
        const [row] = await this.db
            .update(proposals)
            .set({ status: 'dismissed' })
            .where(and(eq(proposals.id, input.id), inArray(proposals.handoffId, allowed), eq(proposals.status, 'pending')))
            .returning({ id: proposals.id });
        return !!row;
    }

    async nextMaintenanceAt(): Promise<number | null> {
        const [row] = await this.db
            .select({
                due: sql<string | null>`least(
            (select min(expires_at) from sql_handoffs where message_id is null),
            (select min(created_at) from knowledge_proposal_tasks where status='queued'),
            (select min(lease_expires_at) from knowledge_proposal_tasks where status='running')
        )`,
            })
            .from(sql`(values (1)) t`);
        return row?.due ? new Date(row.due).getTime() : null;
    }
}

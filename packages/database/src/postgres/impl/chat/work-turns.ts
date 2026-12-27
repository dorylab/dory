import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkQueueSnapshot, WorkQueueDraft, WorkBranchSource, WorkTurnStatus, WorkTurnView } from '@dory/shared/types/work-turn';
import { and, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { historyOwner } from '../organization/history-access';
import { chatSessions, chatMessages, workTurns as turns, workTurnQueue as queue, workActionApprovals, workWriteBatches, reportAgentDrafts, workDocuments } from '../../schemas';

type Owner = { organizationId: string; userId: string; sessionId: string };
type DB = Pick<PostgresDBClient, 'select' | 'update' | 'insert'>;
type Row = typeof turns.$inferSelect;
const belongs = (o: Owner) =>
    and(
        eq(chatSessions.id, o.sessionId),
        eq(chatSessions.organizationId, o.organizationId),
        historyOwner(chatSessions, o.userId),
        eq(chatSessions.type, 'global'),
        isNull(chatSessions.archivedAt),
    );
const active = (sessionId: string, requestId: string) => and(eq(turns.sessionId, sessionId), eq(turns.requestId, requestId), eq(turns.status, 'running'));
const view = (row: Row, approval: boolean): WorkTurnView => ({
    requestId: row.requestId,
    messageId: row.messageId,
    ordinal: row.ordinal,
    status: row.status === 'approval' && !approval ? 'completed' : row.status,
    responseId: row.responseId,
    origin: row.origin,
    steerable: row.status === 'running' && row.steerable && !approval,
    steerId: row.steerId,
    steerApplied: row.steerApplied,
    approval,
});

async function pending(db: DB, o: Owner) {
    const states = ['pending', 'running', 'unknown'] as const;
    const [batch] = await db
        .select({ id: workWriteBatches.id })
        .from(workWriteBatches)
        .where(and(eq(workWriteBatches.sessionId, o.sessionId), inArray(workWriteBatches.status, [...states])))
        .limit(1);
    if (batch) return true;
    const [action] = await db
        .select({ id: workActionApprovals.id })
        .from(workActionApprovals)
        .where(and(eq(workActionApprovals.sessionId, o.sessionId), inArray(workActionApprovals.status, [...states])))
        .limit(1);
    if (action) return true;
    const [draft] = await db
        .select({ id: reportAgentDrafts.requestId })
        .from(reportAgentDrafts)
        .innerJoin(workDocuments, eq(reportAgentDrafts.documentId, workDocuments.id))
        .where(
            and(
                eq(workDocuments.organizationId, o.organizationId),
                eq(workDocuments.userId, o.userId),
                isNull(workDocuments.archivedAt),
                or(eq(reportAgentDrafts.sourceChatId, o.sessionId), eq(workDocuments.chatId, o.sessionId)),
                isNull(reportAgentDrafts.completedRevision),
                sql`${reportAgentDrafts.content}->'pendingEdit' is not null`,
            ),
        )
        .limit(1);
    return !!draft;
}

async function locked(db: DB, o: Owner) {
    const [session] = await db.select({ id: chatSessions.id, projectId: chatSessions.projectId }).from(chatSessions).where(belongs(o)).for('update');
    if (!session) throw new DatabaseError('Work unavailable.', 404);
    return session;
}

const queueOwner = (o: Owner) => and(eq(queue.sessionId, o.sessionId), eq(queue.organizationId, o.organizationId), eq(queue.userId, o.userId));
async function readQueue(db: DB, o: Owner): Promise<WorkQueueSnapshot> {
    const [row] = await db.select({ revision: queue.revision, drafts: queue.drafts }).from(queue).where(queueOwner(o));
    return row ?? { revision: 0, drafts: [] };
}

async function writeQueue(db: DB, o: Owner, prior: WorkQueueSnapshot, drafts: WorkQueueDraft[]) {
    const next = { revision: prior.revision + 1, drafts };
    if (prior.revision)
        await db
            .update(queue)
            .set({ ...next, updatedAt: new Date() })
            .where(queueOwner(o));
    else await db.insert(queue).values({ sessionId: o.sessionId, userId: o.userId, organizationId: o.organizationId, ...next });
    return next;
}

async function requireQueuedDraft(db: DB, o: Owner, id: string, text: string | undefined) {
    const current = await readQueue(db, o);
    if (current.drafts[0]?.id !== id || current.drafts[0]?.text !== text?.trim()) throw new DatabaseError('WORK_QUEUE_CHANGED', 409);
    return current;
}

export class WorkTurnRepository {
    constructor(private db: PostgresDBClient) {}
    async queue(o: Owner) {
        const [session] = await this.db.select({ id: chatSessions.id }).from(chatSessions).where(belongs(o));
        if (!session) throw new DatabaseError('Work unavailable.', 404);
        return readQueue(this.db, o);
    }
    async saveQueue(o: Owner, input: WorkQueueSnapshot) {
        return this.db.transaction(async tx => {
            await locked(tx, o);
            const current = await readQueue(tx, o);
            if (input.revision !== current.revision) {
                // A turn can remove the same draft in the transaction that accepts it. Acknowledge an identical end state.
                if (
                    input.drafts.length === current.drafts.length &&
                    current.drafts.every((item, index) => input.drafts[index].id === item.id && input.drafts[index].text === item.text)
                )
                    return current;
                throw new DatabaseError('WORK_QUEUE_CHANGED', 409);
            }
            const ids = input.drafts.map(draft => draft.id);
            if (ids.length > 100 || new Set(ids).size !== ids.length || input.drafts.some(draft => !draft.text.trim() || draft.text.length > 64000))
                throw new DatabaseError('Invalid queue.', 400);
            // Drafts restored from an older browser session may already have been dispatched or consumed at a checkpoint.
            const accepted = ids.length
                ? await tx
                      .select({ messageId: turns.messageId, steerId: turns.steerId, applied: turns.steerApplied })
                      .from(turns)
                      .where(and(eq(turns.sessionId, o.sessionId), or(inArray(turns.messageId, ids), inArray(turns.steerId, ids))))
                : [];
            const consumed = new Set(accepted.flatMap(row => (row.applied ? [row.messageId, row.steerId] : [row.messageId])));
            const drafts = input.drafts.filter(item => !consumed.has(item.id)).map(({ id, text }) => ({ id, text: text.trim() }));
            const [steering] = await tx
                .select({ id: turns.steerId, text: turns.steerText })
                .from(turns)
                .where(and(eq(turns.sessionId, o.sessionId), eq(turns.status, 'running'), eq(turns.steerApplied, false), sql`${turns.steerId} IS NOT NULL`));
            if (steering && (drafts[0]?.id !== steering.id || drafts[0].text !== steering.text)) throw new DatabaseError('WORK_QUEUE_STEERING', 409);
            return writeQueue(tx, o, current, drafts);
        });
    }
    async begin(
        o: Owner & { messageId: string; requestId: string; origin?: WorkBranchSource; queued?: boolean; queuedText?: string; regenerate?: boolean; projectId?: string | null },
    ) {
        return this.db.transaction(async tx => {
            const session = await locked(tx, o);
            if ((o.projectId ?? null) !== session.projectId) throw new DatabaseError('WORK_CHANGED', 409);
            const [latest] = await tx.select().from(turns).where(eq(turns.sessionId, o.sessionId)).orderBy(desc(turns.ordinal)).limit(1);
            const [duplicate] = await tx
                .select({ id: turns.requestId })
                .from(turns)
                .where(and(eq(turns.sessionId, o.sessionId), or(eq(turns.messageId, o.messageId), and(eq(turns.steerId, o.messageId), eq(turns.steerApplied, true)))))
                .limit(1);
            if (duplicate) throw new DatabaseError('WORK_TURN_DUPLICATE', 409);
            if (latest && ['running', 'unknown'].includes(latest.status)) throw new DatabaseError('WORK_TURN_BUSY', 409);
            if ((o.queued || o.regenerate) && (await pending(tx, o))) throw new DatabaseError('WORK_TURN_APPROVAL', 409);
            if (o.queued) {
                const current = await requireQueuedDraft(tx, o, o.messageId, o.queuedText);
                await writeQueue(tx, o, current, current.drafts.slice(1));
            }
            if (o.origin && latest) throw new DatabaseError('Choose a fresh Work for this branch.', 409);
            const [existing] = await tx.select({ id: chatMessages.id }).from(chatMessages).where(eq(chatMessages.id, o.messageId)).limit(1);
            if (existing) throw new DatabaseError('WORK_TURN_DUPLICATE', 409);
            const [row] = await tx
                .insert(turns)
                .values({ requestId: o.requestId, messageId: o.messageId, sessionId: o.sessionId, status: 'running', ordinal: (latest?.ordinal ?? 0) + 1, origin: o.origin })
                .returning();
            return view(row, false);
        });
    }
    async heartbeat(o: Owner & { requestId: string }, steerable?: boolean) {
        const [row] = await this.db.update(turns).set({ updatedAt: new Date(), steerable }).where(active(o.sessionId, o.requestId)).returning({ id: turns.requestId });
        return Boolean(row);
    }
    async state(o: Owner & { messageId?: string }) {
        const [session] = await this.db.select({ id: chatSessions.id }).from(chatSessions).where(belongs(o));
        if (!session) return null;
        // A dead server cannot prove that external changes stopped. Never reclaim its turn automatically.
        await this.db
            .update(turns)
            .set({ status: 'unknown', steerable: false })
            .where(and(eq(turns.sessionId, o.sessionId), eq(turns.status, 'running'), lt(turns.updatedAt, new Date(Date.now() - 180_000))));
        const [row] = await this.db
            .select()
            .from(turns)
            .where(and(eq(turns.sessionId, o.sessionId), o.messageId ? or(eq(turns.messageId, o.messageId), eq(turns.steerId, o.messageId)) : undefined))
            .orderBy(desc(turns.ordinal))
            .limit(1);
        if (!row) return null;
        // Stopping or losing the stream does not resolve a proposal created by an earlier tool.
        return view(row, row.status !== 'running' || row.steerable ? await pending(this.db, o) : false);
    }
    async requestSteer(o: Owner & { requestId: string; id: string; text: string | null }) {
        return this.db.transaction(async tx => {
            await locked(tx, o);
            if (o.text) await requireQueuedDraft(tx, o, o.id, o.text);
            if (o.text && (await pending(tx, o))) throw new DatabaseError('WORK_TURN_APPROVAL', 409);
            const [row] = await tx
                .update(turns)
                .set({ steerId: o.text ? o.id : null, steerText: o.text })
                .where(
                    and(
                        active(o.sessionId, o.requestId),
                        eq(turns.steerable, true),
                        eq(turns.steerApplied, false),
                        o.text ? or(isNull(turns.steerId), eq(turns.steerId, o.id)) : eq(turns.steerId, o.id),
                    ),
                )
                .returning();
            if (!row) throw new DatabaseError('WORK_TURN_CHANGED', 409);
            return view(row, false);
        });
    }
    async consumeSteer(o: Owner & { requestId: string }) {
        return this.db.transaction(async tx => {
            await locked(tx, o);
            const [row] = await tx
                .select()
                .from(turns)
                .where(and(active(o.sessionId, o.requestId), eq(turns.steerable, true), eq(turns.steerApplied, false), sql`${turns.steerId} is not null`))
                .for('update');
            if (!row?.steerText || !row.steerId) return null;
            if (await pending(tx, o)) return null;
            const current = await requireQueuedDraft(tx, o, row.steerId, row.steerText);
            await writeQueue(tx, o, current, current.drafts.slice(1));
            await tx.update(turns).set({ steerApplied: true, steerable: false }).where(active(o.sessionId, o.requestId));
            return { id: row.steerId, text: row.steerText };
        });
    }
    async finish(o: Owner & { requestId: string; responseId?: string; status: Exclude<WorkTurnStatus, 'running'> }) {
        const status = o.status === 'completed' && (await pending(this.db, o)) ? 'approval' : o.status;
        await this.db.update(turns).set({ status, responseId: o.responseId, steerable: false, updatedAt: new Date(), steerText: null }).where(active(o.sessionId, o.requestId));
    }
    async acknowledge(o: Owner & { requestId: string }) {
        return this.db.transaction(async tx => {
            await locked(tx, o);
            if (await pending(tx, o)) throw new DatabaseError('WORK_TURN_APPROVAL', 409);
            const [row] = await tx
                .update(turns)
                .set({ status: 'stopped', updatedAt: new Date(), steerText: null })
                .where(and(eq(turns.requestId, o.requestId), eq(turns.sessionId, o.sessionId), eq(turns.status, 'unknown')))
                .returning();
            if (!row) throw new DatabaseError('WORK_TURN_CHANGED', 409);
            return view(row, false);
        });
    }
}

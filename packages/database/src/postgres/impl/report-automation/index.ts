import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type { PostgresDBClient } from '@dory/shared';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { reportSlot } from '@dory/shared/utils/report-cadence';
import type { ReportAttemptReason, ReportCadence, ReportPlan } from '@dory/shared/types/report-automation';
import { reportJobs as jobs, reportJobRuns as runs, reportBatches as batches, reportServiceAccounts as accounts } from '../../schemas/report-automation';
import { workDocuments as documents, workDocumentVersions as versions } from '../../schemas/work-documents';
import { connectionIdentities, connections } from '../../schemas/connections';
import { historyOwner } from '../organization/history-access';

type Job = typeof jobs.$inferSelect;
type Viewer = { organizationId: string; userId: string; admin?: boolean };
type Claim = { job: Job; run: typeof runs.$inferSelect; token: string };
type Outcome = {
    state: 'accepted' | 'failed' | 'unknown' | 'cancelled' | 'skipped';
    reason?: ReportAttemptReason;
    pause?: boolean;
    revision?: number;
    batchId?: string;
    content?: WorkDocumentContent;
    sealedText?: string;
};
const lease = (now: Date) => new Date(+now + 90000);
const manageable = (input: Viewer) =>
    and(eq(jobs.organizationId, input.organizationId), or(and(eq(jobs.userId, input.userId), isNull(jobs.serviceId)), input.admin ? isNotNull(jobs.serviceId) : undefined));
const ownedJob = (input: Viewer & { id: string }) => and(manageable(input), eq(jobs.id, input.id));
const locked = (c: Claim, now: Date) => and(eq(jobs.id, c.job.id), eq(jobs.leaseToken, c.token), gt(jobs.leaseUntil, now), eq(jobs.state, 'active'));
const scope = (key: { organizationId: string; documentId: string; revision: number }) =>
    and(eq(batches.documentId, key.documentId), eq(batches.organizationId, key.organizationId), eq(batches.revision, key.revision));
function unavailable(): never {
    throw new DatabaseError('Schedule unavailable or already changed.', 409);
}

async function pruneBatches(tx: Parameters<Parameters<PostgresDBClient['transaction']>[0]>[0], key: Parameters<typeof scope>[0]) {
    const old = await tx.select({ id: batches.id }).from(batches).where(scope(key)).orderBy(desc(batches.capturedAt)).offset(10);
    if (old.length)
        await tx.delete(batches).where(
            inArray(
                batches.id,
                old.map(r => r.id),
            ),
        );
}

export class PostgresReportAutomationRepository {
    constructor(private db: PostgresDBClient) {}
    async availableIdentities(organizationId: string, connectionId: string) {
        const [source] = await this.db
            .select({ status: connections.status })
            .from(connections)
            .where(and(eq(connections.organizationId, organizationId), eq(connections.id, connectionId), isNull(connections.deletedAt)));
        if (!source || source.status === 'disabled') throw new DatabaseError('Refresh source unavailable.', 403);
        return this.db
            .select({ id: connectionIdentities.id })
            .from(connectionIdentities)
            .where(
                and(
                    eq(connectionIdentities.organizationId, organizationId),
                    eq(connectionIdentities.connectionId, connectionId),
                    isNull(connectionIdentities.deletedAt),
                    eq(connectionIdentities.enabled, true),
                    eq(connectionIdentities.status, 'active'),
                ),
            );
    }
    async accounts(organizationId: string) {
        return this.db
            .select()
            .from(accounts)
            .where(and(eq(accounts.organizationId, organizationId), isNull(accounts.disabledAt)));
    }
    async createAccount(values: Omit<typeof accounts.$inferInsert, 'id' | 'createdAt' | 'disabledAt' | 'disabledBy'>) {
        const [row] = await this.db
            .insert(accounts)
            .values({ ...values, id: randomUUID() })
            .returning();
        return row;
    }
    async disableAccount({ id, organizationId, userId }: Viewer & { id: string }) {
        await this.db.transaction(async tx => {
            const changed = await tx
                .update(accounts)
                .set({ disabledAt: new Date(), disabledBy: userId })
                .where(and(eq(accounts.organizationId, organizationId), eq(accounts.id, id), isNull(accounts.disabledAt)))
                .returning({ id: accounts.id });
            if (!changed.length) unavailable();
            await tx
                .update(jobs)
                .set({ state: 'paused', reason: 'access', leaseToken: null, leaseUntil: null, runNow: null, changedBy: userId, updatedAt: new Date() })
                .where(and(eq(jobs.serviceId, id), eq(jobs.state, 'active')));
            await tx
                .update(runs)
                .set({ state: 'cancelled', reason: 'access', finishedAt: new Date() })
                .where(and(eq(runs.actorId, id), eq(runs.state, 'running')));
        });
    }
    // A service grant pins one immutable revision. No creator session or personal credentials are used.
    async refreshSource(input: Viewer & { documentId: string; revision: number; serviceId?: string | null }) {
        const { organizationId, documentId, revision, serviceId } = input;
        const [row] = await this.db
            .select({ title: versions.title, content: versions.content, scope: versions.scope, chatId: documents.chatId })
            .from(documents)
            .innerJoin(versions, and(eq(versions.documentId, documents.id), eq(versions.revision, revision)))
            .where(
                and(
                    eq(documents.id, documentId),
                    eq(documents.organizationId, organizationId),
                    eq(documents.revision, revision),
                    isNull(documents.archivedAt),
                    eq(versions.status, 'ready'),
                    serviceId ? undefined : historyOwner(documents, input.userId),
                ),
            );
        if (!row) throw new DatabaseError('Report revision changed.', 409);
        if (serviceId) {
            const [account] = await this.db
                .select()
                .from(accounts)
                .where(
                    and(
                        eq(accounts.id, serviceId),
                        eq(accounts.organizationId, organizationId),
                        eq(accounts.documentId, documentId),
                        eq(accounts.revision, revision),
                        isNull(accounts.disabledAt),
                    ),
                );
            if (!account) throw new DatabaseError('Service authorization unavailable.', 403);
            return { ...row, account };
        }
        return { ...row, account: null };
    }
    async readyForDelivery(input: { organizationId: string; documentId: string; revision: number }, capturedAt: Date, now: Date) {
        const [pending] = await this.db
            .select({ id: jobs.id })
            .from(jobs)
            .where(
                and(
                    eq(jobs.organizationId, input.organizationId),
                    eq(jobs.documentId, input.documentId),
                    sql`${jobs.plan}->>'kind'='refresh' AND ${jobs.plan}->>'revision'=${String(input.revision)}`,
                    or(
                        and(eq(jobs.state, 'active'), or(lte(jobs.nextAt, now), isNotNull(jobs.runNow), isNotNull(jobs.leaseToken))),
                        and(eq(jobs.state, 'paused'), isNotNull(jobs.reason), gt(jobs.updatedAt, capturedAt)),
                    ),
                ),
            )
            .limit(1);
        return !pending;
    }
    async saveManualBatch(input: Viewer & { documentId: string; revision: number; requestId: string; previousId: string | null; content: WorkDocumentContent }) {
        const { organizationId, documentId, revision, requestId, previousId, content } = input;
        const key = { organizationId, documentId, revision };
        const id = 'manual:' + requestId;
        return this.db.transaction(async tx => {
            const [doc] = await tx
                .select({ id: documents.id })
                .from(documents)
                .where(
                    and(
                        eq(documents.id, documentId),
                        eq(documents.organizationId, organizationId),
                        eq(documents.revision, revision),
                        historyOwner(documents, input.userId),
                        isNull(documents.archivedAt),
                    ),
                )
                .for('update');
            if (!doc) unavailable();
            const [prior] = await tx
                .select()
                .from(batches)
                .where(and(scope(key), eq(batches.id, id)));
            if (prior) return prior;
            const [latest] = await tx.select({ id: batches.id }).from(batches).where(scope(key)).orderBy(desc(batches.capturedAt)).limit(1);
            if ((latest?.id ?? null) !== previousId) throw new DatabaseError('A newer refresh is available. Review it before refreshing again.', 409);
            const [saved] = await tx
                .insert(batches)
                .values({ ...key, id, content, capturedAt: new Date() })
                .returning();
            await pruneBatches(tx, key);
            return saved;
        });
    }
    async latestBatchInfo(input: { organizationId: string; documentId: string; revision: number }) {
        const [row] = await this.db.select({ id: batches.id, capturedAt: batches.capturedAt }).from(batches).where(scope(input)).orderBy(desc(batches.capturedAt)).limit(1);
        return row ?? null;
    }
    async latestBatch(input: { organizationId: string; documentId: string; revision: number }) {
        const [row] = await this.db.select().from(batches).where(scope(input)).orderBy(desc(batches.capturedAt)).limit(1);
        return row ?? null;
    }
    async batch(input: { organizationId: string; documentId: string; revision: number; id: string }) {
        const [row] = await this.db
            .select()
            .from(batches)
            .where(and(scope(input), eq(batches.id, input.id)));
        return row ?? null;
    }
    async create(input: Viewer & { name: string; documentId: string; plan: ReportPlan; cadence: ReportCadence; now?: Date }) {
        const { organizationId, userId, name, documentId, plan, cadence } = input;
        const [job] = await this.db
            .insert(jobs)
            .values({
                organizationId,
                userId,
                documentId,
                name,
                plan,
                cadence,
                serviceId: plan.kind === 'refresh' ? plan.serviceId : null,
                id: randomUUID(),
                nextAt: reportSlot(cadence, input.now ?? new Date(), 'next'),
                changedBy: userId,
            })
            .returning();
        return job;
    }
    async get(input: Viewer & { id: string }) {
        const [job] = await this.db.select().from(jobs).where(ownedJob(input));
        if (!job) throw new DatabaseError('Schedule not found.', 404);
        return job;
    }
    async list(viewer: Viewer) {
        const rows = await this.db
            .select()
            .from(jobs)
            .where(and(manageable(viewer), inArray(jobs.state, ['active', 'paused'])))
            .orderBy(desc(jobs.createdAt));
        if (!rows.length) return [];
        const entries = await this.db
            .select()
            .from(runs)
            .where(
                inArray(
                    runs.jobId,
                    rows.map(row => row.id),
                ),
            )
            .orderBy(desc(runs.startedAt));
        return rows.map(job => ({ ...job, runs: entries.filter(item => item.jobId === job.id).slice(0, 30) }));
    }
    async change(input: Viewer & { id: string; action: 'pause' | 'resume' | 'run' | 'cancel' | 'rebind'; now?: Date; plan?: ReportPlan; cadence?: ReportCadence; expected: Date }) {
        const now = input.now ?? new Date();
        return this.db.transaction(async tx => {
            const [job] = await tx.select().from(jobs).where(ownedJob(input)).for('update');
            if (!job || job.state === 'cancelled' || +job.updatedAt !== +input.expected) unavailable();
            const action = input.action;
            const active = job.leaseUntil && +job.leaseUntil > +now;
            if (active && !['cancel', 'pause'].includes(action)) unavailable();
            if (action === 'run' && (job.state !== 'active' || job.runNow)) unavailable();
            if (action === 'run' || action === 'resume') {
                const [outstanding] = await tx
                    .select()
                    .from(runs)
                    .where(and(eq(runs.jobId, job.id), inArray(runs.state, ['unknown', 'sending'])))
                    .limit(1);
                if (outstanding) throw new DatabaseError('Check the previous delivery first.', 409);
            }
            if (action === 'rebind' && (!input.plan || input.plan.kind !== job.plan.kind)) unavailable();
            if (action === 'pause' || action === 'cancel') {
                await tx
                    .update(runs)
                    .set({ state: 'cancelled', reason: 'cancelled', finishedAt: now })
                    .where(and(eq(runs.jobId, job.id), eq(runs.state, 'running')));
                await tx
                    .update(runs)
                    .set({ state: 'unknown', reason: 'unknown', finishedAt: now })
                    .where(and(eq(runs.jobId, job.id), eq(runs.state, 'sending')));
            }
            const modified = action === 'rebind' ? input.plan : undefined;
            const [updated] = await tx
                .update(jobs)
                .set({
                    state: action === 'cancel' ? 'cancelled' : action === 'pause' || action === 'rebind' ? 'paused' : 'active',
                    nextAt: action === 'resume' ? reportSlot(job.cadence, now, 'next') : job.nextAt,
                    runNow: action === 'run' ? now : null,
                    updatedAt: now,
                    changedBy: input.userId,
                    reason: null,
                    leaseToken: null,
                    leaseUntil: null,
                    cadence: modified ? input.cadence : undefined,
                    plan:
                        modified ??
                        (action === 'cancel' && job.plan.kind === 'delivery' ? { ...job.plan, sealedUrl: undefined, recipientEmail: undefined, inbox: undefined } : undefined),
                    ...(modified ? { lastBatch: null, lastSuccess: null } : {}),
                    ...(modified?.kind === 'refresh' ? { serviceId: modified.serviceId ?? null } : {}),
                })
                .where(eq(jobs.id, job.id))
                .returning();
            return updated;
        });
    }
    async acknowledge(input: Viewer & { id: string; runId: string; read: boolean }) {
        const job = await this.get(input);
        if (input.read && job.userId !== input.userId) unavailable();
        const changed = await this.db
            .update(runs)
            .set(input.read ? { readAt: new Date() } : { state: 'cancelled', reason: 'unknown', changedBy: input.userId })
            .where(and(eq(runs.jobId, job.id), eq(runs.id, input.runId), eq(runs.state, input.read ? 'accepted' : 'unknown')))
            .returning({ id: runs.id });
        if (!changed.length) unavailable();
    }
    async hasDue(now = new Date(), kind: ReportPlan['kind'] | 'both' = 'both') {
        const [due] = await this.db
            .select({ id: jobs.id })
            .from(jobs)
            .where(
                and(
                    eq(jobs.state, 'active'),
                    kind === 'both' ? undefined : sql`${jobs.plan}->>'kind' = ${kind}`,
                    or(isNotNull(jobs.runNow), lte(jobs.nextAt, now), lte(jobs.leaseUntil, now)),
                ),
            )
            .limit(1);
        return !!due;
    }
    async claim(now = new Date(), kind: ReportPlan['kind'] | 'both' = 'both') {
        return this.db.transaction(async tx => {
            const [selected] = await tx
                .select()
                .from(jobs)
                .where(
                    and(
                        eq(jobs.state, 'active'),
                        kind === 'both' ? undefined : sql`${jobs.plan}->>'kind' = ${kind}`,
                        or(isNotNull(jobs.runNow), lte(jobs.nextAt, now), isNotNull(jobs.leaseToken)),
                        or(isNull(jobs.leaseUntil), lte(jobs.leaseUntil, now)),
                        // Another replica may have taken the due refresh. Leave the subscription
                        // due until it commits a batch or reports a failure.
                        sql`(coalesce(${jobs.plan}->>'follow','false') <> 'true' OR NOT EXISTS (
                          SELECT 1 FROM report_jobs r WHERE r.organization_id=${jobs.organizationId}
                            AND r.document_id=${jobs.documentId} AND r.plan->>'revision'=${jobs.plan}->>'revision'
                            AND r.plan->>'kind'='refresh' AND r.state='active'
                            AND (r.next_at <= ${now.toISOString()} OR r.run_now IS NOT NULL OR r.lease_token IS NOT NULL)
                        ))`,
                    ),
                )
                .orderBy(sql`case when ${jobs.plan}->>'kind'='refresh' then 0 else 1 end`, jobs.nextAt)
                .limit(1)
                .for('update', { skipLocked: true });
            if (!selected) return null;
            const [prior] = await tx
                .select()
                .from(runs)
                .where(and(eq(runs.jobId, selected.id), inArray(runs.state, ['running', 'sending'])))
                .limit(1);
            if (prior?.state === 'sending') {
                await tx.update(runs).set({ state: 'unknown', reason: 'unknown', finishedAt: now }).where(eq(runs.id, prior.id));
                await tx.update(jobs).set({ state: 'paused', reason: 'unknown', leaseUntil: null, leaseToken: null, updatedAt: now }).where(eq(jobs.id, selected.id));
                return null;
            }
            const scheduledAt = selected.runNow ?? (prior && +selected.nextAt > +now ? prior.scheduledAt : reportSlot(selected.cadence, now, 'latest'));
            if (prior && +scheduledAt !== +prior.scheduledAt) await tx.update(runs).set({ state: 'skipped', reason: 'superseded', finishedAt: now }).where(eq(runs.id, prior.id));
            const token = randomUUID();
            const [job] = await tx
                .update(jobs)
                .set({ leaseToken: token, leaseUntil: lease(now), runNow: null, nextAt: reportSlot(selected.cadence, now, 'next') })
                .where(eq(jobs.id, selected.id))
                .returning();
            const [run] = await tx
                .insert(runs)
                .values({ id: randomUUID(), jobId: job.id, scheduledAt, startedAt: now, state: 'running', actorId: job.serviceId ?? job.userId, changedBy: job.changedBy })
                .onConflictDoUpdate({ target: [runs.jobId, runs.scheduledAt], set: { startedAt: now }, setWhere: eq(runs.state, 'running') })
                .returning();
            if (!run) {
                await tx.update(jobs).set({ leaseToken: null, leaseUntil: null }).where(eq(jobs.id, job.id));
                return null;
            }
            return { job, run, token };
        });
    }
    async pulse(c: Claim, now = new Date()) {
        return (
            (
                await this.db
                    .update(jobs)
                    .set({ leaseUntil: lease(now) })
                    .where(locked(c, now))
                    .returning({ id: jobs.id })
            ).length === 1
        );
    }
    async markSending(c: Claim, now = new Date()) {
        return this.db.transaction(async tx => {
            const [job] = await tx.select({ id: jobs.id }).from(jobs).where(locked(c, now)).for('update');
            if (!job) unavailable();
            const [sent] = await tx
                .update(runs)
                .set({ state: 'sending' })
                .where(and(eq(runs.id, c.run.id), eq(runs.state, 'running')))
                .returning();
            if (!sent) unavailable();
        });
    }
    async finish(c: Claim, result: Outcome, now = new Date()) {
        return this.db.transaction(async tx => {
            const [job] = await tx.select().from(jobs).where(locked(c, now)).for('update');
            if (!job) unavailable();
            let batchId = result.batchId;
            if (result.content) {
                if (job.plan.kind !== 'refresh' || result.state !== 'accepted' || job.plan.revision !== result.revision) unavailable();
                const key = { organizationId: job.organizationId, documentId: job.documentId, revision: job.plan.revision };
                const [doc] = await tx
                    .select({ id: documents.id })
                    .from(documents)
                    .where(
                        and(eq(documents.id, key.documentId), eq(documents.organizationId, key.organizationId), eq(documents.revision, key.revision), isNull(documents.archivedAt)),
                    )
                    .for('share');
                if (!doc) unavailable();
                if (job.serviceId) {
                    const [valid] = await tx
                        .select({ id: accounts.id })
                        .from(accounts)
                        .where(and(eq(accounts.id, job.serviceId), isNull(accounts.disabledAt)))
                        .for('share');
                    if (!valid) unavailable();
                }
                batchId = c.run.id;
                await tx.insert(batches).values({ ...key, id: batchId, content: result.content, capturedAt: now });
                await pruneBatches(tx, key);
            }
            await tx
                .update(runs)
                .set({ finishedAt: now, state: result.state, reason: result.reason ?? null, batchId, revision: result.revision })
                .where(eq(runs.id, c.run.id));
            await tx
                .update(jobs)
                .set({
                    state: result.pause ? 'paused' : 'active',
                    reason: result.reason ?? null,
                    leaseToken: null,
                    leaseUntil: null,
                    updatedAt: now,
                    // Retain only bounded encrypted inbox text. Attachments are rendered on demand
                    // from the approved snapshot after checking the recipient's current rights.
                    ...(result.state === 'accepted' && result.sealedText && job.plan.kind === 'delivery' && job.plan.channel === 'inbox'
                        ? { plan: { ...job.plan, inbox: [{ runId: c.run.id, sealedText: result.sealedText }, ...(job.plan.inbox ?? [])].slice(0, 10) } }
                        : {}),
                    ...(result.state === 'accepted' ? { lastSuccess: now, lastBatch: batchId } : {}),
                })
                .where(eq(jobs.id, job.id));
            const expired = await tx.select({ id: runs.id }).from(runs).where(eq(runs.jobId, job.id)).orderBy(desc(runs.startedAt)).offset(100);
            if (expired.length)
                await tx.delete(runs).where(
                    inArray(
                        runs.id,
                        expired.map(r => r.id),
                    ),
                );
        });
    }
}

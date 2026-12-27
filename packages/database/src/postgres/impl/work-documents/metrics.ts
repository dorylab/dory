import { createHash, randomUUID } from 'node:crypto';
import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ReportMetrics } from '@dory/shared/types/report-metrics';
import { and, eq, gte, inArray, isNull, lte, sql, type SQLWrapper } from 'drizzle-orm';

import { actionAudit as events } from '../../schemas/audit';
import { chatSessions as chats } from '../../schemas/chat';
import { reportJobs as jobs, reportJobRuns as runs } from '../../schemas/report-automation';
import { workDocuments as docs, workDocumentVersions as versions } from '../../schemas/work-documents';
import { historyOwner } from '../organization/history-access';

type Owner = { organizationId: string; userId: string };
type Report = Owner & { documentId: string };
type Queue = Owner & { sessionId: string; messageId: string };
const labels = {
    created: 'report.metric.created',
    opened: 'report.metric.opened',
    saved: 'report.metric.saved',
    failed: 'report.metric.saveFailed',
    conflict: 'report.metric.conflict',
    filtered: 'report.metric.filtered',
    filterFailed: 'report.metric.filterFailed',
    mismatch: 'report.metric.filterMismatch',
    queued: 'work.metric.accepted',
} as const;
type Event = keyof typeof labels;
const source = 'work-local-v1';
const digest = (id: string) => createHash('sha256').update(id).digest('hex');
const hashColumn = (column: SQLWrapper) => sql<string>`encode(sha256(convert_to(${column},'UTF8')),'hex')`;
const countIf = (expression: SQLWrapper) => sql<number>`(count(*) filter (where ${expression}))::int`;

/** These observations stay in the application database. Never accept a payload or serialize arguments/errors. */
export class ReportMetricsRepository {
    constructor(private db: PostgresDBClient) {}

    async record(event: Exclude<Event, 'queued'>, target: Report): Promise<void> {
        await this.append(event, target, target.documentId);
    }
    async accepted(target: Queue): Promise<void> {
        await this.append('queued', target, target.sessionId, target.messageId);
    }
    private async append(event: Event, owner: Owner, id: string, messageId?: string): Promise<void> {
        try {
            if (!Object.hasOwn(labels, event) || !id) return;
            const { organizationId, userId } = owner;
            const stable = event === 'created' || event === 'opened';
            const failed = event === 'failed' || event === 'conflict' || event === 'filterFailed';
            await this.db
                .insert(events)
                .values({
                    id: stable ? source + ':' + digest(JSON.stringify([organizationId, userId, event, id])) : randomUUID(),
                    organizationId,
                    userId,
                    source,
                    actionRunId: messageId ? digest(JSON.stringify([id, messageId])) : randomUUID(),
                    actionId: labels[event],
                    actionVersion: 1,
                    status: failed ? 'failed' : 'success',
                    risk: 'read',
                    actorType: 'user',
                    projection: 'local',
                    inputHash: digest(id),
                    durationMs: 0,
                })
                .onConflictDoNothing();
        } catch {
            // Optional observations must not fail a committed save, a queue dispatch, or a read.
        }
    }

    async observeSave<T>(target: Report, save: () => Promise<T>): Promise<T> {
        try {
            const result = await save();
            await this.record('saved', target);
            return result;
        } catch (error) {
            await this.record(error instanceof DatabaseError && error.code === 409 ? 'conflict' : 'failed', target);
            throw error;
        }
    }

    async summary(owner: Owner, includeWork: boolean, until = new Date()): Promise<ReportMetrics> {
        const since = new Date(+until - 30 * 86_400_000);
        const { organizationId, userId } = owner;
        const visible = and(eq(docs.organizationId, organizationId), historyOwner(docs, userId));
        const observed = and(
            eq(events.organizationId, organizationId),
            eq(events.userId, userId),
            eq(events.source, source),
            gte(events.createdAt, since),
            lte(events.createdAt, until),
        );
        // Restrict by today's source history as well as owner. The API only receives counts and elapsed time.
        const reportEvents = this.db
            .select({
                key: events.inputHash,
                event: events.actionId,
            })
            .from(events)
            .innerJoin(docs, and(visible, eq(events.inputHash, hashColumn(docs.id))))
            .where(
                and(
                    observed,
                    inArray(
                        events.actionId,
                        Object.values(labels).filter(label => label !== labels.queued),
                    ),
                    sql`exists(select 1 from ${versions} where ${versions.documentId}=${docs.id})`,
                ),
            )
            .as('report_events');
        const byDocument = this.db
            .select({
                created: sql<boolean>`bool_or(${reportEvents.event} = ${labels.created})`.as('created'),
                opened: sql<boolean>`bool_or(${reportEvents.event} = ${labels.opened})`.as('opened'),
                saved: countIf(eq(reportEvents.event, labels.saved)).as('saved'),
                failed: countIf(eq(reportEvents.event, labels.failed)).as('failed'),
                conflicts: countIf(eq(reportEvents.event, labels.conflict)).as('conflicts'),
                filtered: countIf(eq(reportEvents.event, labels.filtered)).as('filtered'),
                filterFailed: countIf(eq(reportEvents.event, labels.filterFailed)).as('filter_failed'),
                mismatches: countIf(eq(reportEvents.event, labels.mismatch)).as('mismatches'),
            })
            .from(reportEvents)
            .groupBy(reportEvents.key)
            .as('observations');
        const total = (column: SQLWrapper) => sql<number>`coalesce(sum(${column}),0)::int`;
        const [report] = await this.db
            .select({
                created: countIf(byDocument.created),
                reopened: countIf(sql`${byDocument.created} and ${byDocument.opened}`),
                saved: total(byDocument.saved),
                failed: total(byDocument.failed),
                conflicts: total(byDocument.conflicts),
                filtered: total(byDocument.filtered),
                filterFailed: total(byDocument.filterFailed),
                mismatches: total(byDocument.mismatches),
            })
            .from(byDocument);

        let queue: ReportMetrics['queue'] = null;
        if (includeWork) {
            const items = this.db
                .select({ count: sql<number>`count(*)::int`.as('admissions') })
                .from(events)
                .innerJoin(
                    chats,
                    and(
                        eq(chats.organizationId, organizationId),
                        historyOwner(chats, userId),
                        eq(chats.type, 'global'),
                        isNull(chats.archivedAt),
                        eq(events.inputHash, hashColumn(chats.id)),
                    ),
                )
                .where(and(observed, eq(events.actionId, labels.queued)))
                .groupBy(events.actionRunId)
                .as('queue_items');
            [queue] = await this.db.select({ items: sql<number>`count(*)::int`, repeated: countIf(sql`${items.count}>1`) }).from(items);
        }

        const refresh = sql`${jobs.plan}->>'kind'='refresh' and ${runs.state}='accepted' and ${runs.finishedAt} is not null`;
        const delivery = sql`${jobs.plan}->>'kind'='delivery'`;
        const elapsed = sql`extract(epoch from (${runs.finishedAt} - ${runs.scheduledAt}))`;
        const [timing] = await this.db
            .select({
                runs: countIf(refresh),
                meanSeconds: sql<number | null>`round(avg(${elapsed}) filter(where ${refresh}))::int`,
                maxSeconds: sql<number | null>`round(max(${elapsed}) filter(where ${refresh}))::int`,
                attempts: countIf(sql`${delivery} and ${runs.state} in ('accepted','failed','unknown')`),
                failed: countIf(sql`${delivery} and ${runs.state}='failed'`),
                unknown: countIf(sql`${delivery} and ${runs.state}='unknown'`),
            })
            .from(jobs)
            .innerJoin(runs, eq(runs.jobId, jobs.id))
            .innerJoin(docs, and(visible, eq(jobs.documentId, docs.id)))
            .where(and(eq(jobs.organizationId, organizationId), eq(jobs.userId, userId), gte(runs.startedAt, since), lte(runs.startedAt, until)));
        return {
            since: since.toISOString(),
            until: until.toISOString(),
            reports: { created: report.created, reopened: report.reopened },
            saves: { attempts: report.saved + report.failed + report.conflicts, failed: report.failed, conflicts: report.conflicts },
            filters: { attempts: report.filtered + report.filterFailed + report.mismatches, failed: report.filterFailed, mismatches: report.mismatches },
            queue,
            refresh: { runs: timing.runs, meanSeconds: timing.meanSeconds, maxSeconds: timing.maxSeconds },
            delivery: { attempts: timing.attempts, failed: timing.failed, unknown: timing.unknown },
        };
    }
}

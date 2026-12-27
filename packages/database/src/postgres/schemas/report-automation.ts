import type { ReportCadence, ReportPlan, ReportBinding, ReportAttemptReason, ReportAttemptState, ReportTaskState } from '@dory/shared/types/report-automation';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { workDocuments } from './work-documents';

const instant = (name: string) => timestamp(name, { withTimezone: true });
export const reportServiceAccounts = pgTable('report_service_accounts', {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    name: text('name').notNull(),
    documentId: text('document_id')
        .notNull()
        .references(() => workDocuments.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    bindings: jsonb('bindings').$type<ReportBinding[]>().notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: instant('created_at').defaultNow().notNull(),
    disabledAt: instant('disabled_at'),
    disabledBy: text('disabled_by'),
});
export const reportJobs = pgTable(
    'report_jobs',
    {
        id: text('id').primaryKey(),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        documentId: text('document_id')
            .notNull()
            .references(() => workDocuments.id, { onDelete: 'cascade' }),
        name: text('name').notNull(),
        serviceId: text('service_id').references(() => reportServiceAccounts.id, { onDelete: 'cascade' }),
        plan: jsonb('plan').$type<ReportPlan>().notNull(),
        cadence: jsonb('cadence').$type<ReportCadence>().notNull(),
        state: text('state').$type<ReportTaskState>().default('active').notNull(),
        nextAt: instant('next_at').notNull(),
        lastSuccess: instant('last_success'),
        lastBatch: text('last_batch'),
        runNow: instant('run_now'),
        leaseUntil: instant('lease_until'),
        leaseToken: text('lease_token'),
        reason: text('reason').$type<ReportAttemptReason>(),
        changedBy: text('changed_by').notNull(),
        updatedAt: instant('updated_at').defaultNow().notNull(),
        createdAt: instant('created_at').defaultNow().notNull(),
    },
    t => [index('report_jobs_due').on(t.state, t.nextAt), index('report_jobs_owner').on(t.organizationId, t.userId)],
);
export const reportJobRuns = pgTable(
    'report_job_runs',
    {
        id: text('id').primaryKey(),
        jobId: text('job_id')
            .notNull()
            .references(() => reportJobs.id, { onDelete: 'cascade' }),
        scheduledAt: instant('scheduled_at').notNull(),
        actorId: text('actor_id').notNull(),
        changedBy: text('changed_by').notNull(),
        state: text('state').$type<ReportAttemptState>().notNull(),
        reason: text('reason').$type<ReportAttemptReason>(),
        startedAt: instant('started_at').notNull(),
        finishedAt: instant('finished_at'),
        readAt: instant('read_at'),
        batchId: text('batch_id'),
        revision: integer('revision'),
    },
    t => [uniqueIndex('report_job_occurrence').on(t.jobId, t.scheduledAt)],
);
export const reportBatches = pgTable(
    'report_batches',
    {
        id: text('id').primaryKey(),
        organizationId: text('organization_id').notNull(),
        documentId: text('document_id')
            .notNull()
            .references(() => workDocuments.id, { onDelete: 'cascade' }),
        revision: integer('revision').notNull(),
        content: jsonb('content').$type<WorkDocumentContent>().notNull(),
        capturedAt: instant('captured_at').defaultNow().notNull(),
    },
    t => [index('report_batches_latest').on(t.documentId, t.revision, t.capturedAt)],
);

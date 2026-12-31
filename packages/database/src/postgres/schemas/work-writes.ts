import type { RejectedWriteSummary, WorkActionApproval, WorkActionResult, WorkWriteMode, WorkWriteBatchStatus, WorkWriteStep } from '@dory/shared/types/work-write';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { boolean, jsonb, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core';
import { chatSessions } from './chat';
import { works } from './works';

// Workspace actions (e.g. creating the first connection) need no pre-existing SQL target.
export const workActionApprovals = pgTable(
    'work_action_approvals',
    {
        id: text('id').primaryKey(),
        sessionId: text('session_id')
            .notNull()
            .references(() => chatSessions.id, { onDelete: 'cascade' }),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        workId: text('work_id')
            .notNull()
            .references(() => works.workId, { onDelete: 'cascade' }),
        requestId: text('request_id').notNull(),
        actionId: text('action_id').notNull(),
        fingerprint: text('fingerprint').notNull(),
        encryptedInput: text('encrypted_input'),
        approvalOnly: boolean('approval_only').notNull().default(false),
        status: text('status').$type<WorkWriteBatchStatus>().notNull(),
        result: jsonb('result').$type<WorkActionResult>(),
        reason: text('reason').$type<NonNullable<WorkActionApproval['reason']>>(),
        updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    },
    t => [unique().on(t.sessionId, t.requestId, t.actionId, t.fingerprint)],
);

export const workWritePolicies = pgTable('work_write_policies', {
    organizationId: text('organization_id').primaryKey(),
    writable: boolean('writable').notNull().default(false),
    allowFull: boolean('allow_full').notNull().default(false),
    revision: text('revision').notNull(),
});

export const workWriteSessions = pgTable('work_write_sessions', {
    sessionId: text('session_id')
        .primaryKey()
        .references(() => chatSessions.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').notNull(),
    userId: text('user_id').notNull(),
    mode: text('mode').$type<WorkWriteMode>().notNull(),
    revision: text('revision').notNull(),
    policyRevision: text('policy_revision').notNull(),
    targets: jsonb('targets').$type<string[]>().notNull(),
    scope: jsonb('scope').$type<AnalysisScope>(),
    requestId: text('request_id'),
    approvalOnlyRequestId: text('approval_only_request_id'),
    expanded: boolean('expanded').notNull().default(false),
});

export const workWriteBatches = pgTable(
    'work_write_batches',
    {
        id: text('id').primaryKey(),
        sessionId: text('session_id')
            .notNull()
            .references(() => workWriteSessions.sessionId, { onDelete: 'cascade' }),
        requestId: text('request_id').notNull(),
        messageId: text('message_id').notNull(),
        workId: text('work_id').notNull(),
        revision: text('revision').notNull(),
        target: text('target').notNull(),
        connectionId: text('connection_id').notNull(),
        connection: text('connection').notNull(),
        database: text('database_name').notNull(),
        steps: jsonb('steps').$type<WorkWriteStep[]>().notNull(),
        rejectedSummary: jsonb('rejected_summary').$type<RejectedWriteSummary>(),
        approvalOnly: boolean('approval_only').notNull().default(false),
        status: text('status').$type<WorkWriteBatchStatus>().notNull(),
        updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    },
    t => [unique().on(t.sessionId, t.messageId, t.connectionId, t.database)],
);

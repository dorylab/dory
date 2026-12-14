import { newEntityId } from '@dory/shared/id';
import type { AnalysisScope, WorkDocumentContent, WorkEvidence } from '@dory/shared/types/work-document';
import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

export const workDocuments = pgTable(
    'work_documents',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => `doc_${newEntityId()}`),
        sourceHistory: text('source_history').array().notNull().default([]),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        creationKey: text('creation_key').notNull(),
        chatId: text('chat_id'),
        title: text('title').notNull(),
        scope: jsonb('scope').$type<AnalysisScope>().notNull(),
        content: jsonb('content').$type<WorkDocumentContent>().notNull(),
        revision: integer('revision').notNull().default(1),
        status: text('status').$type<'draft' | 'ready'>().notNull().default('draft'),
        archivedAt: timestamp('archived_at', { withTimezone: true }),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    },
    table => [
        uniqueIndex('work_documents_creation_key').on(table.organizationId, table.userId, table.creationKey),
        index('work_documents_owner_updated').on(table.organizationId, table.userId, table.updatedAt),
    ],
);
export const workDocumentVersions = pgTable(
    'work_document_versions',
    {
        documentId: text('document_id')
            .notNull()
            .references(() => workDocuments.id, { onDelete: 'cascade' }),
        revision: integer('revision').notNull(),
        title: text('title').notNull(),
        content: jsonb('content').$type<WorkDocumentContent>().notNull(),
        scope: jsonb('scope').$type<AnalysisScope>().notNull(),
        status: text('status').$type<'draft' | 'ready'>().notNull(),
        requestKey: text('request_key'),
        sourceChatId: text('source_chat_id'),
        source: text('source').$type<'user' | 'agent' | 'restore' | 'workspace' | 'baseline'>().notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    table => [primaryKey({ columns: [table.documentId, table.revision] }), uniqueIndex('work_document_versions_request').on(table.documentId, table.requestKey)],
);

export const reportSnapshots = pgTable(
    'report_snapshots',
    {
        id: text('id').primaryKey(),
        documentId: text('document_id')
            .notNull()
            .references(() => workDocuments.id, { onDelete: 'cascade' }),
        evidence: jsonb('evidence').$type<WorkEvidence>().notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    table => [index('report_snapshots_document').on(table.documentId)],
);
export const reportAgentDrafts = pgTable(
    'report_agent_drafts',
    {
        documentId: text('document_id')
            .notNull()
            .references(() => workDocuments.id, { onDelete: 'cascade' }),
        requestId: text('request_id').notNull(),
        completedRevision: integer('completed_revision'),
        baseRevision: integer('base_revision').notNull(),
        revision: integer('revision').notNull(),
        title: text('title').notNull(),
        content: jsonb('content').$type<WorkDocumentContent>().notNull(),
        scope: jsonb('scope').$type<AnalysisScope>().notNull(),
        status: text('status').$type<'draft' | 'ready'>().notNull(),
        sourceChatId: text('source_chat_id'),
    },
    table => [primaryKey({ columns: [table.documentId, table.requestId] })],
);

/** Personal editing state; saving here never changes an immutable report version. */
export const reportWorkingDrafts = pgTable(
    'report_working_drafts',
    {
        id: text('id')
            .notNull()
            .$defaultFn(() => `draft_${newEntityId()}`),
        documentId: text('document_id')
            .notNull()
            .references(() => workDocuments.id, { onDelete: 'cascade' }),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        baseRevision: integer('base_revision').notNull(),
        expectedReportRevision: integer('expected_report_revision').notNull(),
        revision: integer('revision').notNull().default(1),
        state: jsonb('state').$type<import('@dory/shared/types/report-workspace').ReportWorkingState>().notNull(),
        results: jsonb('results').$type<import('@dory/shared/types/report-workspace').ReportWorkingDraft['results']>().notNull().default({}),
        updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    },
    table => [primaryKey({ columns: [table.documentId, table.userId, table.baseRevision] }), uniqueIndex('report_working_drafts_id').on(table.id)],
);

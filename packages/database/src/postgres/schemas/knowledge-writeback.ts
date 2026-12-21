import { newEntityId } from '@dory/shared/id';
import type { KnowledgeProposalDraft } from '@dory/shared/types/knowledge-proposal';
import type { SqlHandoffEvidence } from '@dory/shared/types/sql-handoff';
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

import { chatMessages, chatSessions } from './chat';
import { knowledgeSources } from './knowledge';

export const sqlHandoffs = pgTable(
    'sql_handoffs',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        chatId: text('chat_id')
            .notNull()
            .references(() => chatSessions.id, { onDelete: 'cascade' }),
        projectId: text('project_id'),
        evidence: jsonb('evidence').$type<SqlHandoffEvidence>().notNull(),
        expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
        messageId: text('message_id').references(() => chatMessages.id, { onDelete: 'cascade' }),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    t => [
        uniqueIndex('sql_handoffs_message').on(t.messageId),
        index('sql_handoffs_chat').on(t.chatId),
        index('sql_handoffs_expiry')
            .on(t.expiresAt)
            .where(sql`${t.messageId} is null`),
    ],
);

export type ProposalTaskStatus = 'waiting' | 'queued' | 'running' | 'ready' | 'skipped' | 'failed';

export const knowledgeProposalTasks = pgTable(
    'knowledge_proposal_tasks',
    {
        id: text('id')
            .primaryKey()
            .references(() => sqlHandoffs.id, { onDelete: 'cascade' }),
        context: jsonb('context').$type<Record<string, unknown>>().notNull(),
        status: text('status').$type<ProposalTaskStatus>().notNull().default('waiting'),
        leaseToken: text('lease_token'),
        leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
        error: text('error'),
        attempts: integer('attempts').notNull().default(0),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .defaultNow()
            .$onUpdateFn(() => new Date()),
    },
    t => [
        index('knowledge_proposal_queue').on(t.status, t.leaseExpiresAt, t.createdAt),
        check('knowledge_proposal_task_status', sql`${t.status} in ('waiting','queued','running','ready','skipped','failed')`),
    ],
);

export const knowledgeProposals = pgTable(
    'knowledge_proposals',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        handoffId: text('handoff_id')
            .notNull()
            .references(() => knowledgeProposalTasks.id, { onDelete: 'cascade' }),
        position: integer('position').notNull(),
        status: text('status').$type<'pending' | 'dismissed' | 'saved'>().notNull().default('pending'),
        payload: jsonb('payload').$type<KnowledgeProposalDraft>().notNull(),
        knowledgeModelId: text('knowledge_model_id'),
        sourceId: text('source_id'),
        sourceVersion: integer('source_version'),
    },
    t => [uniqueIndex('knowledge_proposals_position').on(t.handoffId, t.position), check('knowledge_proposal_status', sql`${t.status} in ('pending','dismissed','saved')`)],
);

export type KnowledgeSqlExample = {
    sql: string;
    connectionId: string;
    database?: string | null;
    dialect?: string | null;
    snapshotSources?: { table: string; version: number }[];
};
export type KnowledgeVersionOrigin = 'baseline' | 'created' | 'manual' | 'generated' | 'proposal' | 'renamed' | 'restore';

// A version records the reviewed text. Neither a later edit to a shared query nor
// removal of the original chat can change the saved knowledge.
export const knowledgeSourceVersions = pgTable(
    'knowledge_source_versions',
    {
        sourceId: text('source_id')
            .notNull()
            .references(() => knowledgeSources.id, { onDelete: 'cascade' }),
        revision: integer('revision').notNull(),
        organizationId: text('organization_id').notNull(),
        knowledgeModelId: text('knowledge_model_id').notNull(),
        fileName: text('file_name').notNull(),
        connectionId: text('connection_id'),
        contentText: text('content_text').notNull(),
        sqlExample: jsonb('sql_example').$type<KnowledgeSqlExample>(),
        origin: text('origin').$type<KnowledgeVersionOrigin>().notNull(),
        reason: text('reason'),
        proposalId: text('proposal_id'),
        restoredFrom: integer('restored_from'),
        requestId: text('request_id'),
        fingerprint: text('fingerprint'),
        createdBy: text('created_by'),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    t => [
        primaryKey({ columns: [t.sourceId, t.revision] }),
        uniqueIndex('knowledge_version_request')
            .on(t.organizationId, t.createdBy, t.requestId)
            .where(sql`${t.requestId} is not null`),
        check('knowledge_version_revision', sql`${t.revision} > 0`),
    ],
);

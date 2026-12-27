import { pgTable, text, timestamp, jsonb, integer, index, uniqueIndex, unique, check, foreignKey } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

import { newEntityId } from '@dory/shared/id';
import { workProjects } from './work-projects';

export const chatSessions = pgTable(
    'chat_sessions',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),

        sourceHistory: text('source_history').array().notNull().default([]),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),

        // 'copilot' | 'global' | 'task'(future)
        type: text('type').notNull().default('copilot'),
        projectId: text('project_id'),

        // copilot required: bind SQL tab
        tabId: text('tab_id'),

        // Store one connection at session level
        connectionId: text('connection_id'),

        // Low-frequency context (default scope)
        activeDatabase: text('active_database'),
        activeSchema: text('active_schema'),

        title: text('title'),

        settings: jsonb('settings').$type<Record<string, unknown> | null>(),
        metadata: jsonb('metadata').$type<Record<string, unknown> | null>(),

        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),

        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .$onUpdateFn(() => new Date()),

        archivedAt: timestamp('archived_at', { withTimezone: true }),
        pinnedAt: timestamp('pinned_at', { withTimezone: true }),

        lastMessageAt: timestamp('last_message_at', { withTimezone: true }),
    },
    t => [
        // Composite unique: enforce organization consistency for messages/state (app-level)
        unique('uq_chat_sessions_id_organization').on(t.id, t.organizationId),
        foreignKey({
            name: 'chat_sessions_work_project',
            columns: [t.organizationId, t.userId, t.projectId],
            foreignColumns: [workProjects.organizationId, workProjects.userId, workProjects.id],
        }),
        check('chat_sessions_global_project', sql`${t.projectId} IS NULL OR ${t.type} = 'global'`),
        index('chat_sessions_project')
            .on(t.organizationId, t.userId, t.projectId)
            .where(sql`${t.projectId} IS NOT NULL`),

        // Type constraint: copilot must have tabId; non-copilot must not
        check('ck_chat_sessions_type_tab', sql`((${t.type} = 'copilot' AND ${t.tabId} IS NOT NULL) OR (${t.type} <> 'copilot' AND ${t.tabId} IS NULL))`),

        // List index (active sessions)
        index('idx_chat_sessions_list').on(t.organizationId, t.userId, t.archivedAt, t.lastMessageAt),
        index('idx_chat_sessions_organization_user_type').on(t.organizationId, t.userId, t.type),

        // Common filters: by connection / db
        index('idx_chat_sessions_organization_conn').on(t.organizationId, t.connectionId),
        index('idx_chat_sessions_organization_db').on(t.organizationId, t.activeDatabase),

        // Tab -> session uniqueness (copilot), partial unique
        uniqueIndex('uidx_chat_sessions_copilot_tab')
            .on(t.organizationId, t.userId, t.tabId)
            .where(sql`${t.type} = 'copilot'`),
    ],
);

/**
 * chat_messages (v2 mature) - no FKs
 */
export const chatMessages = pgTable(
    'chat_messages',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),

        organizationId: text('organization_id').notNull(),
        sessionId: text('session_id').notNull(),

        // Sender (user messages filled; assistant/tool can be null)
        userId: text('user_id'),

        // Optional: record which connection produced the message (for audit)
        connectionId: text('connection_id'),

        // 'system' | 'user' | 'assistant' | 'tool'
        role: text('role').notNull(),

        parts: jsonb('parts').notNull(),
        metadata: jsonb('metadata').$type<Record<string, unknown> | null>(),

        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    t => [
        // Fetch messages by time/insert order
        index('idx_chat_messages_session_time').on(t.organizationId, t.sessionId, t.createdAt),
        index('idx_chat_messages_session_id').on(t.organizationId, t.sessionId, t.id),

        // Audit/troubleshoot by connection
        index('idx_chat_messages_organization_conn_time').on(t.organizationId, t.connectionId, t.createdAt),
    ],
);

/**
 * chat_session_state (v2 mature) - no FKs
 */
export const chatSessionState = pgTable(
    'chat_session_state',
    {
        sessionId: text('session_id').primaryKey(),
        organizationId: text('organization_id').notNull(),

        // Redundant with session but speeds up queries
        connectionId: text('connection_id'),

        activeTabId: text('active_tab_id'),
        activeDatabase: text('active_database'),
        activeSchema: text('active_schema'),

        editorContext: jsonb('editor_context').$type<{
            sqlText?: string;
            selectionText?: string;
            cursorOffset?: number;
            mentionedTables?: string[];
        } | null>(),

        lastRunSummary: jsonb('last_run_summary').$type<{
            queryRunId?: string;
            resultId?: string;
            ok?: boolean;
            error?: string;
            columns?: string[];
            sampleRows?: unknown[];
            rowCount?: number;
            elapsedMs?: number;
        } | null>(),

        stableContext: jsonb('stable_context').$type<Record<string, unknown> | null>(),

        revision: integer('revision').notNull().default(0),

        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .$onUpdateFn(() => new Date()),
    },
    t => [
        index('idx_chat_state_organization_conn').on(t.organizationId, t.connectionId),
        index('idx_chat_state_organization_tab').on(t.organizationId, t.activeTabId),
        index('idx_chat_state_organization_updated').on(t.organizationId, t.updatedAt),
    ],
);

import { primaryKey, boolean, integer, jsonb, pgTable, text, timestamp, uniqueIndex, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { WorkQueueDraft, WorkBranchSource, WorkTurnStatus } from '@dory/shared/types/work-turn';
import { chatSessions } from './chat';

export const workTurns = pgTable(
    'work_turns',
    {
        requestId: text('request_id').primaryKey(),
        sessionId: text('session_id')
            .notNull()
            .references(() => chatSessions.id, { onDelete: 'cascade' }),
        messageId: text('message_id').notNull(),
        ordinal: integer('ordinal').notNull(),
        status: text('status').$type<WorkTurnStatus>().notNull(),
        responseId: text('response_id'),
        origin: jsonb('origin').$type<WorkBranchSource>(),
        steerable: boolean('steerable').notNull().default(false),
        steerId: text('steer_id'),
        steerText: text('steer_text'),
        steerApplied: boolean('steer_applied').notNull().default(false),
        updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    t => [
        uniqueIndex('work_turns_identity').on(t.sessionId, t.messageId),
        uniqueIndex('work_turns_order').on(t.sessionId, t.ordinal),
        uniqueIndex('work_turns_active')
            .on(t.sessionId)
            .where(sql`${t.status} in ('running','unknown')`),
        uniqueIndex('work_turns_redirect')
            .on(t.sessionId, t.steerId)
            .where(sql`${t.steerId} is not null`),
        check('work_turns_status', sql`${t.status} in ('running','clarification','approval','completed','partial','failed','stopped','unknown')`),
    ],
);

export const workTurnQueue = pgTable(
    'work_turn_queue',
    {
        sessionId: text('session_id')
            .notNull()
            .references(() => chatSessions.id, { onDelete: 'cascade' }),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        revision: integer('revision').notNull().default(0),
        drafts: jsonb('drafts').$type<WorkQueueDraft[]>().notNull().default([]),
        updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    },
    t => [
        primaryKey({ name: 'work_turn_queue_pk', columns: [t.sessionId, t.organizationId, t.userId] }),
        check('work_turn_queue_items', sql`jsonb_typeof(${t.drafts}) = 'array' AND jsonb_array_length(${t.drafts}) <= 100`),
    ],
);

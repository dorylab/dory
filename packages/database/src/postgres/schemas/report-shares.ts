import { newEntityId } from '@dory/shared/id';
import type { ReportGrantConfig, SharedEditingState, ReaderHistory, SharedWorkEntry } from '@dory/shared/types/report-grant';
import type { ReportLayout } from '@dory/shared/types/work-document';
import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

import { chatSessions } from './chat';
import { organizationMembers } from './organizations/organization-members';
import { workDocumentVersions } from './work-documents';

export const reportShares = pgTable(
    'report_shares',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        documentId: text('document_id').notNull(),
        revision: integer('revision').notNull(),
        version: integer('version').notNull(),
        layout: text('layout').$type<ReportLayout>().notNull(),
        kind: text('kind').$type<'member' | 'organization' | 'link' | 'embed'>().notNull(),
        memberId: text('member_id').references(() => organizationMembers.id, { onDelete: 'cascade' }),
        origin: text('origin'),
        tokenHash: text('token_hash').unique().notNull(),
        grantConfig: jsonb('grant_config').$type<ReportGrantConfig>().notNull().default({}),
        grantRevision: integer('grant_revision').notNull().default(1),
        encryptedToken: text('encrypted_token'),
        passwordHash: text('password_hash'),
        attempts: integer('attempts').notNull().default(0),
        attemptWindow: timestamp('attempt_window', { withTimezone: true }),
        title: text('title').notNull(),
        html: text('html').notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
        revokedAt: timestamp('revoked_at', { withTimezone: true }),
    },
    table => [
        foreignKey({
            name: 'report_shares_version',
            columns: [table.documentId, table.revision],
            foreignColumns: [workDocumentVersions.documentId, workDocumentVersions.revision],
        }).onDelete('cascade'),
        index('report_shares_document').on(table.documentId, table.createdAt),
        index('report_shares_inbox').on(table.organizationId, table.memberId, table.expiresAt),
        check(
            'report_shares_target',
            sql`(kind='member' and member_id is not null and origin is null)
            or (kind in ('organization','link') and member_id is null and origin is null)
            or (kind='embed' and member_id is null and origin is not null)`,
        ),
        check('report_shares_password', sql`kind='link' or password_hash is null`),
    ],
);

export const workShares = pgTable(
    'work_shares',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        chatId: text('chat_id')
            .notNull()
            .references(() => chatSessions.id, { onDelete: 'cascade' }),
        memberId: text('member_id').references(() => organizationMembers.id, { onDelete: 'cascade' }),
        title: text('title').notNull(),
        entries: jsonb('entries').$type<SharedWorkEntry[]>().notNull(),
        ask: boolean('ask').notNull().default(false),
        expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    table => [index('work_shares_inbox').on(table.organizationId, table.memberId, table.expiresAt)],
);

export const reportShareEvents = pgTable(
    'report_share_events',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        shareId: text('share_id')
            .notNull()
            .references(() => reportShares.id, { onDelete: 'cascade' }),
        actorId: text('actor_id'),
        operation: text('operation').notNull(),
        baseRevision: integer('base_revision'),
        savedRevision: integer('saved_revision'),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    },
    table => [index('report_share_events_grant').on(table.shareId, table.createdAt)],
);

export const shareReaderStates = pgTable(
    'share_reader_states',
    {
        shareId: text('share_id').notNull(),
        userId: text('user_id').notNull(),
        draft: jsonb('draft').$type<SharedEditingState>(),
        questions: jsonb('questions').$type<ReaderHistory>().notNull().default([]),
    },
    table => [primaryKey({ columns: [table.shareId, table.userId] })],
);

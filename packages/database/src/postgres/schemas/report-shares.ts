import { newEntityId } from '@dory/shared/id';
import type { ReportGrantConfig, SharedEditingState, ReaderHistory, SharedWorkEntry } from '@dory/shared/types/report-grant';
import type { ReportShareSnapshotV1 } from '@dory/shared/types/report-snapshot';
import type { ReportLayout } from '@dory/shared/types/work-document';
import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

import { chatSessions } from './chat';
import { organizationMembers } from './organizations/organization-members';
import { workDocumentVersions } from './work-documents';

type SnapshotSource = 'web_snapshot' | 'desktop_snapshot';
const instant = (name: string) => timestamp(name, { withTimezone: true });

export const reportShares = pgTable(
    'report_shares',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        sourceKind: text('source_kind').$type<'document' | SnapshotSource>().notNull().default('document'),
        documentId: text('document_id'),
        snapshot: jsonb('snapshot').$type<ReportShareSnapshotV1>(),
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
        index('report_shares_author').on(table.organizationId, table.userId, table.createdAt),
        index('report_shares_expiry')
            .on(table.expiresAt)
            .where(sql`revoked_at is null`),
        check(
            'report_shares_source',
            sql`(source_kind='document' and document_id is not null and snapshot is null)
                or (((source_kind='web_snapshot' and document_id is not null) or (source_kind='desktop_snapshot' and document_id is null))
                    and kind in ('member','link')
                    and ((revoked_at is null and snapshot is not null and snapshot @> '{"schemaVersion":1}'::jsonb and html <> '')
                        or (revoked_at is not null and snapshot is null)))`,
        ),
        check(
            'report_shares_snapshot_grant',
            sql`source_kind='document' or revoked_at is not null or (
                grant_config @> '{"role":"viewer","actions":[]}'::jsonb
                and grant_config - 'role' - 'actions' - 'locale' = '{}'::jsonb
                and grant_config->'actions' <@ case kind when 'member' then '["ask","download"]'::jsonb else '["download"]'::jsonb end
            )`,
        ),
        check(
            'report_shares_target',
            sql`(kind='member' and member_id is not null and origin is null)
            or (kind in ('organization','link') and member_id is null and origin is null)
            or (kind='embed' and member_id is null and origin is not null)`,
        ),
        check('report_shares_password', sql`kind='link' or password_hash is null`),
    ],
);

// This ledger outlives both the grant and any source document. A DELETE may win a race with the first PUT.
export const reportShareOperations = pgTable(
    'report_share_operations',
    {
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        operationId: text('operation_id').notNull(),
        sourceKind: text('source_kind').$type<SnapshotSource>().notNull(),
        digest: text('digest'),
        shareId: text('share_id').unique(),
        expiresAt: instant('expires_at'),
        terminatedAt: instant('terminated_at'),
    },
    t => [
        primaryKey({ columns: [t.organizationId, t.userId, t.operationId] }),
        check('report_share_operations_source', sql`source_kind in ('web_snapshot','desktop_snapshot')`),
        check('report_share_operations_status', sql`terminated_at is not null or (share_id is not null and digest is not null and expires_at is not null)`),
    ],
);

// A sharing-specific token cannot be used as a workspace session. The token itself only leaves the issuer once.
export const reportShareDevices = pgTable(
    'report_share_devices',
    {
        id: text('id').primaryKey(),
        challenge: text('challenge').notNull(),
        expiresAt: instant('expires_at').notNull(),
        status: text('status').$type<'pending' | 'approved' | 'denied' | 'consumed'>().notNull().default('pending'),
        userId: text('user_id'),
        organizationId: text('organization_id'),
        tokenHash: text('token_hash').unique(),
        tokenExpiresAt: instant('token_expires_at'),
    },
    t => [
        foreignKey({
            name: 'report_share_devices_member',
            columns: [t.organizationId, t.userId],
            foreignColumns: [organizationMembers.organizationId, organizationMembers.userId],
        }).onDelete('cascade'),
        index('report_share_devices_expiry').on(sql`coalesce(${t.tokenExpiresAt},${t.expiresAt})`),
    ],
);

export const reportShareBindings = pgTable(
    'report_share_bindings',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        origin: text('origin').notNull(),
        remoteUserId: text('remote_user_id').notNull(),
        remoteOrganizationId: text('remote_organization_id').notNull(),
        label: text('label').notNull(),
        credentialEncrypted: text('credential_encrypted'),
        active: boolean('active').notNull().default(false),
    },
    t => [
        uniqueIndex('report_share_bindings_target').on(t.organizationId, t.userId, t.origin, t.remoteOrganizationId, t.remoteUserId),
        uniqueIndex('report_share_bindings_active')
            .on(t.organizationId, t.userId)
            .where(sql`active`),
        uniqueIndex('report_share_bindings_owner').on(t.organizationId, t.userId, t.id),
    ],
);

// No document FK: deleting a report must not destroy the only record of a remote grant.
export const reportShareUploads = pgTable(
    'report_share_uploads',
    {
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        operationId: text('operation_id').notNull(),
        documentId: text('document_id').notNull(),
        revision: integer('revision').notNull(),
        bindingId: text('binding_id').notNull(),
        digest: text('digest').notNull(),
        title: text('title').notNull(),
        kind: text('kind').$type<'member' | 'link'>().notNull(),
        expiresAt: instant('expires_at').notNull(),
        shareId: text('share_id'),
        state: text('state').$type<'uploading' | 'active' | 'revoking' | 'revoked'>().notNull().default('uploading'),
        attempts: integer('attempts').notNull().default(0),
        retryAt: instant('retry_at').notNull().defaultNow(),
        leaseId: text('lease_id'),
        leaseUntil: instant('lease_until'),
        error: text('error').$type<'RECONNECT' | 'UNCONFIRMED' | 'UNAVAILABLE'>(),
        createdAt: instant('created_at').notNull().defaultNow(),
    },
    t => [
        primaryKey({ columns: [t.organizationId, t.userId, t.operationId] }),
        foreignKey({
            name: 'report_share_uploads_owner',
            columns: [t.organizationId, t.userId, t.bindingId],
            foreignColumns: [reportShareBindings.organizationId, reportShareBindings.userId, reportShareBindings.id],
        }),
        index('report_share_uploads_document').on(t.documentId, t.revision),
        index('report_share_uploads_due')
            .on(t.retryAt)
            .where(sql`state = 'revoking'`),
        check('report_share_uploads_state', sql`state in ('uploading','active','revoking','revoked') and (state <> 'active' or share_id is not null)`),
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

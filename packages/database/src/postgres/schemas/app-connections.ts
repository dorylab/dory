import { sql } from 'drizzle-orm';
import { check, integer, jsonb, pgTable, primaryKey, text, index, unique } from 'drizzle-orm/pg-core';
import type { ViewState, AppViewConfig, RemoteLocation } from '@getdory/app-protocol';

import { connections } from './connections';
import { user } from './auth-schema';
import { organizations } from './organizations/organizations';
import { sourceAccessTags } from './source-access';

// Only opaque handles are persisted. A grant is replaced on transfer/revocation, so
// returning a directory to a previous tenant cannot reactivate stale connections.
export const appDirectories = pgTable('app_directories', {
    handle: text('handle').primaryKey(),
    label: text('label').notNull(),
    appId: text('app_id').notNull(),
    organizationId: text('organization_id').references(() => organizations.id, { onDelete: 'set null' }),
    grantId: text('grant_id').notNull(),
    version: integer('version').notNull(),
});

// Remote sources share the resource grant and its immutable opaque handle.
export const appRemoteSources = pgTable('app_remote_sources', {
    handle: text('handle')
        .primaryKey()
        .references(() => appDirectories.handle, { onDelete: 'cascade' }),
    credential: text('credential').notNull(),
});

export const appConnections = pgTable(
    'app_connections',
    {
        id: text('id').primaryKey(),
        organizationId: text('organization_id')
            .notNull()
            .references(() => organizations.id, { onDelete: 'cascade' }),
        appId: text('app_id').notNull(),
        appName: text('app_name').notNull(),
        driverId: text('driver_id').notNull(),
        name: text('name').notNull(),
        environment: text('environment'),
        tags: text('tags'),
        handle: text('handle').references(() => appDirectories.handle),
        // API v2 fields (including network settings) live exclusively in remoteSecret.
        remote: jsonb('remote').$type<RemoteLocation | { kind: 'fields' }>(),
        remoteSecret: text('remote_secret'),
        grantId: text('grant_id').notNull(),
        configVersion: integer('config_version').notNull(),
    },
    t => [
        index('app_connections_org').on(t.organizationId),
        check(
            'app_connections_binding',
            sql`(${t.handle} IS NOT NULL AND ${t.remote} IS NULL AND ${t.remoteSecret} IS NULL) OR (${t.handle} IS NULL AND ${t.remote} IS NOT NULL AND ${t.remoteSecret} IS NOT NULL)`,
        ),
    ],
);

export const appSourceTagAssignments = pgTable(
    'app_source_tag_assignments',
    {
        tagId: text('tag_id')
            .notNull()
            .references(() => sourceAccessTags.id, { onDelete: 'cascade' }),
        connectionId: text('connection_id')
            .notNull()
            .references(() => appConnections.id, { onDelete: 'cascade' }),
    },
    t => [primaryKey({ columns: [t.tagId, t.connectionId] })],
);

export const appViewStates = pgTable(
    'app_view_states',
    {
        connectionId: text('connection_id')
            .notNull()
            .references(() => appConnections.id, { onDelete: 'cascade' }),
        userId: text('user_id')
            .notNull()
            .references(() => user.id, { onDelete: 'cascade' }),
        viewId: text('view_id').notNull(),
        state: jsonb('state').$type<ViewState>().notNull(),
    },
    t => [primaryKey({ columns: [t.connectionId, t.userId, t.viewId] })],
);

// Device workspaces and users can exist only in the authenticated Desktop snapshot.
const appScope = () => ({
    organizationId: text('organization_id').notNull(),
    connectionId: text('connection_id')
        .notNull()
        .references(() => connections.id, { onDelete: 'cascade' }),
    appId: text('app_id').notNull(),
});
export const connectionAppViews = pgTable(
    'connection_app_views',
    {
        id: text('id').primaryKey(),
        ...appScope(),
        name: text('name').notNull(),
        config: jsonb('config').$type<AppViewConfig>().notNull(),
        version: integer('version').notNull(),
        createdBy: text('created_by').notNull(),
    },
    t => [unique('connection_app_views_name').on(t.organizationId, t.connectionId, t.appId, t.name)],
);
// Menu state uses the signed page key. Named views use their UUID, disjoint from page keys.
export const connectionAppViewStates = pgTable(
    'connection_app_view_states',
    {
        ...appScope(),
        userId: text('user_id').notNull(),
        viewId: text('view_id').notNull(),
        state: jsonb('state').$type<ViewState>().notNull(),
    },
    t => [primaryKey({ columns: [t.organizationId, t.connectionId, t.appId, t.userId, t.viewId] })],
);

import { integer, jsonb, pgTable, primaryKey, text, index } from 'drizzle-orm/pg-core';
import type { ViewState } from '@dory/app-protocol';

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
        handle: text('handle')
            .notNull()
            .references(() => appDirectories.handle),
        grantId: text('grant_id').notNull(),
        configVersion: integer('config_version').notNull(),
    },
    t => [index('app_connections_org').on(t.organizationId)],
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

import { jsonb, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { newEntityId } from '@dory/shared/id';
import type { SourcePolicy } from '@dory/shared/types/source-scope';
import { organizations } from './organizations/organizations';
import { connections } from './connections';

export const roleSourcePolicies = pgTable(
    'role_source_policies',
    {
        organizationId: text('organization_id')
            .notNull()
            .references(() => organizations.id, { onDelete: 'cascade' }),
        role: text('role').notNull(),
        policy: jsonb('policy').$type<SourcePolicy>().notNull(),
    },
    table => [primaryKey({ columns: [table.organizationId, table.role] })],
);

export const sourceAccessTags = pgTable(
    'source_access_tags',
    {
        id: text('id').primaryKey().$defaultFn(newEntityId),
        organizationId: text('organization_id')
            .notNull()
            .references(() => organizations.id, { onDelete: 'cascade' }),
        name: text('name').notNull(),
    },
    table => [uniqueIndex('source_access_tag_name').on(table.organizationId, table.name)],
);

export const sourceTagAssignments = pgTable(
    'source_tag_assignments',
    {
        tagId: text('tag_id')
            .notNull()
            .references(() => sourceAccessTags.id, { onDelete: 'cascade' }),
        connectionId: text('connection_id')
            .notNull()
            .references(() => connections.id, { onDelete: 'cascade' }),
    },
    table => [primaryKey({ columns: [table.tagId, table.connectionId] })],
);

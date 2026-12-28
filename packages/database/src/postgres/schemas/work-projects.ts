import { newEntityId } from '@dory/shared/id';
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, primaryKey, text, timestamp, unique } from 'drizzle-orm/pg-core';

// Desktop may use a cloud identity without a corresponding local user or organization.
export const workProjects = pgTable(
    'work_projects',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        name: text('name').notNull(),
        instructions: text('instructions').notNull().default(''),
        revision: integer('revision').notNull().default(1),
        pinnedAt: timestamp('pinned_at', { withTimezone: true }),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    },
    t => [
        unique('work_projects_owner_id').on(t.organizationId, t.userId, t.id),
        index('work_projects_owner_updated').on(t.organizationId, t.userId, t.updatedAt),
        check('work_projects_name', sql`length(trim(${t.name})) between 1 and 120`),
        check('work_projects_instructions', sql`length(${t.instructions}) <= 8000`),
    ],
);

// Preserve references to unavailable resources so they can be repaired in project settings.
export const workProjectConnections = pgTable(
    'work_project_connections',
    {
        projectId: text('project_id')
            .notNull()
            .references(() => workProjects.id, { onDelete: 'cascade' }),
        connectionId: text('connection_id').notNull(),
        databases: text('databases').array(),
        position: integer('position').notNull(),
    },
    t => [primaryKey({ columns: [t.projectId, t.connectionId] })],
);

export const workProjectKnowledgeModels = pgTable(
    'work_project_knowledge_models',
    {
        projectId: text('project_id')
            .notNull()
            .references(() => workProjects.id, { onDelete: 'cascade' }),
        knowledgeModelId: text('knowledge_model_id').notNull(),
        position: integer('position').notNull(),
    },
    t => [primaryKey({ columns: [t.projectId, t.knowledgeModelId] })],
);

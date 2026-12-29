import { newEntityId } from '@dory/shared/id';
import { sql } from 'drizzle-orm';
import { check, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';

import { connections } from './connections';
import { knowledgeAppSources, knowledgeModels } from './knowledge';

export type MemoryOrigin = 'manual' | 'learning' | 'suggestion' | 'publish' | 'restore';

// A team copy is its own document. Ordinary Knowledge files and their search
// indexes must never acquire a private body, a revision or a link to its owner.
export const knowledgeMemories = pgTable(
    'knowledge_memories',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        organizationId: text('organization_id').notNull(),
        userId: text('user_id'),
        knowledgeModelId: text('knowledge_model_id').references(() => knowledgeModels.id, { onDelete: 'cascade' }),
        connectionId: text('connection_id').notNull(),
        nativeConnectionId: text('native_connection_id')
            .generatedAlwaysAs(sql`CASE WHEN left(connection_id, 4) <> 'app_' THEN connection_id END`)
            .references(() => connections.id, { onDelete: 'cascade' }),
        appConnectionId: text('app_connection_id')
            .generatedAlwaysAs(sql`CASE WHEN left(connection_id, 4) = 'app_' THEN connection_id END`)
            .references(() => knowledgeAppSources.id, { onDelete: 'cascade' }),
        revision: integer('revision').notNull(),
    },
    t => [
        check('knowledge_memory_owner', sql`(${t.userId} IS NULL) <> (${t.knowledgeModelId} IS NULL)`),
        check('knowledge_memory_revision', sql`${t.revision} > 0`),
        uniqueIndex('knowledge_memory_personal')
            .on(t.organizationId, t.userId, t.connectionId)
            .where(sql`${t.userId} IS NOT NULL`),
        uniqueIndex('knowledge_memory_team')
            .on(t.organizationId, t.knowledgeModelId, t.connectionId)
            .where(sql`${t.knowledgeModelId} IS NOT NULL`),
    ],
);

export const knowledgeMemoryVersions = pgTable(
    'knowledge_memory_versions',
    {
        memoryId: text('memory_id')
            .notNull()
            .references(() => knowledgeMemories.id, { onDelete: 'cascade' }),
        revision: integer('revision').notNull(),
        contentText: text('content_text').notNull(),
        origin: text('origin').$type<MemoryOrigin>().notNull(),
        restoredFrom: integer('restored_from'),
        createdBy: text('created_by').notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        requestId: text('request_id').notNull(),
        fingerprint: text('fingerprint').notNull(),
    },
    t => [
        primaryKey({ columns: [t.memoryId, t.revision] }),
        check('knowledge_memory_version_revision', sql`${t.revision} > 0`),
        check('knowledge_memory_origin', sql`${t.origin} in ('manual','learning','suggestion','publish','restore')`),
        uniqueIndex('knowledge_memory_request').on(t.memoryId, t.createdBy, t.requestId),
    ],
);

// Store neither learning inputs nor the original event / suggestion text.
export const knowledgeMemoryClaims = pgTable(
    'knowledge_memory_claims',
    {
        organizationId: text('organization_id').notNull(),
        userId: text('user_id').notNull(),
        connectionId: text('connection_id').notNull(),
        keyHash: text('key_hash').notNull(),
        expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    },
    t => [primaryKey({ columns: [t.organizationId, t.userId, t.connectionId, t.keyHash] }), index('knowledge_memory_claim_expiry').on(t.expiresAt)],
);

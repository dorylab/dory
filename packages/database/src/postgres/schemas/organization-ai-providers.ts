import { boolean, index, integer, jsonb, primaryKey, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { newEntityId } from '@dory/shared/id';

export const organizationAiProviders = pgTable(
    'organization_ai_providers',
    {
        id: text('id')
            .primaryKey()
            .$defaultFn(() => newEntityId()),
        organizationId: text('organization_id').notNull(),
        provider: text('provider').notNull(),
        model: text('model').notNull(),
        baseUrl: text('base_url'),
        apiKeyEncrypted: text('api_key_encrypted'),
        keyHint: text('key_hint'),
        enabled: boolean('enabled').notNull().default(true),
        isDefault: boolean('is_default').notNull().default(false),
        createdByUserId: text('created_by_user_id'),
        updatedByUserId: text('updated_by_user_id'),
        createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
        updatedAt: timestamp('updated_at', { withTimezone: true })
            .notNull()
            .$onUpdateFn(() => new Date()),
    },
    table => [
        index('idx_organization_ai_providers_org').on(table.organizationId),
        index('idx_organization_ai_providers_org_enabled').on(table.organizationId, table.enabled),
        uniqueIndex('uniq_organization_ai_provider_default')
            .on(table.organizationId)
            .where(sql`${table.isDefault} = true`),
    ],
);

export type OrganizationAiProvider = typeof organizationAiProviders.$inferSelect;
export type NewOrganizationAiProvider = typeof organizationAiProviders.$inferInsert;

export type WorkProviderModel = { id: string; label: string };

export const workProviderModels = pgTable(
    'work_provider_models',
    {
        organizationId: text('organization_id').notNull(),
        configId: text('config_id').notNull(),
        provider: text('provider').notNull(),
        models: jsonb('models').$type<WorkProviderModel[]>().notNull(),
    },
    table => [primaryKey({ columns: [table.organizationId, table.configId, table.provider] })],
);

export const retrievalProviderModels = pgTable(
    'retrieval_provider_models',
    {
        organizationId: text('organization_id').notNull(),
        configId: text('config_id')
            .notNull()
            .references(() => organizationAiProviders.id, { onDelete: 'cascade' }),
        purpose: text('purpose').$type<'embedding' | 'rerank'>().notNull(),
        protocol: text('protocol').$type<'openai' | 'cohere' | 'jina'>().notNull(),
        model: text('model').notNull(),
        dimensions: integer('dimensions'),
        enabled: boolean('enabled').notNull().default(true),
        isDefault: boolean('is_default').notNull().default(false),
    },
    table => [
        primaryKey({ columns: [table.organizationId, table.configId, table.purpose, table.model] }),
        uniqueIndex('uniq_retrieval_provider_default')
            .on(table.organizationId, table.purpose)
            .where(sql`${table.isDefault}`),
    ],
);

export type RetrievalProviderModel = Omit<typeof retrievalProviderModels.$inferSelect, 'organizationId' | 'configId'>;

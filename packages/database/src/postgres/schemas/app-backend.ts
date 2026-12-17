import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

// App connection identities may belong to Desktop, the native Driver host or
// the built-in connection registry. None of these scopes comes from guest JS.
const app = () => ({
    organizationId: text('organization_id').notNull(),
    appId: text('app_id').notNull(),
});
const principal = () => ({
    ...app(),
    connectionId: text('connection_id').notNull(),
    userId: text('user_id').notNull(),
});

export const appBackendDocuments = pgTable(
    'app_backend_documents',
    {
        ...principal(),
        key: text('key').notNull(),
        document: jsonb('document').$type<{ value: unknown }>().notNull(),
        bytes: integer('bytes').notNull(),
        version: integer('version').notNull(),
        expiresAt: timestamp('expires_at', { withTimezone: true }),
    },
    t => [primaryKey({ columns: [t.organizationId, t.appId, t.connectionId, t.userId, t.key] })],
);

export const appBackendPolicy = pgTable(
    'app_backend_policy',
    {
        ...app(),
        revision: uuid('revision').defaultRandom().notNull(),
        enabled: boolean('enabled').notNull(),
        approved: jsonb('approved').$type<string[]>().notNull(),
    },
    t => [primaryKey({ columns: [t.organizationId, t.appId] })],
);

export const appBackendBindings = pgTable(
    'app_backend_bindings',
    {
        ...app(),
        owner: text('owner').notNull(),
        service: text('service').notNull(),
        id: text('id').primaryKey(),
        origin: text('origin').notNull(),
        privateAddresses: jsonb('private_addresses').$type<string[]>().notNull(),
        policy: text('policy').notNull(),
        credential: text('credential'),
    },
    t => [unique('app_backend_service').on(t.organizationId, t.appId, t.owner, t.service)],
);

export const appBackendGrants = pgTable(
    'app_backend_grants',
    {
        grantId: uuid('grant_id').defaultRandom().notNull(),
        bindingId: text('binding_id')
            .notNull()
            .references(() => appBackendBindings.id, { onDelete: 'cascade' }),
        connectionId: text('connection_id').notNull(),
        userId: text('user_id').notNull(),
    },
    t => [primaryKey({ columns: [t.bindingId, t.connectionId, t.userId] })],
);

export const appBackendAudit = pgTable(
    'app_backend_audit',
    {
        ...principal(),
        id: text('id').primaryKey(),
        requestId: text('request_id').notNull(),
        method: text('method').notNull(),
        code: text('code').notNull(),
        target: text('target'),
        durationMs: integer('duration_ms').notNull(),
        bytes: integer('bytes').notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    },
    t => [index('app_backend_activity').on(t.organizationId, t.appId, t.connectionId, t.userId, t.createdAt)],
);

// Stored outside plugin KV. The policy digest includes the model revision,
// publisher, declared permissions, table and the authorized field projection.
export const appBackendAiGrants = pgTable(
    'app_backend_ai_grants',
    {
        ...principal(),
        policy: text('policy').notNull(),
        maxCandidates: integer('max_candidates').default(0).notNull(),
        id: uuid('id').defaultRandom().notNull(),
    },
    t => [primaryKey({ columns: [t.organizationId, t.appId, t.connectionId, t.userId, t.policy] })],
);

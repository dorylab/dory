import { index, integer, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

// Short-lived HMACs, never user/organization foreign keys. Deleting an anonymous
// workspace or issuing a new credential must not restart the daily trial.
const scope = () => ({
    installation: text('installation').notNull(),
    network: text('network').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
});

export const guestAiCredentials = pgTable(
    'guest_ai_credentials',
    {
        ...scope(),
        tokenHash: text('token_hash').primaryKey(),
        expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
        revokedAt: timestamp('revoked_at', { withTimezone: true }),
    },
    t => [
        index('guest_ai_credentials_installation').on(t.installation, t.createdAt),
        index('guest_ai_credentials_network').on(t.network, t.createdAt),
        index('guest_ai_credentials_expiry').on(t.expiresAt),
    ],
);

export const guestAiRequests = pgTable(
    'guest_ai_requests',
    {
        ...scope(),
        requestHash: text('request_hash').primaryKey(),
        subject: text('subject').notNull(),
        inputTokens: integer('input_tokens').notNull(),
        outputTokens: integer('output_tokens').notNull(),
        settledAt: timestamp('settled_at', { withTimezone: true }),
    },
    t => [
        index('guest_ai_requests_installation').on(t.installation, t.createdAt),
        index('guest_ai_requests_network').on(t.network, t.createdAt),
        index('guest_ai_requests_subject').on(t.subject, t.createdAt),
        index('guest_ai_requests_created').on(t.createdAt),
    ],
);

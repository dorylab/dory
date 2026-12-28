import { sql } from 'drizzle-orm';
import { boolean, check, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

export type UserExtensionKind = 'skill' | 'mcp';

export const userExtensions = pgTable(
    'user_extensions',
    {
        id: text('id').primaryKey(),
        userId: text('user_id').notNull(),
        kind: text('kind').$type<UserExtensionKind>().notNull(),
        name: text('name').notNull(),
        description: text('description').default('').notNull(),
        value: text('value').notNull(),
        enabled: boolean('enabled').default(false).notNull(),
        createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    },
    t => [
        index('user_extensions_owner_kind').on(t.userId, t.kind, t.createdAt, t.id),
        check('user_extensions_name_check', sql`length(trim(${t.name})) between 1 and 100`),
        check('user_extensions_description_check', sql`length(${t.description}) <= 300`),
        check(
            'user_extensions_value_check',
            sql`(${t.kind} = 'skill' and octet_length(${t.value}) between 1 and 16384) or (${t.kind} = 'mcp' and octet_length(${t.value}) between 1 and 2048)`,
        ),
    ],
);

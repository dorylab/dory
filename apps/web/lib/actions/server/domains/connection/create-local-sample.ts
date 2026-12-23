import { ActionError } from '@dory/actions';
import { z } from 'zod';
import { createManagedSqlite } from '@/lib/connection/managed-sqlite';
import { defineWebAction } from '../../define-web-action';
import { createConnection, readConnection, readData, writeWork } from '../../policies';
import { allowedSources } from '../../source-access';

export const connectionCreateLocalSampleAction = defineWebAction({
    id: 'connection.createLocalSample',
    domain: 'connection',
    kind: 'command',
    risk: 'write',
    effects: ['connection:create', 'sqlite:create'],
    inputSchema: z
        .strictObject({
            name: z
                .string()
                .trim()
                .min(1)
                .max(128)
                .regex(/^[^/\\\p{Cc}\p{Bidi_Control}]+$/u)
                .describe('New connection display name. Never supply a file path.'),
            table: z
                .string()
                .trim()
                .min(1)
                .max(63)
                .regex(/^(?!sqlite_)[\p{L}_][\p{L}\p{N}_]*$/iu)
                .optional()
                .describe('Create this table with id, name and email. Defaults to samples when count is present. Omit both fields for an empty database.'),
            count: z.number().int().min(1).max(500).optional().describe('Exact number of generated sample rows requested by the user. Omit to leave the table empty.'),
        })
        .describe('Create a new Dory-managed SQLite file and connection, optionally seed a table, and verify its row count. Never opens or overwrites an existing file.'),
    outputSchema: z.strictObject({
        connectionId: z.string().min(1),
        name: z.string(),
        database: z.literal('main'),
        table: z.string().nullable(),
        rowCount: z.number().int().nonnegative(),
    }),
    permissions: [...createConnection, ...readConnection, ...readData, ...writeWork, { resource: 'sql', action: 'read' }, { resource: 'sql', action: 'write' }],
    scopes: ['connections:write', 'query:write'],
    actors: ['agent', 'mcp'],
    requiresConfirmation: true,
    authorizeResource: ctx => {
        if (allowedSources(ctx, 'write')) {
            throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'A grant limited to existing data sources cannot create a new SQLite database.');
        }
    },
    audit: {
        allowInputFields: ['name', 'table', 'count'],
        outputSummary: result => ({ connectionId: result.connectionId, database: result.database, table: result.table, rowCount: result.rowCount }),
    },
    handler: async (ctx, input) => {
        const { db } = ctx.services;
        const policy = await db.chat.writes.policy(ctx.organizationId, ctx.services.agentTurn ? 'work' : 'standalone');
        if (!policy.writable) {
            throw new ActionError('ACTION_FORBIDDEN', 'Work AI database access is read-only.');
        }
        return createManagedSqlite(db, {
            userId: ctx.userId,
            organizationId: ctx.organizationId,
            policyRevision: policy.revision,
            channel: ctx.services.agentTurn ? 'work' : 'standalone',
            name: input.name,
            table: input.table ?? (input.count ? 'samples' : null),
            count: input.count ?? 0,
            signal: ctx.signal ?? new AbortController().signal,
        });
    },
});

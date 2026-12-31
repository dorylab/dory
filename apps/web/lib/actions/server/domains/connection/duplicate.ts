import { ActionError, hasActionScope, isAgentActor } from '@dory/actions';
import { duplicateDuckDb } from '@/lib/connection/duplicate-duckdb';
import { z } from 'zod';
import { defineWebAction } from '../../define-web-action';
import { createConnection } from '../../policies';
import { unknownOutputSchema } from '../../schemas';

export const connectionDuplicateAction = defineWebAction({
    id: 'connection.duplicate',
    domain: 'connection',
    kind: 'command',
    risk: 'write',
    inputSchema: z
        .strictObject({
            id: z.string().min(1).describe('Source connection ID.'),
            copyDatabase: z
                .boolean()
                .optional()
                .describe(
                    'Local DuckDB only. Set true to create a separate writable file including schema and data. Omit or use false to share the original file and copy settings only.',
                ),
        })
        .describe('Duplicate a connection. Use copyDatabase=true for an independent writable DuckDB copy, including Hacker News Demo.'),
    outputSchema: unknownOutputSchema,
    permissions: createConnection,
    scopes: ['connections:write'],
    actors: ['user'],
    requiresConfirmation: false,
    authorizeResource: async (ctx, input) => {
        if (!input.copyDatabase) return;
        const permissions = ctx.access.permissions;
        if (!permissions.connection.read || !permissions.data.read || !permissions.sql.read || !permissions.sql.write) {
            throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Database read and write access required.', { status: 403 });
        }
        if (isAgentActor(ctx.actor.type)) {
            if (!hasActionScope(ctx.actor.scopes, 'query:read') || !hasActionScope(ctx.actor.scopes, 'query:write')) {
                throw new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Database read and write scopes required.', { status: 403 });
            }
            const channel = ctx.services.agentTurn ? 'work' : 'standalone';
            if (!(await ctx.services.db.chat.writes.policy(ctx.organizationId, channel)).writable) {
                throw new ActionError('ACTION_FORBIDDEN', 'AI database access is read-only.', { status: 403 });
            }
        }
    },
    handler: async (ctx, input) => {
        if (input.copyDatabase) return duplicateDuckDb(ctx.services.db, ctx.organizationId, ctx.userId, input.id, ctx.signal);
        const created = await ctx.services.db.connections.duplicate(ctx.userId, ctx.organizationId, input.id);
        await ctx.services.db.syncOperations.enqueue({
            organizationId: ctx.organizationId,
            entityType: 'connection',
            entityId: created.connection.id,
            operation: 'create',
            payload: {
                duplicatedFromId: input.id,
                connection: created.connection,
                identities: created.identities,
                ssh: created.ssh,
                tls: created.tls ?? null,
            },
        });
        return created;
    },
});

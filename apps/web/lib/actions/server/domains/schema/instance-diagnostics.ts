import { ActionError } from '@dory/actions';
import { MYSQL_DIAGNOSTICS_LIMIT, MySqlDiagnosticsError } from '@dory/drivers/types';
import { z } from 'zod';

import { ensureConnectionPoolForUser } from '@/lib/connection/utils';
import { defineWebAction } from '../../define-web-action';
import { readConnection } from '../../policies';

const field = z.string().max(256);
const identifier = z.string().regex(/^\d+$/).max(20);
const seconds = z.number().int().nonnegative();
const session = z.strictObject({ id: identifier, database: field.nullable(), command: field, state: field.nullable(), seconds });
const transaction = z.strictObject({ sessionId: identifier.nullable(), state: field, seconds, rowsLocked: identifier, rowsModified: identifier });
const lock = z.strictObject({
    waitingId: identifier.nullable(),
    blockingId: identifier.nullable(),
    database: field.nullable(),
    table: field.nullable(),
    waitingMode: field,
    blockingMode: field,
    seconds: seconds.nullable(),
});
const section = <T extends z.ZodType>(row: T) =>
    z.union([
        z.strictObject({ status: z.literal('available'), rows: z.array(row).max(MYSQL_DIAGNOSTICS_LIMIT), truncated: z.boolean() }),
        z.strictObject({ status: z.enum(['permissionDenied', 'notCollected', 'failed']) }),
    ]);
const output = z.strictObject({
    sampledAt: z.iso.datetime(),
    version: z.string().max(128),
    sessions: section(session),
    transactions: section(transaction),
    rowLocks: section(lock),
    metadataLocks: section(lock),
});
const active = new Set<string>();

function failure(reason: string, status: number) {
    return new ActionError(status === 400 ? 'ACTION_INPUT_INVALID' : 'ACTION_EXECUTION_FAILED', 'Unable to sample instance diagnostics.', { status, details: { reason } });
}

export const schemaInstanceDiagnosticsAction = defineWebAction({
    id: 'schema.getMySqlInstanceDiagnostics',
    domain: 'schema',
    kind: 'query',
    risk: 'read',
    inputSchema: z.strictObject({ connectionId: z.string().min(1).max(200) }),
    outputSchema: output,
    permissions: [...readConnection, { resource: 'monitoring', action: 'read' }],
    scopes: ['monitoring:read'],
    actors: ['user'],
    audit: {
        sourceByActor: { user: 'user_instance_diagnostics' },
        allowInputFields: ['connectionId'],
        outputSummary: result => ({
            sessions: result.sessions.status,
            transactions: result.transactions.status,
            rowLocks: result.rowLocks.status,
            metadataLocks: result.metadataLocks.status,
        }),
    },
    handler: async (ctx, { connectionId }) => {
        const key = JSON.stringify([ctx.organizationId, ctx.userId]);
        if (active.has(key) || active.size >= 8) throw failure('Busy', 429);
        active.add(key);
        const signal = ctx.services.req?.signal ?? new AbortController().signal;
        try {
            signal.throwIfAborted();
            const record = await ctx.services.db.connections.getById(ctx.organizationId, connectionId);
            if (record?.connection.type !== 'mysql') throw failure('UnsupportedServer', 400);
            const enabled = record.identities.filter(identity => identity.enabled !== false && identity.status !== 'disabled');
            const chosen = enabled.find(identity => identity.isDefault) ?? enabled[0];
            if (!chosen?.id) throw failure('IdentityUnavailable', 400);
            const { entry, identity } = await ensureConnectionPoolForUser(ctx.userId, ctx.organizationId, connectionId, chosen.id);
            if (identity.id !== chosen.id || identity.enabled === false || identity.status === 'disabled') throw failure('IdentityUnavailable', 400);
            const capability = entry.instance.capabilities.instanceDiagnostics;
            if (!capability) throw failure('UnsupportedServer', 400);
            return await capability.snapshot(signal);
        } catch (error) {
            if (signal.aborted) throw failure('Canceled', 499);
            if (error instanceof ActionError) throw error;
            if (error instanceof MySqlDiagnosticsError) throw failure(error.reason, error.reason === 'Timeout' ? 408 : 400);
            throw failure('Failed', 500);
        } finally {
            active.delete(key);
        }
    },
});

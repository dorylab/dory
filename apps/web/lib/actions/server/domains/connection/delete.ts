import { z } from 'zod';
import { destroyDriverPool } from '@dory/drivers/core';
import { removeUploadVersion } from '@/lib/connection/duckdb-paths';
import { defineWebAction } from '../../define-web-action';
import { deleteConnection } from '../../policies';
import { unknownOutputSchema } from '../../schemas';

export const connectionDeleteAction = defineWebAction({
    id: 'connection.delete',
    domain: 'connection',
    kind: 'command',
    risk: 'destructive',
    inputSchema: z.object({ id: z.string().min(1) }),
    outputSchema: unknownOutputSchema,
    permissions: deleteConnection,
    scopes: ['connections:write'],
    actors: ['user', 'mcp', 'automation'],
    handler: async (ctx, input) => {
        const deleted = await ctx.services.db.connections.delete(ctx.organizationId, input.id);
        if (deleted.uploadRevision) {
            await destroyDriverPool(input.id).catch(() => undefined);
            await removeUploadVersion(ctx.organizationId, input.id, deleted.uploadRevision);
        }
        await ctx.services.db.syncOperations.enqueue({
            organizationId: ctx.organizationId,
            entityType: 'connection',
            entityId: input.id,
            operation: 'delete',
            payload: { id: input.id },
        });
        return { deleted: [input.id] };
    },
});

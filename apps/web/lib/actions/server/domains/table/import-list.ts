import { z } from 'zod';
import { listImportRuns } from '@/lib/server/imports/service';
import { defineWebAction } from '../../define-web-action';
import { readConnection, readData } from '../../policies';
import { unknownOutputSchema } from '../../schemas';

export const tableImportListAction = defineWebAction({
    id: 'table.import.list',
    domain: 'table',
    kind: 'query',
    risk: 'read',
    actors: ['agent', 'mcp'],
    permissions: [...readConnection, ...readData, { resource: 'imports', action: 'run' }],
    scopes: ['query:read', 'connections:read'],
    inputSchema: z
        .strictObject({
            connectionId: z.string().min(1),
            limit: z.number().int().min(1).max(100).default(20),
            offset: z.number().int().min(0).default(0),
        })
        .describe('Inspect recent file imports, the destination table and inserted or processed row counts.'),
    outputSchema: unknownOutputSchema,
    handler: (ctx, input) => listImportRuns(ctx.services.db, { organizationId: ctx.organizationId, ...input }),
});

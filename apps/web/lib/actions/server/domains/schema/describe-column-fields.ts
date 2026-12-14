import { z } from 'zod';
import { describeColumnFieldsOperation } from '@/lib/ai/tools/dory-tool-operations';
import { defineWebAction } from '../../define-web-action';
import { actionOperationContext, actorAuditSource } from '../../operation-context';
import { readData } from '../../policies';
import { unknownOutputSchema } from '../../schemas';

export const schemaDescribeColumnFieldsAction = defineWebAction({
    id: 'schema.describeColumnFields',
    domain: 'schema',
    kind: 'query',
    risk: 'read',
    inputSchema: z.object({
        connectionId: z.string().min(1),
        column: z.string().min(1),
        database: z.string().min(1),
        table: z.string().min(1),
        identityId: z.string().min(1).optional(),
    }),
    outputSchema: unknownOutputSchema,
    permissions: readData,
    scopes: ['query:read'],
    actors: ['user'],
    handler: (ctx, input) => describeColumnFieldsOperation(actionOperationContext(ctx, actorAuditSource(ctx, 'dory_schema_metadata')), input),
});

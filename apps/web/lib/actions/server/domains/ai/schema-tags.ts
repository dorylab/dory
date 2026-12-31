import { z } from 'zod';

import { heuristicTagging } from '@/lib/ai/core/column-tagging';
import { defineWebAction } from '../../define-web-action';
import { readWorkspace } from '../../policies';
import { unknownOutputSchema } from '../../schemas';
import { rethrowAiSetupError, columnInputSchema, type AiActionContext, type SchemaColumnsInput } from './shared';

async function runSchemaTagsAction(ctx: AiActionContext, input: SchemaColumnsInput) {
    const connectionId = input.connectionId?.trim() || ctx.currentConnectionId?.trim();
    if (!connectionId) {
        throw new Error('Missing connection context.');
    }

    try {
        const provider = (await import('@/lib/ai/provider')).default;
        return await provider.getColumnTags({
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            req: ctx.services.req,
            columns: input.columns,
            dbType: input.dbType ?? null,
            database: input.database ?? null,
            table: input.table ?? null,
            model: input.model ?? null,
            locale: ctx.locale,
        });
    } catch (error) {
        ctx.services.req?.signal?.throwIfAborted();
        rethrowAiSetupError(error);
        console.error('[action/ai.schemaTags] failed.');
        return {
            source: 'fallback' as const,
            columns: heuristicTagging(input.columns, ctx.locale),
        };
    }
}

export const aiSchemaTagsAction = defineWebAction({
    id: 'ai.schemaTags',
    domain: 'ai',
    kind: 'query',
    risk: 'low',
    inputSchema: z.object({
        connectionId: z.string().min(1).optional(),
        columns: z.array(columnInputSchema).min(1),
        database: z.string().nullable().optional(),
        table: z.string().nullable().optional(),
        model: z.string().nullable().optional(),
        catalog: z.string().nullable().optional(),
        dbType: z.string().nullable().optional(),
    }),
    outputSchema: unknownOutputSchema,
    permissions: readWorkspace,
    scopes: ['analysis:run'],
    actors: ['user', 'agent', 'mcp', 'automation'],
    mcp: {
        name: 'dory_generate_schema_tags',
        title: 'Generate schema tags',
        description: 'Generate semantic tags for database columns using Dory AI, with heuristic fallback.',
    },
    handler: runSchemaTagsAction,
});

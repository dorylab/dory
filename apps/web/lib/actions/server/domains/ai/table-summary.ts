import { ActionError } from '@dory/actions';
import { z } from 'zod';

import type { ColumnInput } from '@dory/shared';
import type { TablePropertiesRow } from '@dory/shared/types/table-info';
import { buildFallbackDetail, buildFallbackHighlights, buildFallbackSnippets, buildFallbackSummary } from '@/lib/ai/core/table-summary';
import { defineWebAction } from '../../define-web-action';
import { readWorkspace } from '../../policies';
import { unknownOutputSchema } from '../../schemas';
import { rethrowAiSetupError, assertDesktopAnalysisConnection, columnInputSchema, type AiActionContext } from './shared';

type TableSummaryInput = {
    connectionId?: string | null;
    database?: string | null;
    table?: string | null;
    columns?: ColumnInput[];
    properties?: TablePropertiesRow | null;
    model?: string | null;
    catalog?: string | null;
    dbType?: string | null;
};

function buildFallbackTableSummary(input: TableSummaryInput, locale?: string | null) {
    const columns = Array.isArray(input.columns) ? input.columns : [];
    return {
        summary: buildFallbackSummary({ database: input.database, table: input.table, columns, properties: input.properties ?? null, locale }),
        detail: buildFallbackDetail({ database: input.database, table: input.table, columns, properties: input.properties ?? null, locale }),
        highlights: buildFallbackHighlights(columns, locale),
        snippets: buildFallbackSnippets(input.table, columns, locale),
        fromCache: false as const,
        source: 'fallback' as const,
    };
}

async function runTableSummaryAction(ctx: AiActionContext, input: TableSummaryInput) {
    const columns = Array.isArray(input.columns) ? input.columns : [];
    const connectionId = input.connectionId?.trim() || ctx.currentConnectionId?.trim();
    const fallback = buildFallbackTableSummary({ ...input, columns }, ctx.locale);

    if (!columns.length || !connectionId) {
        return fallback;
    }

    try {
        const provider = (await import('@/lib/ai/provider')).default;
        const result = await provider.getTableSummary({
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            req: ctx.services.req,
            columns,
            properties: input.properties ?? null,
            dbType: input.dbType ?? null,
            database: input.database ?? null,
            table: input.table ?? null,
            model: input.model ?? null,
            locale: ctx.locale,
        });

        return {
            ...result,
            source: 'ai' as const,
        };
    } catch (error) {
        ctx.services.req?.signal?.throwIfAborted();
        rethrowAiSetupError(error);
        if (error instanceof ActionError) throw error;
        console.error('[action/ai.tableSummary] failed.');
        return fallback;
    }
}

export const aiTableSummaryAction = defineWebAction({
    id: 'ai.tableSummary',
    domain: 'ai',
    desktopAuth: 'local-workspace',
    kind: 'query',
    risk: 'low',
    inputSchema: z.object({
        connectionId: z.string().min(1).optional(),
        database: z.string().nullable().optional(),
        table: z.string().nullable().optional(),
        columns: z.array(columnInputSchema).optional(),
        properties: z.record(z.string(), z.unknown()).nullable().optional(),
        model: z.string().nullable().optional(),
        catalog: z.string().nullable().optional(),
        dbType: z.string().nullable().optional(),
        ignoreCache: z.boolean().optional(),
    }),
    outputSchema: unknownOutputSchema,
    permissions: readWorkspace,
    authorizeResource: assertDesktopAnalysisConnection,
    scopes: ['analysis:run'],
    actors: ['user', 'agent', 'mcp', 'automation'],
    mcp: {
        name: 'dory_generate_table_summary',
        title: 'Generate table summary',
        description: 'Generate an AI summary for a database table from metadata and column context.',
    },
    handler: runTableSummaryAction,
});

import { generateWorkspaceAnalysisText } from '@/lib/ai/workspace-analysis';

import type { NextRequest } from 'next/server';
import type { TablePropertiesRow } from '@dory/shared/types/table-info';
import {
    buildFallbackSummary,
    buildFallbackDetail,
    buildFallbackHighlights,
    buildFallbackSnippets,
    buildTableSummaryPrompt,
    normalizeTableSummary,
    parseTableSummaryResponse,
    ColumnInput,
} from '../../core/table-summary';
import { resolveModelName } from '@/lib/ai/model/presets';

type GetTableSummaryOptions = {
    organizationId: string;
    userId?: string | null;
    req?: NextRequest | null;
    columns: ColumnInput[];

    properties?: TablePropertiesRow | null;
    dbType?: string | null;
    database?: string | null;
    table?: string | null;
    locale?: string | null;

    model?: string | null;
    promptVersion?: number; // Default 2
    algoVersion?: number;
};

export async function getTableSummary(options: GetTableSummaryOptions) {
    const { organizationId, userId, req, columns, properties, dbType, database, table, locale, model, promptVersion = 2, algoVersion } = options;

    const colList = columns ?? [];
    if (!colList.length) {
        return {
            summary: buildFallbackSummary({ database, table, columns: colList, properties, locale }),
            detail: buildFallbackDetail({ database, table, columns: colList, properties, locale }),
            highlights: buildFallbackHighlights(colList, locale),
            snippets: buildFallbackSnippets(table, colList, locale),
            raw: undefined,
            fromCache: false as const,
        };
    }

    const defaultModelName = resolveModelName('table_summary', { variant: colList.length > 50 ? 'fast' : 'default' });
    const prompt = buildTableSummaryPrompt({
        dbType,
        database,
        table,
        properties: properties ?? null,
        columns: colList,
        locale,
    });

    const text = await generateWorkspaceAnalysisText({
        organizationId,
        userId,
        req,
        feature: 'table_summary',
        prompt,
        requestedModel: model,
        defaultModelName,
        promptVersion,
        algoVersion,
    });

    const { parsed, cleaned } = parseTableSummaryResponse(text);
    let parsedPayload = parsed;
    let cleanedRaw = cleaned;

    if (!parsedPayload?.summary?.trim() && typeof parsedPayload?.raw === 'string') {
        let depth = 0;
        let currentRaw = parsedPayload.raw;
        while (depth < 3 && typeof currentRaw === 'string') {
            const nested = parseTableSummaryResponse(currentRaw);

            parsedPayload = nested.parsed;
            cleanedRaw = nested.cleaned;
            if (parsedPayload.summary?.trim()) break;

            currentRaw = parsedPayload.raw as string;
            depth += 1;
        }
    }

    if (!parsedPayload.summary.trim()) throw new Error('No table summary was generated.');
    const normalizedResult = normalizeTableSummary({
        payload: parsedPayload,
        columns: colList,
        properties: properties ?? null,
        database: database ?? null,
        table: table ?? null,
        locale,
    });

    return {
        ...normalizedResult,
        raw: parsedPayload?.raw ?? cleanedRaw,
        fromCache: false,
    };
}

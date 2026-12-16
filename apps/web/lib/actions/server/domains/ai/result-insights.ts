import { ActionError } from '@dory/actions';
import { translate } from '@dory/i18n/translate';
import { normalizeLocale } from '@dory/i18n/locale-storage';
import { createHash } from 'node:crypto';
import { actionKnowledgeScope, loadWorkbenchKnowledge, usedKnowledgeCitations, workbenchKnowledgePrompt } from '@/lib/server/workbench-knowledge';
import { z } from 'zod';

import { buildResultInsightsPrompt } from '@/lib/ai/prompts/tasks/result.insights';
import { defineWebAction } from '../../define-web-action';
import { readWorkspace } from '../../policies';
import { unknownOutputSchema } from '../../schemas';
import { rethrowAiSetupError, assertDesktopAnalysisConnection, type AiActionContext } from './shared';

const column = z.string().min(1);
const measure = z.object({ column, aggregation: z.enum(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']) });
const actionParams = z
    .discriminatedUnion('type', [
        z.object({ type: z.literal('filter'), params: z.object({ column, operator: z.enum(['>', '<', '=', '>=', '<=']), value: z.union([z.string(), z.number()]) }) }),
        z.object({
            type: z.literal('group'),
            params: z.object({ dimensions: z.array(column).min(1), measure: measure.optional(), limit: z.number().int().positive().optional() }),
        }),
        z.object({ type: z.literal('trend'), params: z.object({ timeColumn: column, measure: measure.optional(), limit: z.number().int().positive().optional() }) }),
        z.object({ type: z.literal('distribution'), params: z.object({ column }) }),
    ])
    .and(z.object({ title: z.string().min(1) }));
type InsightAction = z.infer<typeof actionParams>;

const resultInsightsResponseSchema = z.object({
    followupQuestion: z.string().trim().max(500).nullable().optional(),
    usedKnowledgeRefs: z.array(z.string()).optional(),
    analysisState: z.enum(['invalid', 'weak', 'good', 'actionable']).optional(),
    quickSummary: z
        .object({
            title: z.string(),
            subtitle: z.string().optional(),
        })
        .optional(),
    primaryInsight: z.string().optional(),
    limitations: z.array(z.string()).max(5).optional(),
    items: z
        .array(
            z.object({
                id: z.string().optional(),
                title: z.string().optional(),
                summary: z.string().optional(),
                primaryAction: actionParams.optional().catch(undefined),
                actions: z.array(actionParams).max(3).optional().catch(undefined),
                level: z.enum(['primary', 'secondary', 'info']).optional(),
            }),
        )
        .max(5)
        .optional(),
    insights: z
        .array(
            z.union([
                z.string(),
                z
                    .object({
                        title: z.string().optional(),
                        summary: z.string().optional(),
                        description: z.string().optional(),
                        insight: z.string().optional(),
                    })
                    .passthrough(),
            ]),
        )
        .max(5)
        .optional(),
    reasoning: z
        .object({
            priorities: z.array(z.string()),
        })
        .optional(),
});

type ResultInsightText = string | { title?: string; summary?: string; description?: string; insight?: string };
type ResultInsightItem = {
    id?: string;
    title?: string;
    summary?: string;
    primaryAction?: InsightAction;
    actions?: InsightAction[];
    level?: 'primary' | 'secondary' | 'info';
};

function hasRowCountSummary(value: unknown): value is { rowCount: number } {
    return Boolean(value && typeof value === 'object' && typeof (value as { rowCount?: unknown }).rowCount === 'number');
}

function stringifyResultInsight(value: ResultInsightText) {
    if (typeof value === 'string') return value.trim();
    return (value?.summary ?? value?.insight ?? value?.description ?? value?.title ?? '').trim();
}

async function runResultInsightsAction(ctx: AiActionContext, payload: Record<string, unknown>) {
    if (!Array.isArray(payload?.facts) || !Array.isArray(payload?.patterns)) return null;
    if (!payload.facts.length && !payload.patterns.length && !(Array.isArray(payload.sampleRows) && payload.sampleRows.length)) return null;

    try {
        const { knownRevision, ...requestFacts } = payload;
        const connectionId = ctx.currentConnectionId ?? (typeof payload.connectionId === 'string' ? payload.connectionId : null);
        const names = Array.isArray(payload.profileColumns) ? payload.profileColumns.map(item => item?.name).filter(name => typeof name === 'string') : [];
        const evidence = await loadWorkbenchKnowledge(
            { organizationId: ctx.organizationId, userId: ctx.userId, connectionId, db: ctx.services.db, access: actionKnowledgeScope(ctx) },
            [payload.sqlText, ...names].filter(Boolean).join(' '),
        );
        const revision = createHash('sha256')
            .update(JSON.stringify([ctx.organizationId, ctx.userId, connectionId, ctx.locale, requestFacts, evidence]))
            .digest('hex');
        if (revision === knownRevision) return { unchanged: true, revision };
        const locale = normalizeLocale(ctx.locale ?? (typeof payload.locale === 'string' ? payload.locale : null));
        const { generateWorkspaceAnalysisText } = await import('@/lib/ai/workspace-analysis');
        const { parseJsonFromModelText } = await import('@/lib/copilot/action/server/llm-json');
        const text = await generateWorkspaceAnalysisText({
            prompt: buildResultInsightsPrompt({ payload: requestFacts, locale }) + workbenchKnowledgePrompt(evidence, 'insight'),
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            req: ctx.services.req,
            feature: 'result_insights',
        });
        const result = resultInsightsResponseSchema.parse(parseJsonFromModelText(text));
        const legacyInsights = ((result.insights ?? []) as ResultInsightText[]).map(stringifyResultInsight).filter(Boolean);
        const sourceItems: ResultInsightItem[] = result.items?.length
            ? (result.items as ResultInsightItem[])
            : legacyInsights.map((insight, index) => ({
                  id: `ai-insight-${index + 1}`,
                  title: insight,
                  summary: insight,
                  level: index === 0 ? ('primary' as const) : ('secondary' as const),
              }));
        const facts = payload.facts as Array<{ narrativeHint?: string }>;
        const fallbackItems: ResultInsightItem[] = facts.map((fact, index) => ({ id: `ai-insight-${index + 1}`, title: fact.narrativeHint, summary: fact.narrativeHint }));
        const items = (sourceItems.length ? sourceItems : fallbackItems)
            .flatMap((item, index) => {
                const title = (item.title ?? item.summary ?? '').trim();
                const summary = (item.summary ?? item.title ?? '').trim();
                if (!title && !summary) return [];
                return [
                    {
                        id: item.id?.trim() || `ai-insight-${index + 1}`,
                        title: title || summary,
                        summary: summary || title,
                        level: item.level ?? (index === 0 ? 'primary' : 'secondary'),
                        primaryAction: item.primaryAction,
                        actions: item.actions ?? [],
                    },
                ];
            })
            .slice(0, 5);
        const primaryInsight = result.primaryInsight ?? items[0]?.title;

        const knowledgeCitations = usedKnowledgeCitations(evidence, result.usedKnowledgeRefs);
        return {
            revision,
            followupQuestion: knowledgeCitations.length ? result.followupQuestion : undefined,
            knowledgeCitations,
            quickSummary: result.quickSummary ?? {
                title: primaryInsight ?? translate(locale, 'SqlConsole.Insights.Title'),
                subtitle: hasRowCountSummary(payload.summary) ? translate(locale, 'Artifacts.Rows', { count: payload.summary.rowCount }) : undefined,
            },
            analysisState: result.analysisState,
            primaryInsight,
            limitations: result.limitations,
            items,
            reasoning: result.reasoning,
            autoRunPolicy: 'confirm_required',
        };
    } catch (error) {
        rethrowAiSetupError(error);
        if (error instanceof ActionError) throw error;
        console.error('[action/ai.resultInsights] failed:', error);
        return null;
    }
}

export const aiResultInsightsAction = defineWebAction({
    id: 'ai.resultInsights',
    domain: 'ai',
    desktopAuth: 'local-workspace',
    kind: 'query',
    risk: 'low',
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: unknownOutputSchema,
    permissions: readWorkspace,
    authorizeResource: assertDesktopAnalysisConnection,
    scopes: ['analysis:run'],
    actors: ['user', 'agent', 'mcp', 'automation'],
    mcp: {
        name: 'dory_generate_result_insights',
        title: 'Generate result insights',
        description: 'Generate Dory AI insights for a query result context.',
    },
    handler: (ctx, input) => runResultInsightsAction(ctx, input),
});

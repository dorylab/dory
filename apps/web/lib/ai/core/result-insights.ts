import { z } from 'zod';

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
export type InsightAction = z.infer<typeof actionParams>;

export const resultInsightsResponseSchema = z
    .object({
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
    })
    .refine(result =>
        Boolean(result.quickSummary?.title.trim() || result.primaryInsight?.trim() || result.items?.length || result.insights?.length || result.analysisState === 'invalid'),
    );

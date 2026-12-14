import 'server-only';

import { z } from 'zod';

export const ToAggregationOutputSchema = z
    .object({
        usedKnowledgeRefs: z.array(z.string()).optional(),
        needsClarification: z.boolean().optional(),
        title: z.string().min(1),
        explanation: z.string().min(1),
        fixedSql: z.string(),
        risk: z.enum(['low', 'medium', 'high']).default('low'),
    })
    .refine(result => result.needsClarification || result.fixedSql.trim().length > 0, 'SQL or a clarification is required.');

export type ToAggregationOutput = z.infer<typeof ToAggregationOutputSchema>;

import type { AppliedKnowledge } from '@dory/shared/types/knowledge-citation';
import { z } from 'zod';

export const usedKnowledgeRefs = z
    .array(
        z.object({
            ref: z.string().max(1024).startsWith('dory://knowledge/'),
            sourceVersion: z.number().int().positive(),
            reason: z.string().trim().min(1).max(400),
            setIndex: z.number().int().nonnegative().optional(),
        }),
    )
    .max(12)
    .optional()
    .describe(
        'Copy exact ref and sourceVersion pairs only from assets or rules read this turn and used in this query. Object documentation and Memory have no such pair. For those alone use []. State the applied rule in the user’s language. For a batch, specify the zero-based result set index for every use.',
    );

const applied = z.object({
    ref: z.string().regex(/^dory:\/\/knowledge\/[^/]+\/sources\/[^/]+$/),
    revision: z.string(),
    title: z.string(),
    deepLink: z.string(),
    sourceVersion: z.number().int().positive(),
    reason: z.string(),
    requestId: z.string(),
    messageId: z.string(),
    workId: z.string(),
    sessionId: z.string(),
    setIndex: z.number().int().nonnegative(),
    resultSetId: z.string(),
    artifactId: z.string(),
}) satisfies z.ZodType<AppliedKnowledge>;

export type KnowledgeEvent = { toolName?: string | null; status?: string | null; inputSummary?: unknown; outputSummary?: unknown };

const usageEvent = z.object({
    toolName: z.enum(['dory_run_readonly_sql', 'dory_plugin_source', 'dory_lancedb']),
    status: z.literal('success'),
    inputSummary: z.object({ requestId: z.string() }),
    outputSummary: z.object({ sessionId: z.string(), artifactIds: z.array(z.string()), appliedKnowledge: z.array(applied) }),
});

// Only successful query events bound to saved evidence can attest use. Work-level read records are deliberately not consulted.
export function appliedFromEvents(events: KnowledgeEvent[], workId: string): AppliedKnowledge[] {
    return events.flatMap(event => {
        const result = usageEvent.safeParse(event);
        if (!result.success) return [];
        const { inputSummary, outputSummary } = result.data;
        return outputSummary.appliedKnowledge.filter(
            item =>
                item.workId === workId &&
                item.requestId === inputSummary.requestId &&
                item.sessionId === outputSummary.sessionId &&
                outputSummary.artifactIds.includes(item.artifactId),
        );
    });
}

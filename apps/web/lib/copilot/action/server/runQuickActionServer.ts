import 'server-only';
import { z } from 'zod';
import { isAiQuotaExceededError } from '@/lib/ai/usage-quota';
import { usedKnowledgeCitations, workbenchKnowledgePrompt, type WorkbenchActor, type WorkbenchEvidence } from '@/lib/server/workbench-knowledge';
import { isAiSetupError, runLLMJson } from './llm-json';

import { toActionContext } from './to-action-context';
import { withSqlMemoryReview } from './review-memory';
import { withSqlDraftProof } from '@/lib/server/knowledge-memory/sql-draft';
import { hydrateActionContext } from './hydrate-action-context';
import { ActionContext, ActionIntent, ActionResult } from '../types';
import type { CopilotFixInput } from '@/app/(app)/[organization]/[connectionId]/chatbot/copilot/types/copilot-fix-input';
import { fixSqlError } from './quick-actions/fix-sql-error';
import { optimizePerformance } from './quick-actions/optimize-performance';
import { rewriteSql } from './quick-actions/rewrite-sql';
import { toAggregation } from './quick-actions/to-aggregation';
import { translate } from '@dory/i18n/translate';
import { Locale, routing } from '@dory/i18n/routing';

export type QuickActionServer = {
    intent: ActionIntent;
    titleKey: string;
    descriptionKey: string;
    icon: string;
    requiresError?: boolean;
    detect?: (ctx: ActionContext) => boolean;
    run: (ctx: ActionContext) => Promise<ActionResult>;
};

const QUICK_ACTIONS: QuickActionServer[] = [fixSqlError, optimizePerformance, rewriteSql, toAggregation];

const QUICK_ACTION_MAP: Record<ActionIntent, QuickActionServer> = QUICK_ACTIONS.reduce(
    (acc, action) => {
        acc[action.intent] = action;
        return acc;
    },
    {} as Record<ActionIntent, QuickActionServer>,
);

export async function runQuickActionServer(
    intent: ActionIntent,
    input: CopilotFixInput,
    options?: { locale?: Locale; organizationId?: string; userId?: string; req?: ActionContext['req']; actor?: WorkbenchActor },
): Promise<ActionResult> {
    const locale = options?.locale ?? routing.defaultLocale;
    const action = QUICK_ACTION_MAP[intent];
    if (!action) {
        throw new Error(translate(locale, 'SqlConsole.Copilot.Errors.UnknownAction', { intent }));
    }

    const baseCtx = toActionContext(input, locale, {
        organizationId: options?.organizationId,
        userId: options?.userId,
    });
    const ctx = await hydrateActionContext({ ...baseCtx, req: options?.req }, options?.actor);

    if (action.requiresError && !ctx.error?.message) {
        throw new Error(translate(locale, 'SqlConsole.Copilot.Errors.RequiresError'));
    }

    if (action.detect && !action.detect(ctx)) {
        throw new Error(translate(locale, 'SqlConsole.Copilot.Errors.NotApplicable'));
    }

    const preserve = intent === 'fix-sql-error' || intent === 'optimize-performance' || !ctx.instruction?.trim();
    const result = preserve
        ? await reviewPreservedSql(ctx, await action.run({ ...ctx, knowledge: undefined, memory: undefined }), intent)
        : await withSqlMemoryReview(ctx, input.clarification, action.run);
    return options?.actor?.actor.type === 'user' ? withSqlDraftProof(ctx, input.meta?.tabId, result) : result;
}

async function reviewPreservedSql(ctx: ActionContext, result: ActionResult, intent: ActionIntent): Promise<ActionResult> {
    const evidence = ctx.knowledge ?? [];
    if (result.failed || result.needsClarification || (!evidence.length && !ctx.memory?.length)) return result;
    const checkEquivalence = intent === 'optimize-performance' && ctx.sql.trim() !== result.fixedSql.trim();
    const locale = ctx.locale ?? routing.defaultLocale;
    const originalResult: ActionResult = {
        title: translate(locale, 'SqlConsole.Copilot.ActionResults.OptimizePerformance.FailedTitle'),
        explanation: translate(locale, 'SqlConsole.Copilot.ActionResults.OptimizePerformance.KeptOriginal'),
        fixedSql: ctx.sql,
        risk: 'high',
    };
    try {
        const review = await runLLMJson({
            prompt:
                (checkEquivalence
                    ? 'Compare the proposed optimization to the original SQL independently of team policy. Set equivalent to true only if both produce the same rows, values, column meanings, ordering and null handling for all inputs. If false or uncertain, explain why the original SQL was retained. '
                    : '') +
                'Review the SQL against the supplied definitions. Explain any difference from team policy with the specific condition. Return only one JSON object in this shape: {"explanation":"one short paragraph","usedKnowledgeRefs":["exact source ref"],"equivalent":true}. Use a JSON boolean for equivalent. Answer in ' +
                (ctx.locale ?? 'en') +
                '.\n' +
                JSON.stringify({ originalSql: ctx.sql, suggestedSql: result.fixedSql, explanation: result.explanation }) +
                workbenchKnowledgePrompt(evidence, 'preserve', ctx.memory),
            schema: z.object({ explanation: z.string().min(1), usedKnowledgeRefs: z.array(z.string()), equivalent: z.boolean().nullish() }),
            model: ctx.model,
            context: { organizationId: ctx.organizationId, userId: ctx.userId, req: ctx.req, privateContext: !!ctx.memory?.length, feature: 'copilot_action_knowledge_review' },
        });
        const reviewed = {
            ...(checkEquivalence && review.equivalent !== true ? originalResult : result),
            explanation: review.explanation,
            knowledgeCitations: usedKnowledgeCitations(evidence, review.usedKnowledgeRefs),
        };
        if (reviewed.knowledgeCitations.some(source => source.ref.includes('/sources/'))) return reviewed;
        const linkedRefs = evidence.filter(source => review.usedKnowledgeRefs.includes(source.citation.ref)).flatMap(source => source.relatedRefs);
        const document = evidence.find(source => source.citation.ref.includes('/sources/') && linkedRefs.includes(source.citation.ref));
        return document ? appendPolicyExcerpt(reviewed, document, locale) : reviewed;
    } catch (error) {
        ctx.req?.signal.throwIfAborted();
        if (isAiQuotaExceededError(error) || isAiSetupError(error)) throw error;
        console.warn(
            '[copilot] SQL knowledge review unavailable',
            error instanceof z.ZodError ? error.issues.map(issue => ({ path: issue.path, code: issue.code })) : error instanceof Error ? error.name : 'Error',
        );
        const retained = checkEquivalence ? originalResult : result;
        const document = evidence.find(source => source.citation.ref.includes('/sources/'));
        return document ? appendPolicyExcerpt(retained, document, locale) : retained;
    }
}

function appendPolicyExcerpt(result: ActionResult, document: WorkbenchEvidence, locale: Locale): ActionResult {
    const excerpt = document.text.trim().slice(0, 360);
    const note = translate(locale, 'SqlConsole.Copilot.ActionResults.KnowledgeReviewExcerpt', { title: document.citation.title, excerpt });
    return { ...result, explanation: result.explanation + '\n\n' + note, knowledgeCitations: [...(result.knowledgeCitations ?? []), document.citation] };
}

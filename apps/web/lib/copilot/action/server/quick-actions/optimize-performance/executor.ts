import 'server-only';

import { buildOptimizePerformancePrompt } from '@/lib/ai/prompts';
import { OptimizePerformanceOutputSchema } from './schema';
import { isAiSetupError, runLLMJson } from '../../llm-json';
import { ActionContext, ActionResult } from '../../../types';
import { copilotErrorMessage } from '../../copilot-error-message';
import { translate } from '@dory/i18n/translate';
import { routing } from '@dory/i18n/routing';

export async function executeOptimizePerformance(ctx: ActionContext): Promise<ActionResult> {
    const locale = ctx.locale ?? routing.defaultLocale;
    if (!ctx.sql?.trim()) {
        return {
            title: translate(locale, 'SqlConsole.Copilot.ActionResults.OptimizePerformance.MissingSqlTitle'),
            explanation: translate(locale, 'SqlConsole.Copilot.ActionResults.OptimizePerformance.MissingSqlDescription'),
            fixedSql: ctx.sql,
            failed: true,
            risk: 'high',
        };
    }

    const prompt = buildOptimizePerformancePrompt(ctx);

    try {
        const out = await runLLMJson({
            prompt,
            schema: OptimizePerformanceOutputSchema,
            temperature: 0.1,
            maxRetries: 1,
            model: ctx.model,
            context: {
                organizationId: ctx.organizationId,
                userId: ctx.userId,
                req: ctx.req,
                feature: 'copilot_action_optimize_performance',
            },
        });

        const fixedSql = out.fixedSql?.trim() || ctx.sql;
        const changed = normalizeSql(fixedSql) !== normalizeSql(ctx.sql);

        return {
            title: out.title,
            explanation: out.explanation,
            fixedSql,
            risk: changed ? out.risk : 'high',
        };
    } catch (e) {
        ctx.req?.signal.throwIfAborted();
        if (isAiSetupError(e)) {
            throw e;
        }
        return {
            title: translate(locale, 'SqlConsole.Copilot.ActionResults.OptimizePerformance.FailedTitle'),
            explanation: translate(locale, 'SqlConsole.Copilot.ActionResults.OptimizePerformance.FailedDescription', { message: copilotErrorMessage(e, locale) }),
            fixedSql: ctx.sql,
            failed: true,
            risk: 'high',
        };
    }
}

function normalizeSql(s: string) {
    return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

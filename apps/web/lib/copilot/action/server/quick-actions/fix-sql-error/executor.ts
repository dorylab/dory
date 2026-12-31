import 'server-only';

import { tryHeuristicFix } from './heuristics';
import { buildFixSqlErrorPrompt } from '@/lib/ai/prompts';
import { FixSqlErrorOutputSchema } from './schema';
import { isAiSetupError, runLLMJson } from '../../llm-json';
import { ActionContext, ActionResult } from '../../../types';
import { copilotErrorMessage } from '../../copilot-error-message';
import { translate } from '@dory/i18n/translate';
import { routing } from '@dory/i18n/routing';

export async function executeFixSqlError(ctx: ActionContext): Promise<ActionResult> {
    const locale = ctx.locale ?? routing.defaultLocale;
    if (!ctx.error?.message) {
        return {
            title: translate(locale, 'SqlConsole.Copilot.ActionResults.FixSqlError.MissingErrorTitle'),
            explanation: translate(locale, 'SqlConsole.Copilot.ActionResults.FixSqlError.MissingErrorDescription'),
            fixedSql: ctx.sql,
            failed: true,
            risk: 'high',
        };
    }

    const heuristic = tryHeuristicFix(ctx);
    if (heuristic) return heuristic;

    const prompt = buildFixSqlErrorPrompt(ctx);

    try {
        const out = await runLLMJson({
            prompt,
            schema: FixSqlErrorOutputSchema,
            temperature: 0,
            maxRetries: 1,
            model: ctx.model,
            context: {
                organizationId: ctx.organizationId,
                userId: ctx.userId,
                req: ctx.req,
                feature: 'copilot_action_fix_sql_error',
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
            title: translate(locale, 'SqlConsole.Copilot.ActionResults.FixSqlError.FailedTitle'),
            explanation: translate(locale, 'SqlConsole.Copilot.ActionResults.FixSqlError.FailedDescription', { message: copilotErrorMessage(e, locale) }),
            fixedSql: ctx.sql,
            failed: true,
            risk: 'high',
        };
    }
}

function normalizeSql(s: string) {
    return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

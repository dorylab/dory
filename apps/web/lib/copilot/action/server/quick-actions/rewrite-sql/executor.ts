import 'server-only';
import { usedKnowledgeCitations, workbenchKnowledgePrompt } from '@/lib/server/workbench-knowledge';

import { buildRewriteSqlPrompt } from '@/lib/ai/prompts';
import { RewriteSqlOutputSchema } from './schema';
import { isAiSetupError, PrivateContextUnavailable, runLLMJson } from '../../llm-json';
import { ActionContext, ActionResult } from '../../../types';
import { copilotErrorMessage } from '../../copilot-error-message';
import { translate } from '@dory/i18n/translate';
import { routing } from '@dory/i18n/routing';

export async function executeRewriteSql(ctx: ActionContext): Promise<ActionResult> {
    const locale = ctx.locale ?? routing.defaultLocale;
    if (!ctx.sql?.trim()) {
        return {
            title: translate(locale, 'SqlConsole.Copilot.ActionResults.RewriteSql.MissingSqlTitle'),
            explanation: translate(locale, 'SqlConsole.Copilot.ActionResults.RewriteSql.MissingSqlDescription'),
            fixedSql: ctx.sql,
            failed: true,
            risk: 'high',
        };
    }

    const prompt = buildRewriteSqlPrompt(ctx) + workbenchKnowledgePrompt(ctx.knowledge ?? [], 'generate', ctx.memory);

    try {
        const out = await runLLMJson({
            prompt,
            schema: RewriteSqlOutputSchema,
            temperature: 0.15,
            maxRetries: 1,
            model: ctx.model,
            context: {
                organizationId: ctx.organizationId,
                userId: ctx.userId,
                req: ctx.req,
                privateContext: !!ctx.memory?.length,
                feature: 'copilot_action_rewrite_sql',
            },
        });

        const fixedSql = out.fixedSql?.trim() || ctx.sql;
        const changed = normalizeSql(fixedSql) !== normalizeSql(ctx.sql);

        return {
            title: out.title,
            explanation: out.explanation,
            knowledgeCitations: usedKnowledgeCitations(ctx.knowledge ?? [], out.usedKnowledgeRefs),
            fixedSql: out.needsClarification ? ctx.sql : fixedSql,
            needsClarification: out.needsClarification,
            risk: changed ? out.risk : 'high',
        };
    } catch (e) {
        ctx.req?.signal.throwIfAborted();
        if (e instanceof PrivateContextUnavailable || isAiSetupError(e)) {
            throw e;
        }
        return {
            title: translate(locale, 'SqlConsole.Copilot.ActionResults.RewriteSql.FailedTitle'),
            explanation: translate(locale, 'SqlConsole.Copilot.ActionResults.RewriteSql.FailedDescription', { message: copilotErrorMessage(e, locale) }),
            fixedSql: ctx.sql,
            failed: true,
            risk: 'high',
        };
    }
}

function normalizeSql(s: string) {
    return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

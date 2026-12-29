import 'server-only';
import { usedKnowledgeCitations, workbenchKnowledgePrompt } from '@/lib/server/workbench-knowledge';

import { buildGenerateSqlPrompt } from '@/lib/ai/prompts';
import { ActionContext, ActionResult } from '../../../types';
import { runLLMJson } from '../../llm-json';
import { GenerateSqlOutputSchema } from './schema';

export async function executeGenerateSql(ctx: ActionContext): Promise<ActionResult> {
    const prompt = buildGenerateSqlPrompt(ctx) + workbenchKnowledgePrompt(ctx.knowledge ?? [], 'generate', ctx.memory);

    const out = await runLLMJson({
        prompt,
        schema: GenerateSqlOutputSchema,
        temperature: 0.1,
        maxRetries: 1,
        model: ctx.model,
        context: {
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            req: ctx.req,
            privateContext: !!ctx.memory?.length,
            feature: 'copilot_action_generate_sql',
        },
    });

    return {
        title: out.title,
        explanation: out.explanation,
        knowledgeCitations: usedKnowledgeCitations(ctx.knowledge ?? [], out.usedKnowledgeRefs),
        fixedSql: out.needsClarification ? ctx.sql : out.fixedSql.trim(),
        needsClarification: out.needsClarification,
        risk: out.risk,
    };
}

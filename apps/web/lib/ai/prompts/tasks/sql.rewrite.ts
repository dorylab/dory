import 'server-only';

import { getPromptLanguageLine } from '@/lib/ai/prompts/tasks/language';
import type { ActionContext } from '@/lib/copilot/action/types';
import { formatCandidateTables } from './candidate-tables';

export function buildRewriteSqlPrompt(ctx: ActionContext) {
    const dialect = ctx.dialect ?? 'unknown';
    const db = ctx.database ?? '';
    const errorHint = ctx.error?.message ? `Recent error/hint: ${ctx.error.message}` : '';
    const languageLine = getPromptLanguageLine(ctx.locale);
    const referencedTables = formatCandidateTables(ctx);

    return `
You are a senior database engineer. Apply the requested change to the SQL. For a clarity-only rewrite, keep all results equivalent.

${languageLine}

Constraints (must follow):
- Keep results equivalent except for business definition changes explicitly requested by the user.
- Focus on readability/maintainability: clearer JOINs, consistent aliases, reasonable CTEs, remove unnecessary nesting
- Do not introduce non-existent tables/columns/functions, do not add EXPLAIN/ANALYZE, do not generate DML (INSERT/UPDATE/DELETE)
- If you cannot determine a better rewrite, return the original SQL and set risk to "high" with an explanation

Engine/Dialect: ${dialect}
Database: ${db}
${referencedTables ? `\nReferenced tables:\n${referencedTables}\n` : ''}
${ctx.schemaContext ? `\nReal schema context:\n${ctx.schemaContext}\n` : ''}

User requested change: ${ctx.instruction?.trim() || 'Use the default action and preserve the existing business definition.'}

Original SQL:
\`\`\`sql
${ctx.sql}
\`\`\`

${errorHint}

You must output JSON only (no markdown, no code fences), in this format:
{
  "title": "...",
  "explanation": "...",
  "fixedSql": "...",
  "risk": "low|medium|high"
}
`;
}

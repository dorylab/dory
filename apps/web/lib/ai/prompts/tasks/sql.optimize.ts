import 'server-only';

import { getPromptLanguageLine } from '@/lib/ai/prompts/tasks/language';
import type { ActionContext } from '@/lib/copilot/action/types';
import { formatCandidateTables } from './candidate-tables';

export function buildOptimizePerformancePrompt(ctx: ActionContext) {
    const dialect = ctx.dialect ?? 'unknown';
    const db = ctx.database ?? '';
    const errorMessage = ctx.error?.message ?? '';
    const languageLine = getPromptLanguageLine(ctx.locale);
    const referencedTables = formatCandidateTables(ctx);

    return `
You are a senior database performance expert. Your goal is to improve SQL performance without changing results.

${languageLine}

Constraints (must follow):
- Keep results equivalent: rows/aggregations/order must not change
- For a direct aggregate over one table without redundant computation, keep the original SQL. Adding predicates or index hints can change results.
- Make only small necessary changes; avoid major rewrites
- Do not introduce non-existent tables/columns/indexes, do not add EXPLAIN/ANALYZE, do not generate DML (INSERT/UPDATE/DELETE)
- Prefer reducing full scans, repeated subqueries, and unnecessary computation; consolidate reusable filters
- If you are unsure, return the original SQL and set risk to "high" with an explanation

Engine/Dialect: ${dialect}
Database: ${db}
${referencedTables ? `\nReferenced tables:\n${referencedTables}\n` : ''}
${ctx.schemaContext ? `\nReal schema context:\n${ctx.schemaContext}\n` : ''}

Original SQL:
\`\`\`sql
${ctx.sql}
\`\`\`

${errorMessage ? `Recent error/hint: ${errorMessage}` : ''}

You must output JSON only (no markdown, no code fences), in this format:
{
  "title": "...",
  "explanation": "...",
  "fixedSql": "...",
  "risk": "low|medium|high"
}
`;
}

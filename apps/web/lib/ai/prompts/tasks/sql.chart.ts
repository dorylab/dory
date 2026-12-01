import 'server-only';

import { getPromptLanguageLine } from '@/lib/ai/prompts/tasks/language';
import type { ActionContext } from '@/lib/copilot/action/types';
import { formatCandidateTables } from './candidate-tables';

export function buildToAggregationPrompt(ctx: ActionContext) {
    const dialect = ctx.dialect ?? 'unknown';
    const db = ctx.database ?? '';
    const errorHint = ctx.error?.message ? `Recent error/hint: ${ctx.error.message}` : '';
    const languageLine = getPromptLanguageLine(ctx.locale);
    const referencedTables = formatCandidateTables(ctx);

    return `
You are a senior data analyst. Your goal is to convert SQL into an aggregated version by dimensions for charts/metrics.

${languageLine}

Constraints (must follow):
- Keep the original filters, time range, and JOIN logic; do not introduce non-existent tables/columns/functions
- An explicitly requested grand total must return exactly one row and one numeric measure without GROUP BY. Only add dimensions for a requested breakdown. For a breakdown prefer 1-3 group dimensions: time fields bucketed by day/week/month; categorical fields like status/region
- Metrics must be numeric/countable; use SUM/COUNT/AVG/MAX/MIN; if no suitable metric, return the original SQL and set risk to "high"
- Do not generate DML/DDL or add EXPLAIN/ANALYZE
- Result row count should be manageable; keep reasonable LIMIT/ORDER BY if needed
- For an already aggregated query preserve its grain, except for explicit changes requested by the user. Apply the requested metric to base rows before aggregation.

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

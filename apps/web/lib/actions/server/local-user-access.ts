import type { ActionId } from '@dory/actions';
import { z } from 'zod';

const localAnalysis = new Set<string>([
    'ai.fix-sql-error',
    'ai.optimize-performance',
    'ai.rewrite-sql',
    'ai.to-aggregation',
    'ai.tabTitle',
    'ai.schemaTags',
    'ai.schemaExplanations',
    'ai.tableStatsInsights',
    'ai.savedQueryMetadata',
    'chart.runAnalysis',
] satisfies ActionId[]);

const personalHistory = z.object({
    userId: z.string().min(1),
    connectionId: z.string().trim().min(1),
    sources: z.array(z.enum(['user_sql_console', 'console'])).min(1),
});

// The SQL sidebar reads the current user's console history through the same
// action as team-wide Query Audit. Only the personal query can run locally.
export function canRunLocalUserAction(action: string | undefined, userId: string, input: unknown) {
    if (action !== 'query.auditSearch') return Boolean(action && localAnalysis.has(action));
    const history = personalHistory.safeParse(input);
    return history.success && history.data.userId === userId;
}

import type { NextRequest } from 'next/server';
import type { ActionId } from '@dory/actions';
import { resolveDesktopCloudActionAccess, resolveDesktopOrganizationAccess } from '@/lib/server/authz/authz.desktop';
import { resolveActionRequest as resolveRequest } from './context.authoritative';
import { webActionRegistry } from './registry';

const guestAiActions = new Set([
    'ai.fix-sql-error',
    'ai.optimize-performance',
    'ai.rewrite-sql',
    'ai.to-aggregation',
    'ai.schemaTags',
    'ai.schemaExplanations',
    'ai.tabTitle',
    'ai.savedQueryMetadata',
    'ai.tableStatsInsights',
    'chart.runAnalysis',
]);

export function resolveActionRequest(req: NextRequest, routeActionId?: ActionId) {
    return resolveRequest(req, routeActionId, (actionId, organizationId, userId, guest) =>
        webActionRegistry.get(actionId as ActionId)?.desktopAuth === 'local-workspace' || (guest && guestAiActions.has(actionId ?? ''))
            ? resolveDesktopOrganizationAccess(organizationId, userId)
            : resolveDesktopCloudActionAccess(organizationId, userId),
    );
}

export { createMcpActionContext, type ResolvedActionRequest } from './context.authoritative';

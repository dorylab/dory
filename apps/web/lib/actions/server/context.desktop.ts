import type { NextRequest } from 'next/server';
import type { ActionId } from '@dory/actions';
import { resolveDesktopCloudActionAccess, resolveDesktopOrganizationAccess } from '@/lib/server/authz/authz.desktop';
import { resolveActionRequest as resolveRequest } from './context.authoritative';
import { webActionRegistry } from './registry';

export function resolveActionRequest(req: NextRequest, routeActionId?: ActionId) {
    return resolveRequest(req, routeActionId, (actionId, organizationId, userId) =>
        webActionRegistry.get(actionId as ActionId)?.desktopAuth === 'local-workspace'
            ? resolveDesktopOrganizationAccess(organizationId, userId)
            : resolveDesktopCloudActionAccess(organizationId, userId),
    );
}

export { createMcpActionContext, type ResolvedActionRequest } from './context.authoritative';

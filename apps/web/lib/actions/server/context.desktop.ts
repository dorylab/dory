import type { NextRequest } from 'next/server';
import type { ActionId } from '@dory/actions';
import { isLocalUser } from '@/lib/auth/local-user';
import { resolveDesktopCloudActionAccess, resolveDesktopOrganizationAccess } from '@/lib/server/authz/authz.desktop';
import { resolveActionRequest as resolveRequest } from './context.authoritative';
import { canRunLocalUserAction } from './local-user-access';
import { webActionRegistry } from './registry';

export function resolveActionRequest(req: NextRequest, routeActionId?: ActionId) {
    return resolveRequest(req, routeActionId, (actionId, organizationId, user, input) =>
        webActionRegistry.get(actionId as ActionId)?.desktopAuth === 'local-workspace' || (isLocalUser(user) && canRunLocalUserAction(actionId, user.id, input))
            ? resolveDesktopOrganizationAccess(organizationId, user.id)
            : resolveDesktopCloudActionAccess(organizationId, user.id),
    );
}

export { createMcpActionContext, type ResolvedActionRequest } from './context.authoritative';

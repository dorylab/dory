import type { NextRequest } from 'next/server';

import type { ActionContext, ActionId } from '@dory/actions';
import { getSessionFromRequest } from '@/lib/auth/session';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { resolveOrganizationAccess } from '@/lib/server/authz';
import type { McpAuthContext } from '@/lib/server/mcp/auth';
import type { WebActionServices } from './types';
import { createMcpActionContextFromAuth, createUserActionContext, parseActionRequestBody, type ResolvedActionRequest } from './context.shared';

export async function resolveActionRequest(
    req: NextRequest,
    routeActionId?: ActionId,
    resolveAccessForAction?: (
        action: string | undefined,
        organizationId: string,
        user: { id: string; isAnonymous?: boolean | null },
        input: unknown,
    ) => ReturnType<typeof resolveOrganizationAccess>,
): Promise<ResolvedActionRequest> {
    const body = await parseActionRequestBody(req);
    const session = await getSessionFromRequest(req);
    const user = session?.user;

    if (!user?.id) {
        throw Object.assign(new Error('Unauthorized'), { status: 401, code: 'UNAUTHORIZED' });
    }

    const userId = user.id;
    const organizationId = body.organizationId ?? resolveCurrentOrganizationId(session);
    if (!organizationId) {
        throw Object.assign(new Error('Missing organization context.'), { status: 401, code: 'MISSING_ORGANIZATION_CONTEXT' });
    }

    const access = resolveAccessForAction
        ? await resolveAccessForAction(routeActionId ?? body.actionId, organizationId, user, body.input)
        : await resolveOrganizationAccess(organizationId, userId);
    if (!access?.isMember) {
        throw Object.assign(new Error('Forbidden'), { status: 403, code: 'FORBIDDEN' });
    }

    return {
        body,
        ctx: await createUserActionContext({
            req,
            body,
            organizationId: access.organizationId,
            userId,
            access,
        }),
    };
}

export async function createMcpActionContext(context: McpAuthContext): Promise<ActionContext<WebActionServices>> {
    return createMcpActionContextFromAuth(context);
}

export type { ResolvedActionRequest };

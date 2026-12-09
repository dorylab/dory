import { getDBService } from '@dory/database';
import type { NextRequest } from 'next/server';
import { resolveOrganizationAccess } from '@/lib/server/authz';
import { getSessionFromRequest } from '@/lib/auth/session';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { brokerHeaders } from '@/lib/server/github-desktop-broker';
import { finishDesktopGitHub } from '@/lib/server/github-desktop';

export async function GET(req: NextRequest) {
    if (!isDesktopRuntime()) return new Response(null, { status: 404 });
    try {
        const session = await getSessionFromRequest(req);
        const userId = session?.user.id;
        const organizationId = resolveCurrentOrganizationId(session);
        if (!userId || !organizationId) return new Response('Sign in to Dory Desktop and try again.', { status: 401, headers: brokerHeaders });
        const access = await resolveOrganizationAccess(organizationId, userId);
        if (!access?.permissions.knowledge.manage) return new Response(null, { status: 403, headers: brokerHeaders });
        const url = await finishDesktopGitHub(await getDBService(), req, { userId, organizationId });
        return new Response(null, { status: 303, headers: { ...brokerHeaders, Location: url.href } });
    } catch {
        return new Response('GitHub authorization expired or could not be completed. Return to the knowledge base and connect GitHub again.', {
            status: 400,
            headers: brokerHeaders,
        });
    }
}

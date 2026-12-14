import { isDesktopRuntime } from '@dory/shared/runtime';
import type { NextRequest } from 'next/server';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { proxyCloudRequest, shouldProxyCloudRequest } from '@/lib/auth/auth-proxy';

const list = withOrganizationPermission('member.read', async ({ req, db, organizationId }) => {
    const params = req.nextUrl.searchParams;
    if (params.get('organizationId') !== organizationId) return Response.json({ message: 'Organization changed' }, { status: 409 });
    const offset = Number(params.get('offset') ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return Response.json({ message: 'Invalid offset' }, { status: 400 });
    return Response.json(await db.organizations.memberPage(organizationId, (params.get('search') ?? '').trim(), offset));
});

export function GET(req: NextRequest) {
    if (isDesktopRuntime()) return new Response(null, { status: 404 });
    return shouldProxyCloudRequest() ? proxyCloudRequest(req) : list(req);
}

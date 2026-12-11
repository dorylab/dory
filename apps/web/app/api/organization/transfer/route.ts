import { isDesktopRuntime } from '@dory/shared/runtime';
import type { NextRequest } from 'next/server';
import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { proxyCloudRequest, shouldProxyCloudRequest } from '@/lib/auth/auth-proxy';

const transfer = withOrganizationPermission('organization.transfer', async ({ req, db, organizationId, userId }) => {
    const body = await req.json().catch(() => null);
    if (typeof body?.memberId !== 'string' || body.organizationId !== organizationId) return Response.json({ message: 'Invalid transfer target' }, { status: 400 });
    const result = await db.organizations.transferOwnership(organizationId, userId, body.memberId);
    if (result !== 'transferred')
        return Response.json({ message: result === 'conflict' ? 'Check the active owner and target membership.' : 'Forbidden' }, { status: result === 'forbidden' ? 403 : 409 });
    return Response.json({ success: true });
});

export function POST(req: NextRequest) {
    if (isDesktopRuntime()) return new Response(null, { status: 404 });
    return shouldProxyCloudRequest() ? proxyCloudRequest(req) : transfer(req);
}

import { getSessionFromRequest } from '@/lib/auth/session';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { resolveOrganizationAccess } from '@/lib/server/authz';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';

// Main process only. Resolve the logged-in user's real organization on each operation.
export async function GET(req: NextRequest) {
    const secret = process.env.DORY_LOCAL_RUNTIME_SECRET;
    if (!isDesktopRuntime() || (secret ? req.headers.get('x-dory-runtime-secret') !== secret : process.env.NODE_ENV !== 'development')) return new Response(null, { status: 404 });
    const session = await getSessionFromRequest(req);
    const userId = session?.user?.id;
    const organizationId = resolveCurrentOrganizationId(session);
    if (!userId || !organizationId) return new Response(null, { status: 401 });
    const access = await resolveOrganizationAccess(organizationId, userId);
    const development = secret && req.nextUrl.searchParams.get('development') === '1';
    if (!access?.isMember || access.sourceScope === undefined || (access.sourceScope && !development) || !access.permissions.workspace.read || !access.permissions.connection.read)
        return new Response(null, { status: 403 });
    const { connection, data, workspace } = access.permissions;
    return Response.json(
        {
            userId,
            loginId: session.session.id,
            organizationId,
            slug: access.organization?.slug,
            read: data.read,
            sqlRead: !!access.permissions.sql?.read,
            sqlWrite: !!(access.sourceScope === null && access.permissions.sql?.read && access.permissions.sql.write),
            manage: workspace.write,
            create: connection.create,
            edit: connection.update,
            remove: connection.delete,
        },
        { headers: { 'Cache-Control': 'no-store' } },
    );
}

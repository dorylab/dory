import type { NextRequest } from 'next/server';
import { getDBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { getSessionFromRequest } from '@/lib/auth/session';
import { desktopSessionBinding } from '@/lib/auth/desktop-auth-snapshot';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { resolveOrganizationAccess } from '@/lib/server/authz';
import { connectionAction, readConnection, updateConnection } from '@/lib/server/report-sharing/connection';
import { deviceResponse, readSmallJson } from '@/lib/server/report-sharing/protocol';

function connection(req: NextRequest) {
    return deviceResponse(req, async () => {
        if (getRuntimeForServer() !== 'desktop') throw new DatabaseError('UNAVAILABLE', 404);
        const session = await getSessionFromRequest(req);
        const organizationId = resolveCurrentOrganizationId(session);
        if (!session || !organizationId) throw new DatabaseError('UNAVAILABLE', 401);
        const scope = { userId: session.user.id, organizationId };
        if (!(await resolveOrganizationAccess(organizationId, scope.userId))?.isMember) throw new DatabaseError('UNAVAILABLE', 403);
        const devices = (await getDBService()).reportShares.devices;
        if (req.method === 'GET') return readConnection(devices, scope);
        const action = connectionAction.parse(await readSmallJson(req));
        return updateConnection(devices, scope, desktopSessionBinding(req.headers) ?? session.session.id, action);
    });
}

export { connection as GET, connection as POST };

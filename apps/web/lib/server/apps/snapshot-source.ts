import { ActionError, hasActionScope, type ActionContext } from '@dory/actions';
import { verifiedSource } from '@dory/app-host/snapshot-source';
import { isServerAppsEnabled } from '@dory/shared/runtime';
import { includesSources } from '@dory/shared/types/source-scope';
import { hasSnapshotConsole, isPluginConnection } from '@getdory/app-protocol';
import type { WebActionServices } from '@/lib/actions/server/types';
import { getSessionFromRequest } from '@/lib/auth/session';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { resolveOrganizationAccess } from '../authz';
import { getAppHost } from './host';
import { active, permissions, type AppContext } from './service';

const denied = () => new ActionError('ACTION_FORBIDDEN', 'Snapshot source unavailable.');

export async function resolveSnapshotSource(ctx: ActionContext<WebActionServices>, connectionId: string) {
    const {
        access,
        actor,
        userId,
        organizationId,
        services: { req, db },
    } = ctx;
    const sid = req?.headers.get('x-dory-snapshot-session');
    const { workspace, sql, connection, data } = access.permissions;
    if (
        !req ||
        !sid ||
        sid.startsWith('dev_') ||
        !isPluginConnection(connectionId) ||
        actor.type !== 'user' ||
        !access.isMember ||
        access.sourceScope === undefined ||
        !includesSources(access.sourceScope, [connectionId]) ||
        !workspace?.read ||
        !sql?.read ||
        !connection?.read ||
        !data?.read ||
        !hasActionScope(actor.scopes, 'query:read')
    )
        throw denied();

    const auth = await getSessionFromRequest(req);
    const loginId = auth?.session.id;
    if (!loginId || auth.user.id !== userId || resolveCurrentOrganizationId(auth) !== organizationId) throw denied();
    const scope = { organizationId, userId };
    if (ctx.runtime === 'desktop') {
        const key = process.env.DORY_LOCAL_RUNTIME_SECRET;
        const proof = req.headers.get('x-dory-snapshot-proof');
        const source = key && proof && verifiedSource(key, { ...scope, loginId }, sid, proof);
        if (!source || source.id !== connectionId || access.sourceScope !== null) throw denied();
        return source;
    }
    if (!isServerAppsEnabled() || isAnonymousUser(auth.user)) throw denied();
    try {
        const app: AppContext = { scope, admin: false, loginId, host: await getAppHost(), db: db.apps, resolveAccess: resolveOrganizationAccess };
        const rights = await permissions(app);
        if (!rights.sqlRead || !rights.canRead(connectionId)) throw denied();
        const { session, row } = await active(app, rights, sid);
        if (row.id !== connectionId || !hasSnapshotConsole(session)) throw denied();
        return { id: row.id, name: row.name, driverId: row.driverId };
    } catch {
        throw denied();
    }
}

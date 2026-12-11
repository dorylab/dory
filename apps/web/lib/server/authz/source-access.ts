import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { SourceScope } from '@dory/shared/types/source-scope';

/** Used by operations that can also run outside an HTTP action, including AI tools. */
export async function currentSourceScope(db: DBService, team: string, actor: string): Promise<SourceScope | null> {
    if (isDesktopRuntime()) return null;
    const access = await db.organizations.resolveAccess(team, actor);
    if (access) return access.sourceScope;
    const principal = await db.mcp.getAgentPrincipal(team, actor);
    if (!principal?.enabled) throw new DatabaseError('Data source access denied.', 403);
    const issuer = await db.organizations.resolveAccess(team, principal.createdByUserId);
    if (!issuer?.permissions.data.read) throw new DatabaseError('Data source access denied.', 403);
    const scope = issuer.sourceScope;
    if (!principal.allowedConnectionIds) return scope;
    return { read: principal.allowedConnectionIds.filter(id => !scope || scope.read.includes(id)), write: [] };
}

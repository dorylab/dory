import type { DBService } from '@dory/database';
import { isPluginConnection } from '@getdory/app-protocol';
import type { AgentConnection } from '@/lib/work-documents/analysis-scope';
import type { OrganizationAccess } from './authz/types';

/** Resolve live plugin grants alongside built-in connections. A saved snapshot or
 * an unavailable plugin must never make a source selectable on its own. */
export async function listWorkSources(db: DBService, access: OrganizationAccess | null, requestedIds?: string[]): Promise<AgentConnection[]> {
    if (!access?.isMember || !access.permissions.connection.read) return [];
    const [native, plugins] = await Promise.all([
        !requestedIds || requestedIds.some(id => !isPluginConnection(id)) ? db.connections.list(access.organizationId) : [],
        (!requestedIds || requestedIds.some(isPluginConnection)) && access.permissions.work?.read && access.permissions.data.read
            ? import('./apps/work-agent').then(({ listWorkPlugins }) => listWorkPlugins(db, access))
            : [],
    ]);
    const sources: AgentConnection[] = [
        ...native
            .filter(({ connection }) => !isPluginConnection(connection.id))
            .map(({ connection: { id, name, type, database } }) => ({ id, name, type, defaultDatabase: database })),
        ...plugins.filter(item => isPluginConnection(item.id)).map(({ id, name, type }) => ({ id, name, type, plugin: true as const, defaultDatabase: null })),
    ];
    return sources.filter(({ id }) => (!requestedIds || requestedIds.includes(id)) && (!access.sourceScope || access.sourceScope.read.includes(id)));
}

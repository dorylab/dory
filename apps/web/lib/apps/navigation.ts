import { appId, canOpenView, isPluginConnection, type AppFeatures, type Manifest, type ConnectionAppManifest } from '@getdory/app-protocol';

import { includesSources } from '@dory/shared/types/source-scope';
import type { Connection } from '@dory/shared/types/connections';
import type { OrganizationAccessSummary } from '@/lib/organization/api';

export function canUseConnectionApp(
    manifest: Manifest,
    connection: Pick<Connection, 'type' | 'id'> & { organizationId?: string },
    access: Pick<OrganizationAccessSummary, 'organizationId' | 'sourceScope'>,
) {
    return (
        manifest.type === 'connection' &&
        (connection.organizationId === undefined || connection.organizationId === access.organizationId) &&
        access.sourceScope !== undefined &&
        includesSources(access.sourceScope, [connection.id]) &&
        manifest.target.drivers.some(driver => driver === connection.type)
    );
}

export function connectionAppPath(organization: string, connectionId: string, manifest: ConnectionAppManifest, viewId = manifest.workspace.defaultView) {
    return '/' + encodeURIComponent(organization) + '/' + encodeURIComponent(connectionId) + '/apps/' + manifest.id + '/' + encodeURIComponent(viewId);
}

// Driver sessions must never fall through to the server-backed SQL or management pages.
export function allowsConnectionPath(path: string, connectionId: string | undefined, enabled: boolean) {
    if (!connectionId) return true;
    const [, , id, page, view, extra] = path.split('/');
    if (!isPluginConnection(connectionId))
        return (
            page !== 'apps' ||
            (enabled && id === connectionId && appId.safeParse(view).success && !!extra && /^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(extra) && path.split('/').length === 6)
        );
    if (!enabled || id !== connectionId) return false;
    return page === 'apps' ? Boolean(view && /^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/.test(view) && !extra) : page === 'explorer' && !view;
}

export function appMenuViews(workspace: Manifest['workspace'], features: AppFeatures, sqlAuthorized = false) {
    return workspace.views.filter(view => canOpenView(view, features, sqlAuthorized));
}

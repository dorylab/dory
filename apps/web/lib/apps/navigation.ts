import { canOpenView, isPluginConnection, type Features, type Manifest } from '@dory/app-protocol';

// Driver sessions must never fall through to the server-backed SQL or management pages.
export function allowsConnectionPath(path: string, connectionId: string | undefined, desktop: boolean) {
    if (!connectionId) return true;
    const [, , id, page, view, extra] = path.split('/');
    if (!isPluginConnection(connectionId)) return page !== 'apps';
    if (!desktop || id !== connectionId) return false;
    return page === 'apps' ? Boolean(view && !extra) : page === 'explorer' && !view;
}

export function appMenuViews(workspace: Manifest['workspace'], features: Features, sqlAuthorized = false) {
    return workspace.views.filter(view => (workspace.mode === 'composed' || 'builtin' in view) && canOpenView(view, features, sqlAuthorized));
}

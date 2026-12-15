import { appId, canOpenView, isPluginConnection, type Features, type Manifest } from '@dory/app-protocol';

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

// Keep the signed manifest intact. Older driver UIs use the SDK context to decide who owns navigation.
export function workspaceMode(manifest: Manifest) {
    return manifest.driver ? 'composed' : manifest.workspace.mode;
}

export function appMenuViews(workspace: Manifest['workspace'], features: Features, sqlAuthorized = false) {
    return workspace.views.filter(view => canOpenView(view, features, sqlAuthorized));
}

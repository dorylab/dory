'use client';

import { createContext, Fragment, type ReactNode, useContext, useEffect, useState } from 'react';
import { supportsStandalone, canOpenSessionView, isPluginConnection, type AppSession } from '@getdory/app-protocol';
import { useAppsClient, useAppsEnabled } from '@/lib/apps/transport';
import { LoaderCircle, Unplug } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { useCurrentOrganizationAccess, useOrganizationContentPath } from '@/app/(app)/[organization]/components/organization-context';
import { sidebarNavigation } from '@/lib/apps/workspace';
import { allowsConnectionPath } from '@/lib/apps/navigation';
import { useAppError, useApps } from '@/lib/apps/client';
import { Button, buttonVariants } from '@/registry/new-york-v4/ui/button';

type Props = { connectionId: string; viewId: string; children: (session: AppSession) => ReactNode };

export function AppFailure({ error, retry }: { error: unknown; retry: () => void }) {
    const message = useAppError();
    const t = useTranslations('AppCenter');
    const { organization } = useParams<{ organization: string }>();
    const base = '/' + encodeURIComponent(organization);
    return (
        <div role="alert" className="m-auto flex max-w-md flex-col items-center gap-4 p-8 text-center">
            <Unplug className="size-6 text-muted-foreground" />
            <p className="text-sm">{message(error)}</p>
            <div className="flex gap-2">
                <Button variant="outline" onClick={retry}>
                    {t('retry')}
                </Button>
                <Link href={base + '/apps'} className={buttonVariants()}>
                    {t('title')}
                </Link>
            </div>
        </div>
    );
}

type SessionState = { scope: string; session?: AppSession; error?: Error };
const PluginSession = createContext<{ navigation?: ReturnType<typeof sidebarNavigation>; session?: AppSession; error?: Error; retry: () => void } | null>(null);

export function usePluginSession() {
    const value = useContext(PluginSession);
    if (!value) throw new Error('Missing PluginSessionProvider');
    return value;
}

// Authorization is page-specific. Only the sidebar can persist across a page transition.
export function PluginSessionProvider({ children }: { children: ReactNode }) {
    const {
        connectionId,
        viewId: parent,
        extensionViewId,
        standaloneAppId,
    } = useParams<{ connectionId?: string; viewId?: string; extensionViewId?: string; standaloneAppId?: string }>();
    const path = useOrganizationContentPath();
    const enabled = useAppsEnabled();
    const bridge = useAppsClient();
    const apps = useApps();
    const access = useCurrentOrganizationAccess();
    const user = access.isSuccess ? access.data : undefined;
    const permissions = user?.permissions;
    const [attempt, setAttempt] = useState(0);
    const [state, setState] = useState<SessionState>();
    const [sidebar, setSidebar] = useState<{ key: string; navigation: ReturnType<typeof sidebarNavigation> }>();
    const sidebarKey = JSON.stringify([user?.organizationId, user?.userId, connectionId, standaloneAppId, attempt, permissions?.sql?.read]);
    const extensionAppId = extensionViewId ? parent : undefined;
    const extension = !!extensionViewId && !!parent && !!connectionId && !isPluginConnection(connectionId);
    const standaloneView = standaloneAppId ? parent : undefined;
    const installed = standaloneAppId
        ? apps.data?.installed.find(
              app =>
                  app.enabled && app.manifest.id === standaloneAppId && supportsStandalone(app.manifest) && app.manifest.workspace.views.some(view => view.id === standaloneView),
          )
        : extension
          ? apps.data?.installed.find(app => app.enabled && app.manifest.id === parent && app.manifest.type === 'connection')
          : undefined;
    const backendPage = !extension && isPluginConnection(connectionId) ? (parent ?? (path.endsWith('/sql-console') ? 'dory.sql-console' : undefined)) : undefined;
    const scope =
        user &&
        permissions?.workspace.read &&
        permissions.connection.read &&
        permissions.data.read &&
        (standaloneAppId ? installed && bridge?.openStandalone : isPluginConnection(connectionId) || installed) &&
        allowsConnectionPath(path, connectionId, enabled)
            ? JSON.stringify([sidebarKey, installed?.manifest.id, installed?.manifest.version, installed?.activationId, extensionViewId, backendPage, standaloneView])
            : undefined;

    useEffect(() => {
        if (!scope || !bridge) return;
        const opening =
            standaloneAppId && standaloneView
                ? bridge.openStandalone?.(standaloneAppId, standaloneView)
                : connectionId
                  ? extensionViewId && extensionAppId
                      ? bridge.openExtension(connectionId, extensionAppId, extensionViewId)
                      : bridge.open(connectionId, backendPage)
                  : undefined;
        if (!opening) return;
        let disposed = false;
        let id: string | undefined;

        const fail = (reason: string) => setState({ scope, error: new Error(reason) });
        const unsubscribe = bridge.onEvent(event => {
            if (event.type === 'closed' && id === event.sessionId) fail(event.reason);
        });
        const timeout = setTimeout(() => {
            disposed = true;
            fail('DRIVER_TIMEOUT');
        }, 35000);
        void opening
            .then(session => {
                clearTimeout(timeout);
                id = session.sessionId;
                if (
                    disposed ||
                    (standaloneAppId
                        ? !session.standalone || session.manifest.id !== standaloneAppId || session.manifest.version !== installed?.manifest.version
                        : session.connection.id !== connectionId || session.standalone) ||
                    (!extensionViewId && session.manifest.type !== 'datasource') ||
                    (extensionViewId &&
                        (session.manifest.type !== 'connection' || session.manifest.id !== extensionAppId || session.manifest.version !== installed?.manifest.version))
                ) {
                    void bridge.close(id).catch(() => {});
                    if (!disposed) fail('FORBIDDEN');
                    return;
                }
                setSidebar({ key: sidebarKey, navigation: sidebarNavigation(session) });
                setState({ scope, session });
            })
            .catch(reason => {
                clearTimeout(timeout);
                if (!disposed) fail(String(reason));
            });
        return () => {
            disposed = true;
            clearTimeout(timeout);
            unsubscribe();
            if (id) void bridge.close(id).catch(() => {});
            setState(previous => (previous?.scope === scope ? undefined : previous));
        };
    }, [connectionId, scope, sidebarKey, bridge, standaloneAppId, standaloneView, backendPage, extensionAppId, extensionViewId, installed?.manifest.version]);

    const current = state?.scope === scope ? state : undefined;
    const snapshot = apps.data;
    const record = snapshot?.connections.find(item => item.id === connectionId);
    const revoked =
        snapshot?.capabilities?.runtime === 'server' &&
        current?.session &&
        !extension &&
        (!record ||
            record.available === false ||
            record.configVersion !== current.session.connection.configVersion ||
            !snapshot.installed.some(app => app.enabled && app.manifest.id === record.appId && app.manifest.version === current.session?.manifest.version));
    const error =
        current?.error ??
        ('denied' in apps ? apps.error : undefined) ??
        (revoked ? new Error('SESSION_CLOSED') : undefined) ??
        ((standaloneAppId || extension) && (!enabled || access.isError || apps.isError || (access.isSuccess && !apps.isLoading && (!scope || !bridge)))
            ? new Error('FORBIDDEN')
            : undefined) ??
        (connectionId && isPluginConnection(connectionId) && (!scope || (typeof window !== 'undefined' && !bridge)) ? new Error('FORBIDDEN') : undefined);
    const menu = sidebar?.key === sidebarKey && scope && !error && !extension ? sidebar.navigation : undefined;
    // While opening, discard any previous menu if the app or connection was removed, changed or disabled.
    const outdated =
        menu &&
        !current?.session &&
        snapshot &&
        ((!menu.standalone && (!record || record.available === false || record.configVersion !== menu.connection.configVersion || record.appId !== menu.manifest.id)) ||
            !snapshot.installed.some(app => app.enabled && app.manifest.id === menu.manifest.id && app.manifest.version === menu.manifest.version));
    const navigation = outdated ? undefined : menu;
    return (
        <PluginSession.Provider value={{ navigation, session: error ? undefined : current?.session, error, retry: () => setAttempt(n => n + 1) }}>
            {children}
        </PluginSession.Provider>
    );
}

export function PluginSessionBoundary({ connectionId, viewId, children }: Props) {
    const { session, error, retry } = usePluginSession();
    if (error) return <AppFailure retry={retry} error={error} />;
    if (!session || session.connection.id !== connectionId) return <LoaderCircle role="status" className="m-auto size-5 animate-spin text-muted-foreground" />;
    const view = session.manifest.workspace.views.find(v => ('builtin' in v ? v.builtin === viewId : v.id === viewId));
    if (!view || !canOpenSessionView(view, session)) return <AppFailure retry={retry} error="FORBIDDEN" />;
    return <Fragment key={session.sessionId + ':' + viewId}>{children(session)}</Fragment>;
}

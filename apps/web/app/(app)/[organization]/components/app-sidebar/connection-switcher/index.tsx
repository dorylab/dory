'use client';

import { useEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQueryState } from 'nuqs';
import { useSetAtom } from 'jotai';
import type { User } from 'better-auth';
import { useTranslations } from 'next-intl';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ConnectionListItem } from '@dory/shared/types/connections';
import { usePluginSession } from '@/components/app-workspace/session';
import { workspaceEntry } from '@/lib/apps/workspace';
import type { AppPreview } from '@/lib/apps/http';
import { useApps, useOpenAppConnection } from '@/lib/apps/client';
import { setActiveOrganization } from '@/lib/organization/api';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { useCurrentOrganizationAccess } from '../../organization-context';
import { useConnections } from '../../../connections/hooks/use-connections';
import { useConnectionCheck, useConnectConnection } from '../../../connections/hooks/use-connect-connection';
import { connectionOpenAtom, connectionStatusAtom, connectionListLoadingAtom, connectionSwitchingAtom } from '../../../connections/states';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { DesktopSourceDirectory } from './desktop-source-directory';
import { OrganizationDirectory, type DirectoryOrganization } from './organization-directory';

// Mount per source so nuqs reads the new URL's identity on the first render.
function RouteConnection({ connection, connectRoute }: { connection: ConnectionListItem; connectRoute: ReturnType<typeof useConnectConnection>['mutate'] }) {
    const [requestedIdentity] = useQueryState('identityId');
    const t = useTranslations('Connections');
    const attempted = useRef<{ key: string } | null>(null);
    useEffect(
        () => () => {
            attempted.current = null;
        },
        [],
    );
    useEffect(() => {
        const identities = connection.identities.filter(item => item.enabled !== false && item.status !== 'disabled');
        const identity = requestedIdentity ? identities.find(item => item.id === requestedIdentity) : (identities.find(item => item.isDefault) ?? identities[0]);
        const key = JSON.stringify([requestedIdentity, identity?.id, connection.connection.configVersion, connection.connection.updatedAt, identity?.updatedAt]);
        if (attempted.current?.key === key) return;
        const attempt = { key };
        attempted.current = attempt;
        if ((requestedIdentity || connection.identities.length > 0) && !identity) {
            toast.error(t('Connection failed'));
            return;
        }
        connectRoute({ payload: connection, identityId: identity?.id, isCurrentRoute: () => attempted.current === attempt });
    }, [connection, requestedIdentity, connectRoute, t]);

    return null;
}

export function ConnectionSwitcher({ user }: { user: User | null }) {
    const { organization, connectionId } = useParams<{ organization: string; connectionId?: string }>();
    const [requestedIdentity] = useQueryState('identityId');
    const access = useCurrentOrganizationAccess();
    const permissions = access.isSuccess ? access.data.permissions : undefined;
    const current = access.isSuccess ? access.data.organization : null;
    const desktop = isDesktopRuntime();
    const [open, setMenuOpen] = useState(false);
    const canListConnections = Boolean((connectionId || open) && permissions?.connection.read && permissions.workspace.read);
    const connections = useConnections(undefined, canListConnections);
    const apps = useApps();
    const { navigation: session, error: sessionError } = usePluginSession();
    const openApp = useOpenAppConnection();
    const connection = canListConnections && connections.data?.find(item => item.connection.id === connectionId);
    const { mutate: connectRoute } = useConnectConnection();
    const checkConnection = useConnectionCheck();
    const router = useRouter();
    const setCurrentConnection = useSetAtom(currentConnectionAtom);
    const setStatus = useSetAtom(connectionStatusAtom);
    const setOpen = useSetAtom(connectionOpenAtom);
    const setListLoading = useSetAtom(connectionListLoadingAtom);
    const setSwitching = useSetAtom(connectionSwitchingAtom);
    useEffect(() => {
        setListLoading(access.isPending || connections.isLoading);
    }, [access.isPending, connections.isLoading, setListLoading]);

    const activate = useMutation({
        mutationFn: async ({
            team,
            source,
            identityId,
            page,
            plugin,
        }: {
            plugin?: AppPreview;
            team: DirectoryOrganization;
            source?: ConnectionListItem;
            identityId?: string;
            page?: string;
        }) => {
            const root = '/' + encodeURIComponent(team.slug || team.id);
            const path = plugin
                ? workspaceEntry(root + '/' + encodeURIComponent(plugin.id) + '/apps/' + encodeURIComponent(plugin.viewId))
                : source && page
                  ? root + '/' + encodeURIComponent(source.connection.id) + '/' + page
                  : page === 'connections'
                    ? root + '/connections'
                    : root;
            const destination = identityId && !plugin ? path + '?identityId=' + encodeURIComponent(identityId) : path;
            if (team.id !== current?.id) {
                await setActiveOrganization({ organizationId: team.id });
                window.location.assign(destination);
            } else if (plugin) {
                setSwitching(null);
                setCurrentConnection(null);
                router.push(destination);
            } else if (source && page) {
                // Validate first, but only publish the connection once its route is active.
                await checkConnection(source, identityId, () => setSwitching({ connectionId: source.connection.id, startedAt: Date.now() }));
                if (connectionId === source.connection.id && (requestedIdentity ?? undefined) === identityId) {
                    connectRoute({ payload: source, identityId });
                    setSwitching(null);
                }
                router.push(destination);
            } else {
                router.push(destination);
            }
            setMenuOpen(false);
        },
        onError: error => {
            setSwitching(null);
            toast.error(error.message);
        },
    });

    const createConnection = () => {
        setMenuOpen(false);
        setStatus('New');
        setCurrentConnection(null);
        setOpen(true);
    };
    const route = connection && <RouteConnection key={connection.connection.id} connection={connection} connectRoute={connectRoute} />;
    if (desktop) {
        const page = permissions?.sql?.read ? 'sql-console' : permissions?.data?.read ? 'explorer' : permissions?.work?.read ? 'chatbot' : undefined;
        const plugins = canListConnections ? (apps.data?.connections ?? []) : [];
        const active = session?.manifest.type === 'datasource' ? session.connection : undefined;
        return (
            <>
                {route}
                <DesktopSourceDirectory
                    sources={canListConnections ? (connections.data ?? []) : []}
                    pluginSources={active ? [active, ...plugins.filter(plugin => plugin.id !== active.id)] : plugins}
                    pluginDriver={source => {
                        const app = session?.connection.appId === source.appId ? session : apps.data?.installed.find(item => item.manifest.id === source.appId);
                        return { type: app?.manifest.type === 'datasource' ? app.manifest.driver.name : source.driverId, icon: app?.icon };
                    }}
                    pluginStatus={active ? 'ok' : sessionError ? 'error' : 'unknown'}
                    canOpenPlugin={Boolean(permissions?.data.read)}
                    onChoosePlugin={source => {
                        setMenuOpen(false);
                        if (source.id === active?.id) return;
                        openApp(
                            source,
                            apps.data?.installed.find(item => item.manifest.id === source.appId),
                        );
                    }}
                    sourceId={connectionId}
                    open={open}
                    busy={activate.isPending}
                    loading={access.isPending || connections.isLoading}
                    error={access.error ?? connections.error}
                    canCreate={Boolean(permissions?.connection.create)}
                    canOpen={Boolean(current && page)}
                    onOpenChange={next => {
                        setMenuOpen(next);
                        if (next && apps.isError) void apps.refetch();
                    }}
                    onWorkspace={() => router.push('/' + encodeURIComponent(organization) + '/connections')}
                    onChoose={(source, identityId) => {
                        if (current && page)
                            activate.mutate({ team: { id: current.id, slug: current.slug || current.id, name: current.name || current.id }, source, identityId, page });
                    }}
                    onCreate={createConnection}
                />
            </>
        );
    }
    return (
        <>
            {route}
            <OrganizationDirectory
                user={user}
                current={current}
                currentDirectory={{ permissions, sources: canListConnections ? connections.data : undefined, error: connections.error }}
                currentSourceId={connectionId}
                currentSource={session?.connection.name ?? (connection ? connection.connection.name : null)}
                open={open}
                onOpenChange={setMenuOpen}
                busy={activate.isPending}
                onChoose={(team, source, identityId, page, plugin) => activate.mutate({ team, source, identityId, page, plugin })}
                onCreateConnection={createConnection}
            />
        </>
    );
}

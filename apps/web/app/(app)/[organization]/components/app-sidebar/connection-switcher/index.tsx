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
import { useConnectConnection } from '../../../connections/hooks/use-connect-connection';
import { connectionOpenAtom, connectionStatusAtom, connectionListLoadingAtom, connectionSwitchingAtom } from '../../../connections/states';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { DesktopSourceDirectory } from './desktop-source-directory';
import { OrganizationDirectory, type DirectoryOrganization } from './organization-directory';

export function ConnectionSwitcher({ user }: { user: User | null }) {
    const { organization, connectionId } = useParams<{ organization: string; connectionId?: string }>();
    const [requestedIdentity] = useQueryState('identityId');
    const access = useCurrentOrganizationAccess();
    const permissions = access.isSuccess ? access.data.permissions : undefined;
    const current = access.isSuccess ? access.data.organization : null;
    const desktop = isDesktopRuntime();
    const [open, setMenuOpen] = useState(false);
    const canListConnections = Boolean((connectionId || (desktop && open)) && permissions?.connection.read && permissions.workspace.read);
    const connections = useConnections(undefined, canListConnections);
    const apps = useApps();
    const { navigation: session, error: sessionError } = usePluginSession();
    const openApp = useOpenAppConnection();
    const connection = canListConnections && connections.data?.find(item => item.connection.id === connectionId);
    const { mutate: connectRoute, mutateAsync: connectSource } = useConnectConnection();
    const attempted = useRef<{ organization: string; connectionId: string; identityId: string | null } | null>(null);
    const router = useRouter();
    const t = useTranslations('Connections');
    const setCurrentConnection = useSetAtom(currentConnectionAtom);
    const setStatus = useSetAtom(connectionStatusAtom);
    const setOpen = useSetAtom(connectionOpenAtom);
    const setListLoading = useSetAtom(connectionListLoadingAtom);
    const setSwitching = useSetAtom(connectionSwitchingAtom);
    useEffect(() => {
        setListLoading(access.isPending || connections.isLoading);
    }, [access.isPending, connections.isLoading, setListLoading]);

    useEffect(() => {
        if (!connection) {
            attempted.current = null;
            return;
        }
        const previous = attempted.current;
        if (previous?.organization === organization && previous.connectionId === connection.connection.id && (!requestedIdentity || previous.identityId === requestedIdentity))
            return;
        attempted.current = { organization, connectionId: connection.connection.id, identityId: requestedIdentity };
        const identities = connection.identities.filter(item => item.enabled !== false && item.status !== 'disabled');
        const identity = requestedIdentity ? identities.find(item => item.id === requestedIdentity) : (identities.find(item => item.isDefault) ?? identities[0]);
        if ((requestedIdentity || connection.identities.length > 0) && !identity) {
            toast.error(t('Connection failed'));
            return;
        }
        connectRoute({ payload: connection, identityId: identity?.id, navigateToConsole: false, setCurrentImmediately: false });
    }, [connection, organization, requestedIdentity, connectRoute, t]);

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
                setSwitching({ connectionId: source.connection.id, startedAt: Date.now() });
                await connectSource({ payload: source, identityId, navigateToConsole: false, setCurrentImmediately: false });
                attempted.current = { organization, connectionId: source.connection.id, identityId: identityId || null };
                router.push(destination);
            } else {
                router.push(destination);
            }
            setMenuOpen(false);
        },
        onError: (error, { team, source }) => {
            setSwitching(null);
            if (team.id !== current?.id || !source) toast.error(error.message);
        },
    });

    const createConnection = () => {
        setMenuOpen(false);
        setStatus('New');
        setCurrentConnection(null);
        setOpen(true);
    };
    if (desktop) {
        const page = permissions?.sql?.read ? 'sql-console' : permissions?.data?.read ? 'explorer' : permissions?.work?.read ? 'chatbot' : undefined;
        const plugins = canListConnections ? (apps.data?.connections ?? []) : [];
        const active = session?.manifest.type === 'datasource' ? session.connection : undefined;
        return (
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
        );
    }
    return (
        <OrganizationDirectory
            user={user}
            current={current}
            currentSourceId={connectionId}
            currentSource={session?.connection.name ?? (connection ? connection.connection.name : null)}
            open={open}
            onOpenChange={setMenuOpen}
            busy={activate.isPending}
            onChoose={(team, source, identityId, page, plugin) => activate.mutate({ team, source, identityId, page, plugin })}
            onCreateConnection={createConnection}
        />
    );
}

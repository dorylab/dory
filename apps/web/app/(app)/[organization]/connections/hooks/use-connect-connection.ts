'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { useSetAtom } from 'jotai';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import posthog from 'posthog-js';

import { writeSqlConsoleTableHandoff } from '@/lib/client/sql-console-handoff';
import type { OpenedFile } from '@dory/shared/types/local-files';
import { useCurrentOrganizationAccess } from '../../components/organization-context';
import { connectConnection } from '../api';
import { connectionLoadingAtom, connectionsAtom, searchResultAtom } from '../states';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import type { ResponseObject } from '@dory/shared';
import type { ConnectionListItem } from '@dory/shared/types/connections';

const CONNECTIONS_QUERY_KEY = ['connections'] as const;

type ConnectParams = {
    payload: ConnectionListItem;
    navigateToConsole?: boolean;
    preview?: OpenedFile;
    identityId?: string | null;
    isCurrentRoute?: () => boolean;
};

function makeLoadingKey(connectionId: string, identityId?: string | null) {
    return identityId ? `${connectionId}:${identityId}` : connectionId;
}

function resolveTeamId(paramsTeam: unknown, pathname: string | null): string | null {
    const paramValue = Array.isArray(paramsTeam) ? paramsTeam[0] : paramsTeam;
    if (typeof paramValue === 'string' && paramValue.length > 0) {
        return paramValue;
    }

    if (!pathname) return null;

    const segments = pathname.split('/').filter(Boolean);
    return segments[0] ?? null;
}

type ConnectResponseData = {
    needsLocalFilesRefresh?: boolean;
    lastCheckStatus?: 'ok' | 'error' | 'unknown';
    lastCheckAt?: string | Date | null;
    lastCheckLatencyMs?: number | null;
    lastCheckError?: string | null;
};

function withConnectedStatus(payload: ConnectionListItem, data: ConnectResponseData | null | undefined): ConnectionListItem {
    const checkedAt = data?.lastCheckAt ?? new Date().toISOString();
    return {
        ...payload,
        connection: {
            ...payload.connection,
            lastCheckStatus: data?.lastCheckStatus ?? 'ok',
            lastCheckAt: checkedAt instanceof Date ? checkedAt : new Date(checkedAt),
            lastCheckLatencyMs: typeof data?.lastCheckLatencyMs === 'number' ? data.lastCheckLatencyMs : payload.connection.lastCheckLatencyMs,
            lastCheckError: data?.lastCheckError ?? null,
        },
    };
}

function updateConnectionListItem(list: ConnectionListItem[] | undefined, updated: ConnectionListItem) {
    return (list ?? []).map(item => (item.connection.id === updated.connection.id ? { ...item, ...updated } : item));
}

export function useConnectionCheck() {
    const client = useQueryClient();
    const { data: access } = useCurrentOrganizationAccess();
    const t = useTranslations('Connections');

    return async (payload: ConnectionListItem, identityId?: string | null, onCheck?: () => void) => {
        const { id, configVersion, updatedAt } = payload.connection;
        if (!id) throw new Error(t('Missing connection id'));
        if (!access) throw new Error(t('Connection failed'));
        const identity = payload.identities.find(item => (identityId ? item.id === identityId : item.isDefault));
        const selectedId = identityId ?? identity?.id;
        return client.fetchQuery({
            queryKey: ['connection-check', access.organizationId, access.userId, id, selectedId, configVersion, updatedAt, identity?.updatedAt],
            queryFn: () => {
                onCheck?.();
                return connectConnection(id, selectedId);
            },
            meta: { silentError: true },
            staleTime: 5 * 60_000,
            retry: false,
        });
    };
}

export function useConnectConnection() {
    const check = useConnectionCheck();
    const { data: access } = useCurrentOrganizationAccess();
    const router = useRouter();
    const queryClient = useQueryClient();
    const pathname = usePathname();
    const params = useParams();
    const t = useTranslations('Connections');
    const organizationId = resolveTeamId(params?.organization, pathname);

    const setConnectLoadings = useSetAtom(connectionLoadingAtom);
    const setCurrentConnection = useSetAtom(currentConnectionAtom);
    const setConnections = useSetAtom(connectionsAtom);
    const setSearchResult = useSetAtom(searchResultAtom);

    return useMutation<ResponseObject<ConnectResponseData>, Error, ConnectParams>({
        mutationFn: ({ payload, identityId }) => check(payload, identityId),
        onMutate: ({ payload, identityId }) => {
            setConnectLoadings((prev: Record<string, boolean> = {}) => ({
                ...prev,
                [makeLoadingKey(payload.connection.id, identityId)]: true,
            }));
        },
        onSuccess: (res, { payload, navigateToConsole, preview, isCurrentRoute }) => {
            if (isCurrentRoute && !isCurrentRoute()) return;
            if (res.data?.needsLocalFilesRefresh) {
                const canRefresh = access?.permissions.imports.run && (access.sourceScope === null || access.sourceScope?.write.includes(payload.connection.id));
                toast.info(canRefresh ? t('OpenFilesLegacy') : t('OpenFilesAskOwner'), { id: `open-files-${payload.connection.id}`, duration: 9000 });
            }
            const connectedPayload = withConnectedStatus(payload, res.data);
            setCurrentConnection(connectedPayload);
            queryClient.setQueryData<ConnectionListItem[]>(CONNECTIONS_QUERY_KEY, list => updateConnectionListItem(list, connectedPayload));
            setConnections(list => updateConnectionListItem(list, connectedPayload));
            setSearchResult(list => (list ? updateConnectionListItem(list, connectedPayload) : list));
            posthog.capture('connection_opened', {
                connection_type: payload.connection.type,
                connection_id: payload.connection.id,
            });
            if (navigateToConsole && organizationId) {
                if (preview && preview.connectionId === payload.connection.id) {
                    const database =
                        payload.connection.path
                            ?.split(/[\\/]/)
                            .pop()
                            ?.replace(/\.duckdb$/i, '') || 'workspace';
                    try {
                        writeSqlConsoleTableHandoff({ ...preview, kind: 'open-table', database });
                    } catch {
                        // The connection can still open when session storage is unavailable.
                        toast.info(t('Files.Retry'));
                    }
                }
                router.push(`/${organizationId}/${payload.connection.id}/sql-console`);
            }
        },
        onError: (error, { isCurrentRoute }) => {
            if (isCurrentRoute && !isCurrentRoute()) return;
            posthog.capture('connection_open_failed', {
                error: (error as Error)?.message,
            });
            toast.error((error as Error)?.message || t('Connection failed'));
        },
        onSettled: (_res, _error, { payload, identityId }) => {
            if (!payload?.connection?.id) return;
            setConnectLoadings((prev: Record<string, boolean> = {}) => {
                const next = { ...prev };
                delete next[makeLoadingKey(payload.connection.id, identityId)];
                return next;
            });
        },
    });
}

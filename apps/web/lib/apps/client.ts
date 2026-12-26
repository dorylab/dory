'use client';

import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { connectionSwitchingAtom } from '@/app/(app)/[organization]/connections/states';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { useSetAtom } from 'jotai';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { workspaceEntry } from './workspace';
import { applyJobEvent } from './catalog';
import { appEntry, type AppSnapshot, type InstalledApp, type PluginConnection } from '@getdory/app-protocol';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { useAppsClient, useServerApps } from './transport';

export const appsKey = ['apps'] as const;

export function useApps(poll = false) {
    const bridge = useAppsClient();
    const server = useServerApps();
    const access = useCurrentOrganizationAccess();
    const scope =
        access.isSuccess && (server?.platformAdmin || (access.data.permissions.workspace.read && (server || access.data.permissions.connection.read))) ? access.data : undefined;
    const snapshot = useQuery({
        queryKey: [...appsKey, scope?.organizationId, scope?.userId],
        enabled: Boolean(bridge && scope),
        queryFn: bridge ? () => bridge.list() : skipToken,
        refetchInterval: server && poll ? query => (!query.state.error && (query.state.data?.jobs?.length || query.state.data?.probe) ? 750 : false) : false,
        refetchIntervalInBackground: true,
        networkMode: 'always',
        // A read started before a navigation can fail the main process pathname check.
        retry: (count, error) => count === 0 && error.message.endsWith('SESSION_CLOSED'),
        staleTime: 30000,
    });
    // A background refresh normally retains stale data. Never show an old
    // connection list or administrator controls after losing authorization.
    if (server && snapshot.isError && ['UNAUTHORIZED', 'FORBIDDEN'].includes(snapshot.error.message)) {
        return { ...snapshot, data: undefined, denied: true };
    }
    return snapshot;
}

type InstallFailures = Record<string, string | undefined>;
const failuresKey = (userId?: string) => ['desktop-app-failures', userId] as const;

// A renderer reload drops mutation observers. Keep failures from running jobs visible for retry.
export function useInstallFailures(userId?: string) {
    return useQuery<InstallFailures>({ queryKey: failuresKey(userId), queryFn: skipToken }).data;
}

// Subscribe once in the organization shell, including when App Center is closed.
export function useAppEvents() {
    const client = useQueryClient();
    const { data: access } = useCurrentOrganizationAccess();
    const userId = access?.userId;
    useEffect(() => {
        if (!isDesktopRuntime() || !window.doryApps) return;
        return window.doryApps.onEvent(event => {
            if (userId && (event.type === 'job' || event.type === 'settled')) {
                if (event.type === 'settled' || event.job.phase === 'preparing') {
                    const id = event.type === 'job' ? event.job.appId : event.appId;
                    client.setQueryData<InstallFailures>(failuresKey(userId), previous => ({
                        ...previous,
                        [id]: event.type === 'settled' ? event.error : undefined,
                    }));
                }
                // Installations are local to a user, connections are scoped to a single organization.
                client.setQueriesData<AppSnapshot>(
                    { queryKey: appsKey, predicate: query => query.queryKey[2] === userId },
                    snapshot => snapshot && { ...snapshot, jobs: applyJobEvent(snapshot.jobs, event) },
                );
            }
            if (event.type === 'changed' || event.type === 'settled') {
                void client.invalidateQueries({ queryKey: appsKey });
                void client.invalidateQueries({ queryKey: ['data-agent'] });
                void client.invalidateQueries({ queryKey: ['work-writes'] });
            }
        });
    }, [client, userId]);
}

export function useOpenAppConnection() {
    const router = useRouter();
    const { organization } = useParams<{ organization: string }>();
    const setSwitching = useSetAtom(connectionSwitchingAtom);
    const setCurrent = useSetAtom(currentConnectionAtom);
    return (connection: PluginConnection, installed?: InstalledApp) => {
        setSwitching(null);
        setCurrent(null);
        router.push(installed?.enabled ? workspaceEntry(appEntry(organization, connection, installed), installed.manifest) : '/' + encodeURIComponent(organization) + '/apps');
    };
}

const errorKeys = {
    CONFLICT: 'conflict',
    APP_HOST_UNAVAILABLE: 'hostFailed',
    UNAUTHORIZED: 'denied',
    DRIVER_UNAVAILABLE: 'driverFailed',
    DRIVER_INCOMPATIBLE: 'incompatible',
    DRIVER_CRASHED: 'driverFailed',
    DRIVER_TIMEOUT: 'timeout',
    QUERY_TIMEOUT: 'timeout',
    DRIVER_STOPPED: 'driverFailed',
    AUTH_FAILED: 'authFailed',
    TLS_FAILED: 'tlsFailed',
    NETWORK_UNREACHABLE: 'networkFailed',
    CREDENTIALS_UNAVAILABLE: 'credentialsUnavailable',
    SQL_OUTCOME_UNKNOWN: 'sqlOutcomeUnknown',
    SQL_ERROR: 'sqlFailed',
    REMOTE_SERVER_INCOMPATIBLE: 'remoteServerIncompatible',
    SQL_READ_ONLY: 'sqlReadOnly',
    ACCESS_DENIED: 'remoteDenied',
    RESULT_ROW_TOO_LARGE: 'tooLarge',
    RESULT_SCHEMA_TOO_LARGE: 'tooLarge',
    DRIVER_ERROR: 'driverFailed',
    DIRECTORY_NOT_FOUND: 'directoryMissing',
    DIRECTORY_DENIED: 'directoryDenied',
    INVALID_DIRECTORY: 'directoryInvalid',
    SESSION_CLOSED: 'closed',
    INVALID_REQUEST: 'invalidRequest',
    FORBIDDEN: 'denied',
    CANCELLED: 'cancelled',
    MESSAGE_TOO_LARGE: 'tooLarge',
    APP_DISABLED: 'disabled',
    APP_MISSING: 'missing',
    CATALOG_UNAVAILABLE: 'catalogUnavailable',
    INCOMPATIBLE: 'incompatible',
    VERIFICATION_FAILED: 'verificationFailed',
    APP_BUSY: 'busy',
    APP_INSTALL_TIMEOUT: 'installTimeout',
    APP_INSTALL_FAILED: 'installFailed',
    APP_HEALTH_FAILED: 'healthFailed',
    LOCAL_BUILD_REQUIRED: 'localBuildRequired',
    LOCAL_ID_REQUIRED: 'localIdRequired',
    LOCAL_APP_MISMATCH: 'localMismatch',
    NATIVE_TRUST_REQUIRED: 'nativeTrustRequired',
    NEWER_VERSION_REQUIRED: 'newerVersionRequired',
    IMPORT_EXPIRED: 'importExpired',
} as const;

export function useAppError() {
    const t = useTranslations('AppCenter');
    return (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const code = Object.keys(errorKeys).find(key => message.endsWith(key));
        return t(code ? errorKeys[code as keyof typeof errorKeys] : 'error');
    };
}

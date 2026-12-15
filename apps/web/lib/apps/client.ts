'use client';

import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { connectionSwitchingAtom } from '@/app/(app)/[organization]/connections/states';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { useSetAtom } from 'jotai';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { applyJobEvent } from './catalog';
import { appEntry, type AppSnapshot, type DesktopAppsBridge, type InstalledApp, type PluginConnection } from '@dory/app-protocol';
import { isDesktopRuntime } from '@dory/shared/runtime';

declare global {
    interface Window {
        doryApps?: DesktopAppsBridge;
    }
}

export function appsBridge(): DesktopAppsBridge {
    if (!isDesktopRuntime() || typeof window === 'undefined' || !window.doryApps) throw new Error('DRIVER_UNAVAILABLE');
    return window.doryApps;
}

export const appsKey = ['desktop-apps'] as const;

export function useApps() {
    const access = useCurrentOrganizationAccess();
    const scope = access.isSuccess && access.data.permissions.workspace.read && access.data.permissions.connection.read ? access.data : undefined;
    return useQuery({
        queryKey: [...appsKey, scope?.organizationId, scope?.userId],
        enabled: Boolean(isDesktopRuntime() && typeof window !== 'undefined' && window.doryApps && scope),
        queryFn: () => appsBridge().list(),
        networkMode: 'always',
        // A read started before a navigation can fail the main process pathname check.
        retry: (count, error) => count === 0 && error.message.endsWith('SESSION_CLOSED'),
        staleTime: 30000,
    });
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
            if (event.type === 'changed' || event.type === 'settled') void client.invalidateQueries({ queryKey: appsKey });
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
        router.push(installed?.enabled ? appEntry(organization, connection, installed) : '/' + encodeURIComponent(organization) + '/apps');
    };
}

const errorKeys = {
    DRIVER_UNAVAILABLE: 'driverFailed',
    DRIVER_INCOMPATIBLE: 'incompatible',
    DRIVER_CRASHED: 'driverFailed',
    DRIVER_TIMEOUT: 'timeout',
    DRIVER_STOPPED: 'driverFailed',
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
} as const;

export function useAppError() {
    const t = useTranslations('AppCenter');
    return (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const code = Object.keys(errorKeys).find(key => message.endsWith(key));
        return t(code ? errorKeys[code as keyof typeof errorKeys] : 'error');
    };
}

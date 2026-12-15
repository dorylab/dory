'use client';

import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { connectionSwitchingAtom } from '@/app/(app)/[organization]/connections/states';
import { currentConnectionAtom } from '@/shared/stores/app.store';
import { atom, useAtomValue, useSetAtom } from 'jotai';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { useCurrentOrganizationAccess } from '@/app/(app)/[organization]/components/organization-context';
import { appEntry, type AppSession, type DesktopAppsBridge, type InstalledApp, type PluginConnection } from '@dory/app-protocol';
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
        retry: false,
        staleTime: 30000,
    });
}

// Subscribe once in the organization shell, including when App Center is closed.
export function useAppEvents() {
    const client = useQueryClient();
    useEffect(() => {
        if (!isDesktopRuntime() || !window.doryApps) return;
        return window.doryApps.onEvent(event => {
            if (event.type === 'changed') void client.invalidateQueries({ queryKey: appsKey });
        });
    }, [client]);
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

export type AppDialog = { kind: 'catalog'; name?: string } | { kind: 'connection'; appId: string; connection?: PluginConnection; name?: string };
export const appDialogAtom = atom<AppDialog | null>(null);

// Expose only negotiated features to the menu, never the port or driver credentials.
const navigationAtom = atom<Pick<AppSession, 'sessionId' | 'connection' | 'capabilities' | 'methods'> | null>(null);
export function useAppNavigation(session?: AppSession | null) {
    const setNavigation = useSetAtom(navigationAtom);
    useEffect(() => {
        if (!session) return;
        const { sessionId, connection, capabilities, methods } = session;
        setNavigation({ sessionId, connection, capabilities, methods });
        return () => setNavigation(current => (current?.sessionId === sessionId ? null : current));
    }, [session, setNavigation]);
}
export function useAppFeatures(connectionId?: string) {
    const session = useAtomValue(navigationAtom);
    return session?.connection.id === connectionId ? session : null;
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

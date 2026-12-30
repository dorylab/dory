'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import type { AppsClient, DesktopAppsBridge } from '@getdory/app-protocol';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { serverAppsClient, type ServerAppsClient } from './http';

declare global {
    interface Window {
        doryApps?: DesktopAppsBridge;
    }
}

const AppsIdentity = createContext<{ organizationId: string; userId?: string } | null>(null);
export const useAppsIdentity = () => useContext(AppsIdentity);
const ServerApps = createContext<ServerAppsClient | null>(null);

export function AppsProvider({ server, organizationId, userId, children }: { server: false | 'admin' | 'member'; organizationId: string; userId?: string; children: ReactNode }) {
    const client = useMemo(() => (server && userId ? serverAppsClient(organizationId, userId, server === 'admin') : null), [server, organizationId, userId]);
    const identity = useMemo(() => ({ organizationId, userId }), [organizationId, userId]);
    return (
        <AppsIdentity.Provider value={identity}>
            <ServerApps.Provider value={client}>{children}</ServerApps.Provider>
        </AppsIdentity.Provider>
    );
}

export const useServerApps = () => useContext(ServerApps);
export const useAppsEnabled = () => Boolean(useServerApps()) || isDesktopRuntime();

export function useAppsClient(): AppsClient | undefined {
    const server = useServerApps();
    return server ?? (isDesktopRuntime() && typeof window !== 'undefined' ? window.doryApps : undefined);
}

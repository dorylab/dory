'use client';

import { useQuery } from '@tanstack/react-query';
import { getOrganizationAccess } from '@/lib/organization/api';
import { useParams, usePathname, useSelectedLayoutSegment, useSelectedLayoutSegments } from 'next/navigation';
import { createContext, useContext } from 'react';

const OrganizationUserContext = createContext<string | null>(null);
const OrganizationIdContext = createContext<string | null>(null);

export function useOrganizationContentPath() {
    const { organization } = useParams<{ organization: string }>();
    const pathname = usePathname();
    const settingsModal = useSelectedLayoutSegment('settingsModal');
    const segments = useSelectedLayoutSegments();

    // The settings overlay changes the URL, but the mounted page still needs its own access checks.
    if (!settingsModal || segments[0] === 'settings' || !pathname.startsWith(`/${organization}/settings/`)) return pathname;
    return `/${organization}/${segments.join('/')}`;
}

export function OrganizationIdProvider({ children, organizationId, userId }: { children: React.ReactNode; organizationId: string; userId: string | null }) {
    return (
        <OrganizationUserContext.Provider value={userId}>
            <OrganizationIdContext.Provider value={organizationId}>{children}</OrganizationIdContext.Provider>
        </OrganizationUserContext.Provider>
    );
}

export function useOrganizationId() {
    const organizationId = useContext(OrganizationIdContext);

    if (!organizationId) {
        throw new Error('useOrganizationId must be used within an OrganizationIdProvider');
    }

    return organizationId;
}

export function useCurrentOrganizationAccess() {
    const organizationId = useContext(OrganizationIdContext);
    const userId = useContext(OrganizationUserContext);
    return useQuery({
        queryKey: ['organization-access', organizationId, userId],
        enabled: Boolean(organizationId && userId),
        queryFn: async () => {
            const access = await getOrganizationAccess();
            if (!access.isMember || access.organizationId !== organizationId || access.userId !== userId) throw new Error('Organization access denied.');
            return access;
        },
        retry: false,
    });
}

export function useOrganizationPermissions() {
    const access = useCurrentOrganizationAccess();
    return access.isError ? undefined : access.data?.permissions;
}

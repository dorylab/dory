'use client';

import { GuestAiProvider } from '@/components/guest-ai';
import { AppsProvider } from '@/lib/apps/transport';
import { AppProbeHost } from '@/components/app-workspace/probe';
import { DevelopmentHost } from '@/components/app-development/host';
import { WorkspaceMemoryProvider } from '@/components/app-workspace/workspace-memory';
import { PluginSessionProvider } from '@/components/app-workspace/session';
import { ReleaseAlbumProvider } from '@/components/release-album/release-album-provider';
import { DocumentTasks } from '@/components/background-tasks/document-tasks';
import type { User } from 'better-auth';
import { SidebarInset, SidebarProvider } from '@/registry/new-york-v4/ui/sidebar';
import { AppSidebar } from './app-sidebar/app-sidebar';
import { ConnectionDialogRoot } from '../connections/components/connection-dialog-root';
import { ResultSetCleanupTrigger } from './result-set-cleanup-trigger';
import { OrganizationIdProvider } from './organization-context';

export function OrganizationAppShell({
    children,
    serverApps,
    defaultOpen,
    initialUser,
    organizationId,
    enterpriseLicense,
}: {
    children: React.ReactNode;
    serverApps: false | 'admin' | 'member';
    defaultOpen: boolean;
    initialUser: User | null;
    organizationId: string;
    enterpriseLicense: boolean;
}) {
    return (
        <OrganizationIdProvider organizationId={organizationId} userId={initialUser?.id ?? null}>
            <GuestAiProvider user={initialUser}>
                <AppsProvider organizationId={organizationId} userId={initialUser?.id} server={serverApps}>
                    {serverApps && <AppProbeHost />}
                    <ReleaseAlbumProvider key={initialUser?.id} userId={initialUser?.id}>
                        <DocumentTasks key={organizationId + initialUser?.id} organizationId={organizationId} userId={initialUser?.id ?? ''} />
                        <ResultSetCleanupTrigger organizationId={organizationId} />
                        <div className="flex h-screen min-h-0 flex-col overflow-hidden">
                            <SidebarProvider
                                className="flex-1 !min-h-0"
                                defaultOpen={defaultOpen}
                                style={
                                    {
                                        '--sidebar-width': 'calc(var(--spacing) * 50)',
                                        '--sidebar-width-icon': '40px',
                                    } as React.CSSProperties
                                }
                            >
                                <ConnectionDialogRoot />
                                <PluginSessionProvider>
                                    <DevelopmentHost>
                                        <WorkspaceMemoryProvider>
                                            <AppSidebar
                                                className="md:top-0 md:bottom-0 md:h-auto"
                                                variant="inset"
                                                collapsible="icon"
                                                initialUser={initialUser}
                                                organizationId={organizationId}
                                                enterpriseLicense={enterpriseLicense}
                                            />
                                            <SidebarInset tabIndex={-1} className="flex min-h-0 min-w-0 flex-col" style={{ height: 'calc(100% - 1rem)' }}>
                                                {children}
                                            </SidebarInset>
                                        </WorkspaceMemoryProvider>
                                    </DevelopmentHost>
                                </PluginSessionProvider>
                            </SidebarProvider>
                        </div>
                    </ReleaseAlbumProvider>
                </AppsProvider>
            </GuestAiProvider>
        </OrganizationIdProvider>
    );
}

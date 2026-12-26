'use client';

import { SqlSourceProvider } from './sql-source';
import dynamic from 'next/dynamic';
import { hasRemoteConsole, hasSnapshotConsole, type AppSession } from '@getdory/app-protocol';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { AppFailure, PluginSessionBoundary } from './session';

const SnapshotProvider = dynamic(() => import('@/app/(app)/[organization]/[connectionId]/sql-console/snapshot-workspace'), { ssr: false, loading: () => <DelayedLoader /> });

const SQLConsoleClient = dynamic(() => import('@/app/(app)/[organization]/[connectionId]/sql-console/client'), { ssr: false, loading: () => <DelayedLoader /> });

export function PluginSqlConsole({ connectionId, organization, defaultLayout }: { connectionId: string; organization: string; defaultLayout?: number[] }) {
    return (
        <PluginSessionBoundary connectionId={connectionId} viewId="dory.sql-console">
            {session => <SnapshotConsole key={session.sessionId} session={session} organization={organization} defaultLayout={defaultLayout} />}
        </PluginSessionBoundary>
    );
}

export function SnapshotConsole(props: { session: AppSession; organization: string; defaultLayout?: number[] }) {
    const { session, organization, defaultLayout } = props;
    const remote = hasRemoteConsole(session);
    if (!remote && !hasSnapshotConsole(session)) return <AppFailure error="FORBIDDEN" retry={() => location.reload()} />;
    const client = <SQLConsoleClient defaultLayout={defaultLayout} maxFileBytes={0} workspaceScope={{ workspaceMode: 'human', connectionId: session.connection.id }} />;
    return remote ? (
        <SqlSourceProvider session={session}>{client}</SqlSourceProvider>
    ) : (
        <SnapshotProvider session={session} organization={organization}>
            {client}
        </SnapshotProvider>
    );
}

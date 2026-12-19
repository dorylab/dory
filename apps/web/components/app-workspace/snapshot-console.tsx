'use client';

import { SqlSourceProvider } from './sql-source';
import dynamic from 'next/dynamic';
import { hasRemoteConsole, hasSnapshotConsole, type AppSession } from '@getdory/app-protocol';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { AppFailure, PluginSessionBoundary } from './session';

const SnapshotWorkspace = dynamic(() => import('@/app/(app)/[organization]/[connectionId]/sql-console/snapshot-workspace'), { ssr: false, loading: () => <DelayedLoader /> });

const SQLConsoleClient = dynamic(() => import('@/app/(app)/[organization]/[connectionId]/sql-console/client'), { ssr: false, loading: () => <DelayedLoader /> });

export function PluginSqlConsole({ connectionId, organization, defaultLayout }: { connectionId: string; organization: string; defaultLayout?: number[] }) {
    return (
        <PluginSessionBoundary connectionId={connectionId} viewId="dory.sql-console">
            {session => <SnapshotConsole key={session.sessionId} session={session} organization={organization} defaultLayout={defaultLayout} />}
        </PluginSessionBoundary>
    );
}

export function SnapshotConsole(props: { session: AppSession; organization: string; defaultLayout?: number[] }) {
    if (hasRemoteConsole(props.session))
        return (
            <SqlSourceProvider session={props.session}>
                <SQLConsoleClient defaultLayout={props.defaultLayout} maxFileBytes={0} workspaceScope={{ workspaceMode: 'human', connectionId: props.session.connection.id }} />
            </SqlSourceProvider>
        );
    if (!hasSnapshotConsole(props.session)) return <AppFailure error="FORBIDDEN" retry={() => location.reload()} />;
    return <SnapshotWorkspace {...props} />;
}

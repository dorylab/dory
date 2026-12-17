'use client';

import dynamic from 'next/dynamic';
import { hasSnapshotConsole, type AppSession } from '@getdory/app-protocol';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { AppFailure, PluginSessionBoundary } from './session';

const SnapshotWorkspace = dynamic(() => import('@/app/(app)/[organization]/[connectionId]/sql-console/snapshot-workspace'), { ssr: false, loading: () => <DelayedLoader /> });

export function PluginSqlConsole({ connectionId, organization, defaultLayout }: { connectionId: string; organization: string; defaultLayout?: number[] }) {
    return (
        <PluginSessionBoundary connectionId={connectionId} viewId="dory.sql-console">
            {session => <SnapshotConsole key={session.sessionId} session={session} organization={organization} defaultLayout={defaultLayout} />}
        </PluginSessionBoundary>
    );
}

export function SnapshotConsole(props: { session: AppSession; organization: string; defaultLayout?: number[] }) {
    if (!hasSnapshotConsole(props.session)) return <AppFailure error="FORBIDDEN" retry={() => location.reload()} />;
    return <SnapshotWorkspace {...props} />;
}

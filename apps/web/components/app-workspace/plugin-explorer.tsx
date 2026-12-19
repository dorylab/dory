'use client';

import type { ReactNode } from 'react';
import dynamic from 'next/dynamic';
import type { AppSession } from '@getdory/app-protocol';
import { DelayedLoader } from '@/components/ui/delayed-loader';
import { ExplorerLayout } from '@/app/(app)/[organization]/[connectionId]/explorer/components/explorer-layout';
import { ExplorerPage } from '@/components/explorer/explorer-page';
import { PluginSessionBoundary } from './session';
import { SqlSourceProvider } from './sql-source';

const SnapshotExplorer = dynamic(() => import('./snapshot-explorer'), { ssr: false, loading: () => <DelayedLoader /> });

export function PluginExplorer({ organization, connectionId, children }: { organization: string; connectionId: string; children: ReactNode }) {
    return (
        <PluginSessionBoundary connectionId={connectionId} viewId="dory.explorer">
            {session => (
                <Explorer key={session.sessionId} session={session} organization={organization}>
                    {children}
                </Explorer>
            )}
        </PluginSessionBoundary>
    );
}

export function Explorer({ session, organization, children }: { session: AppSession; organization: string; children?: ReactNode }) {
    // A reader can browse the same catalog even when the host withholds SQL execution.
    if (session.manifest.type !== 'datasource' || !session.manifest.driver.capabilities.includes('sql.execute')) {
        return <SnapshotExplorer session={session} organization={organization} />;
    }
    return (
        <SqlSourceProvider session={session}>
            <ExplorerLayout maxFileBytes={0}>{children ?? <ExplorerPage organization={organization} connectionId={session.connection.id} />}</ExplorerLayout>
        </SqlSourceProvider>
    );
}

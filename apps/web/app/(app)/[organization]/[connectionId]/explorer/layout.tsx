import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';

import { isPluginConnection } from '@getdory/app-protocol';
import { isAppCenterEnabledForServer } from '@dory/shared/runtime';
import { PluginExplorer } from '@/components/app-workspace/plugin-explorer';
import { getImportConfig } from '@/lib/server/imports/config';
import { ExplorerLayout } from './components/explorer-layout';

type ExplorerRouteProps = {
    children: ReactNode;
    params: Promise<{ organization: string; connectionId: string }>;
};

export default async function ExplorerRouteLayout({ children, params }: ExplorerRouteProps) {
    const { connectionId, organization } = await params;
    if (isPluginConnection(connectionId)) {
        if (!isAppCenterEnabledForServer()) notFound();
        return (
            <PluginExplorer connectionId={connectionId} organization={organization}>
                {children}
            </PluginExplorer>
        );
    }

    return <ExplorerLayout maxFileBytes={getImportConfig().maxFileBytes}>{children}</ExplorerLayout>;
}

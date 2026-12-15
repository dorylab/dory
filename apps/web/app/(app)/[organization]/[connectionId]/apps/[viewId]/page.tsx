import { notFound } from 'next/navigation';
import { isAppCenterEnabledForServer } from '@dory/shared/runtime';
import { isPluginConnection } from '@getdory/app-protocol';

import { AppWorkspace } from '@/components/app-workspace/workspace';

export default async function AppPage({ params }: { params: Promise<{ organization: string; connectionId: string; viewId: string }> }) {
    const route = await params;
    if (!isAppCenterEnabledForServer() || !isPluginConnection(route.connectionId)) notFound();
    return <AppWorkspace {...route} />;
}

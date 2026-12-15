import { notFound } from 'next/navigation';
import { appId, isPluginConnection } from '@getdory/app-protocol';
import { isAppCenterEnabledForServer } from '@dory/shared/runtime';
import { AppWorkspace } from '@/components/app-workspace/workspace';

// The parent segment is the v1 view ID or, for an extension, the signed app ID.
export default async function ExtensionPage({ params }: { params: Promise<{ organization: string; connectionId: string; viewId: string; extensionViewId: string }> }) {
    const { organization, connectionId, viewId, extensionViewId } = await params;
    if (!isAppCenterEnabledForServer() || isPluginConnection(connectionId) || !appId.safeParse(viewId).success) notFound();
    return <AppWorkspace organization={organization} connectionId={connectionId} viewId={extensionViewId} />;
}

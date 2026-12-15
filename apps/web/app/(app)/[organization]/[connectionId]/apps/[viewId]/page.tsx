import { notFound } from 'next/navigation';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { isPluginConnection } from '@dory/app-protocol';

import { AppWorkspace } from '@/components/app-workspace/workspace';

export default async function AppPage({ params }: { params: Promise<{ organization: string; connectionId: string; viewId: string }> }) {
    const route = await params;
    if (!isDesktopRuntime() || !isPluginConnection(route.connectionId)) notFound();
    return <AppWorkspace {...route} />;
}

import { notFound } from 'next/navigation';
import { isPluginConnection } from '@getdory/app-protocol';
import { isAppCenterEnabledForServer } from '@dory/shared/runtime';
import { PluginSqlConsole } from '@/components/app-workspace/snapshot-console';
import { cookies } from 'next/headers';
import { getImportConfig } from '@/lib/server/imports/config';
import SQLConsoleClient from './client';

export default async function Page({ params }: { params: Promise<{ organization: string; connectionId: string }> }) {
    const { connectionId, organization } = await params;
    const layout = (await cookies()).get('react-resizable-panels:layout');

    let defaultLayout;
    if (layout) {
        defaultLayout = JSON.parse(layout.value);
    }

    if (isPluginConnection(connectionId)) {
        if (!isAppCenterEnabledForServer()) notFound();
        return <PluginSqlConsole organization={organization} connectionId={connectionId} defaultLayout={defaultLayout} />;
    }
    return <SQLConsoleClient defaultLayout={defaultLayout} maxFileBytes={getImportConfig().maxFileBytes} />;
}

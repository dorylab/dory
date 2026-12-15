import { notFound } from 'next/navigation';
import { getRuntimeForServer } from '@dory/shared/runtime';

import { DevelopmentWorkspace } from '@/components/app-development/workspace';

export default async function DevelopmentPage({ params }: { params: Promise<{ organization: string; devId: string; devViewId: string }> }) {
    if (getRuntimeForServer() !== 'desktop') notFound();
    const { organization, devId, devViewId } = await params;
    return <DevelopmentWorkspace organization={organization} id={devId} viewId={devViewId} />;
}

import { notFound } from 'next/navigation';
import { getRuntimeForServer } from '@dory/shared/runtime';

import { StandaloneWorkspace } from '@/components/app-workspace/standalone';

export default async function StandalonePage({ params }: { params: Promise<{ organization: string; standaloneAppId: string; viewId: string }> }) {
    if (getRuntimeForServer() !== 'desktop') notFound();
    return <StandaloneWorkspace {...await params} />;
}

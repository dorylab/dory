import { notFound } from 'next/navigation';

import { AppCenter } from '@/components/app-center/app-center';
import { isDesktopRuntime } from '@dory/shared/runtime';

export default function AppsPage() {
    if (!isDesktopRuntime()) notFound();
    return <AppCenter />;
}

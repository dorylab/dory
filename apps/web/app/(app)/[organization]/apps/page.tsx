import { notFound } from 'next/navigation';

import { AppCenter } from '@/components/app-center/app-center';
import { isAppCenterEnabledForServer } from '@dory/shared/runtime';

export default function AppsPage() {
    if (!isAppCenterEnabledForServer()) notFound();
    return <AppCenter />;
}

import { isDesktopRuntime } from '@dory/shared/runtime';
import { notFound } from 'next/navigation';
import { OrganizationPanel } from '../../../components/settings/OrganizationPanel';

export default function OrganizationSettingsPage() {
    if (isDesktopRuntime()) notFound();
    return <OrganizationPanel />;
}

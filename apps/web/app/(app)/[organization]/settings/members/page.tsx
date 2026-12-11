import { isDesktopRuntime } from '@dory/shared/runtime';
import { notFound } from 'next/navigation';
import MembersSettingsPageClient from './page.client';

export default function OrganizationSettingsMembersPage() {
    if (isDesktopRuntime()) notFound();
    return <MembersSettingsPageClient showHeader={false} />;
}

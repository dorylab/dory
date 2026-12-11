import { isDesktopRuntime } from '@dory/shared/runtime';
import { notFound } from 'next/navigation';
import MembersSettingsPageClient from '../members/page.client';
export default function OrganizationRolesPage() {
    if (isDesktopRuntime()) notFound();
    return <MembersSettingsPageClient rolesOnly showHeader={false} />;
}

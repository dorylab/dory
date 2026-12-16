import { isDesktopRuntime } from '@dory/shared/runtime';

import { DesktopWorkspacePanel, OrganizationPanel } from '../../../components/settings/OrganizationPanel';

export default function OrganizationSettingsPage() {
    if (isDesktopRuntime()) return <DesktopWorkspacePanel />;
    return <OrganizationPanel />;
}

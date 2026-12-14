import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { boundDesktopSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { resolveDesktopBillingTarget } from '@/lib/billing/desktop-target';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import { isBillingManagementAvailableForServer, isBillingSettingsVisibleForServer, isDesktopBillingHandoffRuntimeForServer } from '@dory/shared/runtime';
import BillingSettingsPageClient from './page.client';

export default async function OrganizationBillingSettingsPage({ params }: { params: Promise<{ organization: string }> }) {
    const { organization } = await params;

    if (!isBillingSettingsVisibleForServer()) {
        redirect(`/${organization}/settings/organization`);
    }

    const desktop = isDesktopBillingHandoffRuntimeForServer();
    const target = desktop ? resolveDesktopBillingTarget(boundDesktopSnapshot(await headers()), organization) : null;

    return (
        <BillingSettingsPageClient
            billingManagementAvailable={desktop ? Boolean(getCloudApiBaseUrl()) : isBillingManagementAvailableForServer()}
            desktopBillingHandoff={desktop}
            desktopTarget={target}
        />
    );
}

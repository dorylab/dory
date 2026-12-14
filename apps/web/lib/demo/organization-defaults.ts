import { existsSync } from 'node:fs';
import { getClient } from '@dory/database/postgres/client';
import { installDemoDataset, organizationsMissingDemo } from '@dory/database/postgres/impl/demo';

import { readDesktopAuthSnapshot, type DesktopAuthSnapshot } from '../auth/desktop-auth-snapshot';
import { resolveDesktopTicketAccess } from '../server/authz/desktop-ticket-client';
import { hackerNewsDemo } from './hacker-news';
import { hackerNewsResourcePath } from './paths';

export async function ensureOrganizationDefaults(userId: string, organizationId: string) {
    if (!existsSync(hackerNewsResourcePath())) {
        console.warn('[demo] Hacker News resource missing, skipping installation');
        return 'skipped' as const;
    }
    return installDemoDataset(await getClient(), organizationId, userId, hackerNewsDemo);
}

export async function ensureDesktopDemo(snapshot: DesktopAuthSnapshot | null) {
    if (snapshot?.sessionBinding && snapshot.localWorkspace) return ensureOrganizationDefaults(snapshot.user.id, snapshot.localWorkspace.id);
    if (!snapshot?.activeOrganizationId) return;
    const access = await resolveDesktopTicketAccess(snapshot.activeOrganizationId, snapshot.user.id);
    if (access?.permissions.connection.create) return ensureOrganizationDefaults(snapshot.user.id, access.organizationId);
}

export async function backfillOrganizationDefaults() {
    const db = await getClient();
    const pending = await organizationsMissingDemo(db, hackerNewsDemo.version);
    const counts = { created: 0, exists: 0, skipped: 0, failed: 0 };
    for (const organization of pending) {
        try {
            const result = await ensureOrganizationDefaults(organization.ownerUserId, organization.id);
            counts[result]++;
        } catch (error) {
            counts.failed++;
            console.error('[demo] installation failed for organization', organization.id, error);
        }
    }
    // An authenticated desktop workspace may only exist in the local auth snapshot.
    const snapshot = readDesktopAuthSnapshot();
    if (snapshot) {
        try {
            const result = await ensureDesktopDemo(snapshot);
            if (result) counts[result]++;
        } catch (error) {
            counts.failed++;
            console.error('[demo] desktop installation failed', error);
        }
    }
    console.log('[demo] Hacker News installation', counts);
    return counts;
}

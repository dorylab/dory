import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveCloudApiBaseUrl } from '../../cloud/url';
import type { OrganizationAccess } from './types';

export async function resolveDesktopTicketAccess(organizationId: string, userId: string): Promise<OrganizationAccess | null> {
    const dir = process.env.DORY_DESKTOP_USER_DATA_PATH;
    const base = resolveCloudApiBaseUrl({ env: process.env, runtime: 'desktop' });
    if (!dir || !base) return null;
    try {
        const record = JSON.parse(await readFile(path.join(dir, 'desktop-auth-snapshot.json'), 'utf8'));
        if (record.user?.id !== userId || record.activeOrganizationId !== organizationId || typeof record.accessTicket !== 'string') return null;
        const response = await fetch(new URL('/api/organization/access', base), {
            headers: { 'x-dory-access-ticket': record.accessTicket },
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(10000),
        });
        if (!response.ok) return null;
        const access: OrganizationAccess | undefined = (await response.json()).data?.access;
        return access?.isMember && access.userId === userId && access.organizationId === organizationId ? { ...access, source: 'desktop_cloud' } : null;
    } catch {
        return null;
    }
}

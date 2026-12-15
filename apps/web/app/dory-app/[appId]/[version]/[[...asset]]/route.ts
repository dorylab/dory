import { readFile } from 'node:fs/promises';
import type { NextRequest } from 'next/server';
import { appId as validId, version as validVersion } from '@getdory/app-protocol';
import { isServerAppsEnabled } from '@dory/shared/runtime';
import { getSessionFromRequest } from '@/lib/auth/session';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { isPlatformAdmin } from '@/lib/server/platform-admin';
import { getAppHost } from '@/lib/server/apps/host';
import { appContentSecurity } from '@/lib/apps/content-security';
import { getExternalRequestOrigin } from '@/lib/server/request-origin';

type Params = { appId: string; version: string; asset?: string[] };
const missing = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: NextRequest, { params }: { params: Promise<Params> }) {
    if (!isServerAppsEnabled()) return missing();
    const { appId, version, asset = [] } = await params;
    if (!validId.safeParse(appId).success || !validVersion.safeParse(version).success || asset.some(part => /[/\\]/.test(part))) return missing();
    // Opaque sandbox subresources do not send cookies. Only static resources may be fetched anonymously.
    const session = req.headers.has('cookie') ? await getSessionFromRequest(req) : null;
    try {
        const host = await getAppHost();
        const file = await host.asset(appId, version, '/' + asset.join('/'), isPlatformAdmin(session) ? session?.user?.id : undefined);
        if (!file) return missing();
        const html = file.type.startsWith('text/html');
        if (html && (!session?.user?.id || isAnonymousUser(session.user))) return missing();
        const headers = new Headers({
            'Content-Type': file.type,
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': html || file.staged ? 'private, no-store' : 'public, max-age=3600',
            'Content-Security-Policy': appContentSecurity(getExternalRequestOrigin(req), appId, version),
        });
        if (!html) headers.set('Access-Control-Allow-Origin', '*');
        return new Response(new Uint8Array(await readFile(file.path)), { headers });
    } catch {
        return missing();
    }
}

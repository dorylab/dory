import { getWorkspaceRequestOrigin } from '@/lib/server/request-origin';
import 'server-only';
import type { NextRequest } from 'next/server';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { getSessionFromRequest } from '@/lib/auth/session';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { boundDesktopSnapshot, getDesktopAuthSnapshotPath } from '@/lib/auth/desktop-auth-snapshot';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import { buildCloudForwardHeaders } from './execution/cloud-route-proxy';
import { grantGuestConsent, guestAuthorization, hasGuestConsent, revokeGuestConsent } from './desktop-guest-store';

export async function desktopGuestAuthorization(req: NextRequest, base: string) {
    const session = await getSessionFromRequest(req);
    if (!session?.user?.id) throw new Error('AI_GUEST_AUTH_REQUIRED');
    if (!isAnonymousUser(session.user)) return;
    const path = getDesktopAuthSnapshotPath();
    if (!path) throw new Error('AI_GUEST_UNAVAILABLE');
    let cookie: string | undefined;
    if (boundDesktopSnapshot(req.headers)) {
        cookie = buildCloudForwardHeaders(req, base)
            .get('cookie')
            ?.split(';')
            .map(s => s.trim())
            .filter(s => /^(?:__Secure-)?better-auth\.session_token=/.test(s))
            .join('; ');
        if (!cookie) throw new Error('AI_GUEST_AUTH_REQUIRED');
    }
    return guestAuthorization(path, session.user.id, base, cookie);
}

export async function desktopGuestSettings(req: NextRequest) {
    if (getRuntimeForServer() !== 'desktop') return new Response(null, { status: 404 });
    const base = getCloudApiBaseUrl(),
        path = getDesktopAuthSnapshotPath();
    const session = await getSessionFromRequest(req);
    const userId = session?.user.id;
    if (!userId || !isAnonymousUser(session?.user) || req.headers.get('x-dory-guest-id') !== userId) return new Response(null, { status: 403 });
    if (!path || !base) return new Response(null, { status: 503 });
    if (req.method === 'POST') {
        const site = req.headers.get('sec-fetch-site');
        if ((site && site !== 'same-origin') || req.headers.get('origin') !== getWorkspaceRequestOrigin(req) || req.headers.get('content-type') !== 'application/json')
            return new Response(null, { status: 403 });
        const body = await req.json().catch(() => null);
        if (typeof body?.consent !== 'boolean') return new Response(null, { status: 400 });
        if (body.consent) grantGuestConsent(path, userId, base);
        else if (hasGuestConsent(path, userId, base)) revokeGuestConsent(path);
    }
    return Response.json({ consented: hasGuestConsent(path, userId, base) }, { headers: { 'Cache-Control': 'no-store' } });
}

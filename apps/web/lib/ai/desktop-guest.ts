import { getWorkspaceRequestOrigin } from '@/lib/server/request-origin';
import 'server-only';
import type { NextRequest } from 'next/server';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { getSessionFromRequest } from '@/lib/auth/session';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { boundDesktopSnapshot, getDesktopAuthSnapshotPath } from '@/lib/auth/desktop-auth-snapshot';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import { buildCloudForwardHeaders } from './execution/cloud-route-proxy';
import { desktopAiConsentSignal, guestAuthorization, readDesktopAiConsent, setDesktopAiConsent, type DesktopAiConsent } from './desktop-guest-store';

export function getDesktopAiConsent(userId: string, base: string): DesktopAiConsent {
    const path = getDesktopAuthSnapshotPath();
    return path ? readDesktopAiConsent(path, userId, base) : 'pending';
}

export async function desktopGuestAuthorization(req: NextRequest, base: string, onConsent?: (signal: AbortSignal) => void) {
    const session = await getSessionFromRequest(req);
    if (!session?.user?.id) throw new Error('AI_GUEST_AUTH_REQUIRED');
    const path = getDesktopAuthSnapshotPath();
    if (!path) throw new Error('AI_GUEST_UNAVAILABLE');
    if (!isAnonymousUser(session.user)) {
        const signal = desktopAiConsentSignal(path, session.user.id, base);
        onConsent?.(signal);
        return;
    }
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
    const authorization = guestAuthorization(path, session.user.id, base, cookie);
    onConsent?.(authorization.signal);
    return authorization;
}

export async function desktopGuestSettings(req: NextRequest) {
    if (getRuntimeForServer() !== 'desktop') return new Response(null, { status: 404 });
    const site = req.headers.get('sec-fetch-site');
    const origin = req.headers.get('origin');
    if ((site && site !== 'same-origin') || ((origin || req.method === 'POST') && origin !== getWorkspaceRequestOrigin(req))) return new Response(null, { status: 403 });
    if (req.method === 'POST' && req.headers.get('content-type') !== 'application/json') return new Response(null, { status: 403 });
    const base = getCloudApiBaseUrl(),
        path = getDesktopAuthSnapshotPath();
    const session = await getSessionFromRequest(req);
    const userId = session?.user.id;
    if (!userId || req.headers.get('x-dory-guest-id') !== userId) return new Response(null, { status: 403 });
    if (!path || !base) return new Response(null, { status: 503 });
    if (req.method === 'POST') {
        const body = await req.json().catch(() => null);
        if (typeof body?.consent !== 'boolean') return new Response(null, { status: 400 });
        setDesktopAiConsent(path, userId, base, body.consent);
    }
    const status = readDesktopAiConsent(path, userId, base);
    return Response.json({ consented: status === 'allowed', status }, { headers: { 'Cache-Control': 'no-store' } });
}

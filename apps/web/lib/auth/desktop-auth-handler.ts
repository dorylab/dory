import { revokeGuestConsent } from '../ai/desktop-guest-store';
import { proxyAuthRequest, shouldProxyAuthRequest } from './auth-proxy.desktop';
import { isLocalAnonymousDeleteRequest } from './anonymous-delete';
import { boundDesktopSnapshot, buildDesktopAuthSnapshotSession, clearDesktopAuthSnapshot, getDesktopAuthSnapshotPath, desktopSessionBinding } from './desktop-auth-snapshot';
import { getDesktopGuestSession } from './desktop-guest-session';
import { appendClearSessionCookieHeaders } from './session-cookie-cleanup';

/** A null result delegates to the on-device Better Auth handler. */
export async function handleDesktopAuthRequest(req: Request): Promise<Response | null> {
    const pathname = new URL(req.url).pathname;
    if (pathname.startsWith('/api/auth/organization/')) return new Response(null, { status: 404 });
    if (req.method === 'GET' && pathname === '/api/auth/get-session') {
        const snapshot = boundDesktopSnapshot(req.headers);
        const session = snapshot ? buildDesktopAuthSnapshotSession(snapshot) : await getDesktopGuestSession(req.headers);
        if (session || !desktopSessionBinding(req.headers)) return Response.json(session, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (
        req.method === 'POST' &&
        (pathname === '/api/auth/sign-out' || isLocalAnonymousDeleteRequest(pathname)) &&
        (boundDesktopSnapshot(req.headers) || (await getDesktopGuestSession(req.headers)))
    ) {
        const snapshot = getDesktopAuthSnapshotPath();
        if (snapshot) revokeGuestConsent(snapshot);
    }
    if (!shouldProxyAuthRequest()) return null;
    if (req.method !== 'POST') return proxyAuthRequest(req);

    if (pathname === '/api/auth/sign-in/anonymous') {
        try {
            const response = await proxyAuthRequest(req.clone());
            if (response.status < 500) return response;
        } catch {
            // The authority is unreachable. Start a guest in the on-device database.
        }
        return null;
    }
    if ((pathname === '/api/auth/sign-out' || isLocalAnonymousDeleteRequest(pathname)) && (await getDesktopGuestSession(req.headers))) return null;
    if (pathname !== '/api/auth/sign-out' || !boundDesktopSnapshot(req.headers)) return proxyAuthRequest(req);

    try {
        const response = await proxyAuthRequest(req);
        if (response.ok) return response;
    } catch {
        // Local sign-out also works while disconnected.
    }
    if (boundDesktopSnapshot(req.headers)) clearDesktopAuthSnapshot();
    const headers = new Headers();
    appendClearSessionCookieHeaders(headers, req.headers.get('cookie'));
    return Response.json({ success: true }, { headers });
}

import { clearDesktopAiSession } from '../ai/desktop-guest-store';
import { proxyAuthRequest, shouldProxyAuthRequest } from './auth-proxy.desktop';
import { getAuth } from '../auth';
import { isLocalAnonymousDeleteRequest } from './anonymous-delete';
import { appendDesktopRecoveryForSession, hasDesktopAnonymousRecovery } from './anonymous-recovery';
import { hasDesktopDeviceSession } from './desktop-auth-cookies';
import { boundDesktopSnapshot, buildDesktopAuthSnapshotSession, clearDesktopAuthSnapshot, getDesktopAuthSnapshotPath, desktopSessionBinding } from './desktop-auth-snapshot';
import { getDesktopGuestSession } from './desktop-guest-session';
import { appendClearSessionCookieHeaders } from './session-cookie-cleanup';

/** A null result delegates to the on-device Better Auth handler. */
export async function handleDesktopAuthRequest(req: Request): Promise<Response | null> {
    const pathname = new URL(req.url).pathname;
    if (pathname.startsWith('/api/auth/organization/')) return new Response(null, { status: 404 });
    if (req.method === 'GET' && pathname === '/api/auth/get-session') {
        const snapshot = boundDesktopSnapshot(req.headers);
        const guest = snapshot ? null : await getDesktopGuestSession(req.headers);
        const session = snapshot ? buildDesktopAuthSnapshotSession(snapshot) : guest;
        if (session || !desktopSessionBinding(req.headers) || hasDesktopDeviceSession(req.headers)) {
            const response = Response.json(session, { headers: { 'Cache-Control': 'no-store' } });
            if (guest) await appendDesktopRecoveryForSession(response.headers, guest, req.url);
            return response;
        }
    }
    if (req.method === 'POST' && pathname === '/api/auth/sign-in/anonymous') {
        // An old welcome tab can still show "Get started" after another window
        // opened a workspace. Do not replace it with a new anonymous account.
        if (hasDesktopAnonymousRecovery(req.headers) || boundDesktopSnapshot(req.headers) || (await getDesktopGuestSession(req.headers))) {
            return Response.json({ code: 'WORKSPACE_ALREADY_EXISTS' }, { status: 409 });
        }
        if (req.headers.get('x-dory-offline') === '1' || !shouldProxyAuthRequest() || hasDesktopDeviceSession(req.headers)) return null;
        // Only the initial click can create a cloud guest. Keep the original
        // request available for on-device Better Auth if the network fails.
        try {
            const cloud = await proxyAuthRequest(req.clone());
            if (cloud.status >= 500 || cloud.status === 408) return null;
            return cloud;
        } catch (error) {
            if (req.signal.aborted) throw error;
            return null;
        }
    }
    if (req.method === 'POST' && (pathname === '/api/auth/sign-out' || isLocalAnonymousDeleteRequest(pathname))) {
        const guest = await getDesktopGuestSession(req.headers);
        if (guest || boundDesktopSnapshot(req.headers)) {
            const snapshot = getDesktopAuthSnapshotPath();
            if (snapshot) clearDesktopAiSession(snapshot);
        }
        if (guest) {
            if (isLocalAnonymousDeleteRequest(pathname)) return null;
            const response = await (await getAuth()).handler(req);
            if (response.ok) await appendDesktopRecoveryForSession(response.headers, guest, req.url);
            return response;
        }
    }
    if (!shouldProxyAuthRequest()) return null;
    if (req.method !== 'POST') return proxyAuthRequest(req);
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

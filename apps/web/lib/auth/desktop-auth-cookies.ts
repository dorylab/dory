import { createHmac, timingSafeEqual } from 'node:crypto';
import { getSessionCookieNamesToClear } from './session-cookie-cleanup';

export const LOCAL_RECOVERY_COOKIE = 'dory.local_recovery';
export const ANONYMOUS_RECOVERY_COOKIE = 'dory.anonymous_recovery';

// Better Call signs the session token with the device secret. A recovery cookie
// alone does not identify the active session after a user signs in to the cloud.
function isDeviceSession(cookie: string) {
    if (!/^(?:__Secure-|__Host-)?better-auth\.session_token=/.test(cookie)) return false;
    const secret = process.env.BETTER_AUTH_SECRET || process.env.AUTH_SECRET;
    if (!secret) return false;
    try {
        const value = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
        const dot = value.lastIndexOf('.');
        if (dot <= 0) return false;
        const expected = createHmac('sha256', secret).update(value.slice(0, dot)).digest();
        const signature = Buffer.from(value.slice(dot + 1), 'base64');
        return expected.length === signature.length && timingSafeEqual(expected, signature);
    } catch {
        return false;
    }
}

export function hasDesktopDeviceSession(headers: Pick<Headers, 'get'>) {
    return (headers.get('cookie') ?? '').split(';').some(part => isDeviceSession(part.trim()));
}

export function filterDesktopCloudCookies(headers: Headers, options: { omitSession?: boolean; recoverLegacy?: boolean } = {}) {
    const cookie = headers.get('cookie');
    if (!cookie) return;
    const parts = cookie
        .split(';')
        .map(part => part.trim())
        .filter(Boolean);
    const omitSession = options.omitSession || parts.some(isDeviceSession);
    const excluded = new Set(omitSession ? getSessionCookieNamesToClear(cookie) : []);
    if (omitSession) {
        excluded.add('__Host-better-auth.session_token');
        // A desktop workspace URL can contain its slug, connection and query IDs.
        headers.delete('referer');
    }
    excluded.add(LOCAL_RECOVERY_COOKIE);
    // Only the recover handler can send a legacy token, after checking that
    // it wasn't issued by the on-device authority.
    if (!options.recoverLegacy) excluded.add(ANONYMOUS_RECOVERY_COOKIE);
    const filtered = parts.filter(part => !excluded.has(part.split('=', 1)[0]!.trim()));
    if (filtered.length) headers.set('cookie', filtered.join('; '));
    else headers.delete('cookie');
}

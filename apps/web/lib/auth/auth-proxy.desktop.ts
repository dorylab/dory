import 'server-only';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { boundDesktopSnapshot, clearDesktopAuthSnapshot, readDesktopAuthSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { DORY_DESKTOP_PROTOCOL_HEADER, getDesktopProtocolSchemeForAuth } from '@/lib/auth/desktop-protocol';
import { appendClearSessionCookieHeaders } from '@/lib/auth/session-cookie-cleanup';
import { ANONYMOUS_RECOVERY_COOKIE, filterDesktopCloudCookies, hasDesktopDeviceSession, LOCAL_RECOVERY_COOKIE } from './desktop-auth-cookies';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';

export function shouldProxyAuthRequest(): boolean {
    return isDesktopRuntime() && Boolean(getCloudApiBaseUrl());
}

export function shouldProxyCloudRequest(): boolean {
    return shouldProxyAuthRequest();
}

function getSetCookies(headers: Headers): string[] {
    const anyHeaders = headers as unknown as { getSetCookie?: () => string[] };
    if (typeof anyHeaders.getSetCookie === 'function') {
        return anyHeaders.getSetCookie();
    }

    const raw = headers.get('set-cookie');
    if (!raw) return [];
    return raw
        .split(/,(?=\s*[^;,\s]+=)/)
        .map(value => value.trim())
        .filter(Boolean);
}

function rewriteSetCookie(value: string, isSecureRequest: boolean): string {
    const parts = value.split(';');
    const [nameValue, ...attrs] = parts;
    const normalizedAttrs = attrs.map(attr => attr.trim());
    const isClearingCookie = /=\s*$/.test(nameValue) || normalizedAttrs.some(attr => /^max-age=0$/i.test(attr)) || normalizedAttrs.some(attr => /^expires=/i.test(attr));

    let rewrittenNameValue = nameValue;
    if (!isSecureRequest && /^__Secure-/i.test(nameValue)) {
        // Do not convert "__Secure-foo=; Max-Age=0" into "foo=; Max-Age=0",
        // otherwise a secure-cookie cleanup would accidentally delete non-secure session.
        if (isClearingCookie) {
            return '';
        }
        rewrittenNameValue = nameValue.replace(/^__Secure-/i, '');
    }

    const rewritten = normalizedAttrs
        .filter(attr => !/^domain=/i.test(attr))
        .map(attr => {
            if (!isSecureRequest && /^secure$/i.test(attr)) {
                return '';
            }
            if (!isSecureRequest && /^samesite=none$/i.test(attr)) {
                return 'SameSite=Lax';
            }
            return attr;
        })
        .filter(Boolean);

    return [rewrittenNameValue, ...rewritten].join('; ');
}

function rewriteCookieHeaderForUpstream(value: string): string {
    const parts = value
        .split(';')
        .map(part => part.trim())
        .filter(Boolean);
    const hasPlainSessionToken = parts.some(part => part.startsWith('better-auth.session_token='));
    const hasSecureSessionToken = parts.some(part => part.startsWith('__Secure-better-auth.session_token='));

    const rewritten = [...parts];
    if (hasPlainSessionToken && !hasSecureSessionToken) {
        const plain = parts.find(part => part.startsWith('better-auth.session_token='));
        if (plain) {
            rewritten.push(plain.replace('better-auth.session_token=', '__Secure-better-auth.session_token='));
        }
    }

    return rewritten.join('; ');
}

function redactHeaderValue(name: string, value: string): string {
    const key = name.toLowerCase();
    if (key === 'authorization' || key === 'cookie' || key === 'set-cookie') {
        return '[redacted]';
    }
    return value;
}

function formatHeadersForLog(headers: Headers): Record<string, string> {
    const result: Record<string, string> = {};
    headers.forEach((value, key) => {
        result[key] = redactHeaderValue(key, value);
    });
    return result;
}

export function createAuthProxyHeaders(incoming: Headers, baseUrl: string, pathname?: string): Headers {
    const headers = new Headers(incoming);

    headers.delete('host');
    headers.delete('connection');
    // Only the local Desktop service can receive this credential.
    headers.delete('x-dory-runtime-secret');

    const upstreamOrigin = new URL(baseUrl).origin;
    if (headers.has('origin')) headers.set('origin', upstreamOrigin);
    headers.set(DORY_DESKTOP_PROTOCOL_HEADER, getDesktopProtocolSchemeForAuth());

    const referer = headers.get('referer');
    if (referer) {
        const u = new URL(referer);
        headers.set('referer', upstreamOrigin + u.pathname + u.search);
    }

    filterDesktopCloudCookies(headers, {
        omitSession: isAccountSwitch(pathname),
        recoverLegacy: pathname === '/api/auth/anonymous/recover',
    });
    const cookieHeader = headers.get('cookie');
    if (cookieHeader) {
        headers.set('cookie', rewriteCookieHeaderForUpstream(cookieHeader));
    }

    return headers;
}

function isAccountSwitch(pathname?: string) {
    return Boolean(pathname && /^\/api\/(?:auth\/(?:sign-in|sign-up|verify-email)|electron\/auth\/(?:consume|sign-in|start))(?:\/|$)/.test(pathname));
}

export async function proxyAuthRequest(req: Request): Promise<Response> {
    const baseUrl = getCloudApiBaseUrl();
    if (!baseUrl) {
        return new Response('CLOUD_API_NOT_CONFIGURED', {
            status: 500,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
    }

    const incomingUrl = new URL(req.url);
    const targetUrl = new URL(incomingUrl.pathname + incomingUrl.search, baseUrl);
    const headers = createAuthProxyHeaders(req.headers, baseUrl, incomingUrl.pathname);

    headers.delete('host');
    headers.delete('connection');

    const method = req.method.toUpperCase();
    const body = method === 'GET' || method === 'HEAD' ? undefined : await req.arrayBuffer();

    console.log('[auth-proxy] upstream request', {
        method,
        targetUrl: targetUrl.toString(),
        headers: formatHeadersForLog(headers),
        bodyBytes: body ? body.byteLength : 0,
    });

    const upstream = await fetch(targetUrl.toString(), {
        method,
        headers,
        body,
        redirect: 'manual',
        signal:
            incomingUrl.pathname === '/api/auth/sign-in/anonymous' || incomingUrl.pathname === '/api/auth/sign-out'
                ? AbortSignal.any([req.signal, AbortSignal.timeout(4000)])
                : req.signal,
    });

    console.log('[auth-proxy] upstream response', {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: formatHeadersForLog(upstream.headers),
    });

    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.delete('set-cookie');
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');

    const isSecureRequest = incomingUrl.protocol === 'https:';
    const setCookies = getSetCookies(upstream.headers)
        .map(cookie => rewriteSetCookie(cookie, isSecureRequest))
        .filter(cookie => !cookie.startsWith(`${LOCAL_RECOVERY_COOKIE}=`))
        .filter(
            cookie =>
                !cookie.startsWith(`${ANONYMOUS_RECOVERY_COOKIE}=`) ||
                (upstream.ok && incomingUrl.pathname.startsWith('/api/auth/anonymous/')) ||
                incomingUrl.pathname === '/api/auth/delete-anonymous-user',
        )
        .filter(Boolean);
    for (const cookie of setCookies) {
        responseHeaders.append('set-cookie', cookie);
    }

    const hasSessionCookieFromUpstream = setCookies.some(cookie => {
        const firstPart = cookie.split(';')[0]?.trim() ?? '';
        return firstPart.startsWith('better-auth.session_token=') || firstPart.startsWith('__Secure-better-auth.session_token=');
    });

    if (!isSecureRequest && hasSessionCookieFromUpstream) {
        responseHeaders.append('set-cookie', '__Secure-better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
    }

    if (upstream.ok && hasSessionCookieFromUpstream && isAccountSwitch(incomingUrl.pathname) && hasDesktopDeviceSession(req.headers)) {
        // A pre-upgrade local user may switch accounts before the first session refresh.
        const { getDesktopGuestSession } = await import('./desktop-guest-session');
        const { appendDesktopRecoveryForSession } = await import('./anonymous-recovery');
        const local = await getDesktopGuestSession(req.headers);
        if (local) await appendDesktopRecoveryForSession(responseHeaders, local, req.url);
    }

    if (upstream.ok && incomingUrl.pathname === '/api/auth/sign-out') {
        const snapshot = readDesktopAuthSnapshot();
        if (!snapshot?.sessionBinding || boundDesktopSnapshot(req.headers, snapshot)) clearDesktopAuthSnapshot();
        appendClearSessionCookieHeaders(responseHeaders, req.headers.get('cookie'));
    }

    return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders,
    });
}

export async function proxyCloudRequest(req: Request): Promise<Response> {
    return proxyAuthRequest(req);
}

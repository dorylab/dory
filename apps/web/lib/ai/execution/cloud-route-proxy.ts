import type { GuestAuthorization } from '../desktop-guest-store';
import 'server-only';

import type { NextRequest } from 'next/server';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { filterDesktopCloudCookies } from '@/lib/auth/desktop-auth-cookies';

const FORWARDED_HEADERS = ['content-type', 'cookie', 'authorization', 'x-connection-id', 'accept-language', 'origin', 'referer', 'user-agent'];

// A model can outlive its request (tool calls, retries, background titles).
// Check the original approval again at send time and abort in-flight requests on revocation.
export function cloudRequestSignal(consent?: AbortSignal, caller?: AbortSignal) {
    if (consent?.aborted || (!consent && isDesktopRuntime())) throw new Error('AI_GUEST_CONSENT_REQUIRED');
    return consent && caller ? AbortSignal.any([consent, caller]) : (consent ?? caller);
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

export function buildCloudForwardHeaders(req: NextRequest, baseUrl?: string): Headers {
    const headers = new Headers();
    for (const key of FORWARDED_HEADERS) {
        const value = req.headers.get(key);
        if (value) headers.set(key, value);
    }

    headers.delete('host');
    headers.delete('connection');

    if (isDesktopRuntime() && (!baseUrl || new URL(baseUrl).origin !== new URL(req.url).origin)) filterDesktopCloudCookies(headers);
    if (baseUrl) {
        const upstreamOrigin = new URL(baseUrl).origin;
        if (headers.has('origin')) headers.set('origin', upstreamOrigin);

        const referer = headers.get('referer');
        if (referer) {
            try {
                const u = new URL(referer);
                headers.set('referer', upstreamOrigin + u.pathname + u.search);
            } catch {
                headers.delete('referer');
            }
        }
    }

    const cookieHeader = headers.get('cookie');
    if (cookieHeader) {
        headers.set('cookie', rewriteCookieHeaderForUpstream(cookieHeader));
    }

    return headers;
}

export async function proxyCloudAiRoute(
    req: NextRequest,
    baseUrl: string | null,
    pathname: string,
    options?: {
        body?: unknown;
        guestAuth?: GuestAuthorization;
        consentSignal?: AbortSignal;
    },
): Promise<Response | null> {
    if (!baseUrl) {
        return new Response('CLOUD_API_NOT_CONFIGURED', {
            status: 500,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
    }

    let currentOrigin: string | null = null;
    try {
        currentOrigin = new URL(req.url).origin;
    } catch {
        currentOrigin = null;
    }

    const target = new URL(pathname, baseUrl);
    if (currentOrigin && target.origin === currentOrigin) {
        return new Response('CLOUD_API_URL_MUST_DIFFER_FROM_LOCAL_ORIGIN', {
            status: 500,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
    }

    const method = req.method.toUpperCase();
    const shouldSendBody = method !== 'GET' && method !== 'HEAD';
    const body = !shouldSendBody ? undefined : options && 'body' in options ? JSON.stringify(options.body) : await req.text();

    const upstream = options?.guestAuth
        ? await options.guestAuth.post(target, body ?? '{}', req.signal)
        : await fetch(target.toString(), {
              method,
              headers: buildCloudForwardHeaders(req, baseUrl),
              redirect: 'error',
              signal: cloudRequestSignal(options?.consentSignal, req.signal),
              body,
          });

    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.delete('set-cookie');
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');

    return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders,
    });
}

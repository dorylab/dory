import { headers } from 'next/headers';
import { hasDesktopDeviceSession } from '@/lib/auth/desktop-auth-cookies';
import { boundDesktopSnapshot } from '@/lib/auth/desktop-auth-snapshot';
import { createAuthProxyHeaders } from '@/lib/auth/auth-proxy';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import { getRuntimeForServer } from '@dory/shared/runtime';

export type DesktopCloudState = 'available' | 'not_configured' | 'unreachable';

export type DesktopCloudResponse =
    | {
          state: 'available';
          response: Response;
          baseUrl: string;
      }
    | {
          state: 'not_configured' | 'unreachable';
          response: null;
          baseUrl: string | null;
      };

// This hint prevents cloud requests. Authorization still uses the verified session and workspace.
export function isLocalUserRequest(incoming: Headers) {
    if (getRuntimeForServer() !== 'desktop') return false;
    const snapshot = boundDesktopSnapshot(incoming);
    return snapshot ? Boolean(snapshot.user.isAnonymous) : hasDesktopDeviceSession(incoming);
}

export async function fetchDesktopCloud(pathname: string, init: RequestInit = {}): Promise<DesktopCloudResponse> {
    if (getRuntimeForServer() !== 'desktop') {
        return {
            state: 'not_configured',
            response: null,
            baseUrl: null,
        };
    }

    const baseUrl = getCloudApiBaseUrl();
    if (!baseUrl) {
        return {
            state: 'not_configured',
            response: null,
            baseUrl: null,
        };
    }

    const incomingHeaders = await headers();
    // Session refresh still needs auth and access endpoints for legacy cloud accounts.
    if (
        (pathname.startsWith('/api/organization/billing') || pathname.startsWith('/api/organization/ai-providers') || pathname.startsWith('/api/data-agent')) &&
        isLocalUserRequest(incomingHeaders)
    ) {
        return { state: 'not_configured', response: null, baseUrl: null };
    }
    const forwardedHeaders = createAuthProxyHeaders(incomingHeaders, baseUrl);
    const requestHeaders = new Headers(forwardedHeaders);
    const initHeaders = new Headers(init.headers ?? {});
    initHeaders.forEach((value, key) => {
        requestHeaders.set(key, value);
    });

    try {
        const response = await fetch(new URL(pathname, baseUrl).toString(), {
            ...init,
            headers: requestHeaders,
            cache: init.cache ?? 'no-store',
            signal: init.signal ?? AbortSignal.timeout(10000),
        });

        return {
            state: 'available',
            response,
            baseUrl,
        };
    } catch {
        return {
            state: 'unreachable',
            response: null,
            baseUrl,
        };
    }
}

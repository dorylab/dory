import { getDesktopGuestSession } from './desktop-guest-session';
import { hasDesktopDeviceSession } from './desktop-auth-cookies';
import { headers } from 'next/headers';
import type { NextRequest } from 'next/server';
import { cache } from 'react';
import { createSessionResolver } from '@dory/auth-core';

import { refreshDesktopWorkspace } from '@/lib/server/desktop-workspace-session';
import { desktopSessionBinding, boundDesktopSnapshot, buildDesktopAuthSnapshotSession } from './desktop-auth-snapshot';
import { getAuth } from '../auth';
import { createAuthProxyHeaders, shouldProxyAuthRequest } from './auth-proxy.desktop';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { recordRequestIdentity } from './request-identity';

export { resolvedRequestIdentity } from './request-identity';

const resolveSession = createSessionResolver({
    getAuth,
    shouldProxyAuthRequest,
    createAuthProxyHeaders,
    getCloudApiBaseUrl,
    getRuntime: getRuntimeForServer,
});

async function resolveSessionFromHeaders(reqHeaders: Headers, url: string | null) {
    let snapshot = boundDesktopSnapshot(reqHeaders);
    if (!snapshot) {
        const guest = await getDesktopGuestSession(reqHeaders);
        if (guest) return guest;
        if (shouldProxyAuthRequest()) {
            if (!desktopSessionBinding(reqHeaders) || hasDesktopDeviceSession(reqHeaders)) return null;
            const refreshed = await refreshDesktopWorkspace({ headers: reqHeaders });
            if (!refreshed.ok) return null;
            snapshot = boundDesktopSnapshot(reqHeaders);
        }
    }
    if (snapshot?.localWorkspace) {
        return buildDesktopAuthSnapshotSession(snapshot);
    }
    if (shouldProxyAuthRequest()) return null;
    return resolveSession({
        headers: reqHeaders,
        url,
    });
}

const getSessionFromCurrentRequest = cache(async () => {
    const reqHeaders = await headers();
    return resolveSessionFromHeaders(reqHeaders, null);
});

export async function getSessionFromRequest(req?: NextRequest) {
    if (req) {
        const session = await resolveSessionFromHeaders(req.headers, req.url);
        recordRequestIdentity(req, session?.user?.id, session?.session?.id);
        return session;
    }

    return getSessionFromCurrentRequest();
}

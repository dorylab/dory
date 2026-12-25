// lib/auth/session.ts

import { headers } from 'next/headers';
import type { NextRequest } from 'next/server';
import { cache } from 'react';
import { createSessionResolver } from '@dory/auth-core';
import { getAuth } from '../auth';
import { createAuthProxyHeaders, shouldProxyAuthRequest } from './auth-proxy';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';
import { getRuntimeForServer } from '@dory/shared/runtime';

const resolveSession = createSessionResolver({
    getAuth,
    shouldProxyAuthRequest,
    createAuthProxyHeaders,
    getCloudApiBaseUrl,
    getRuntime: getRuntimeForServer,
});

function normalizeSessionCookieHeader(headers: Headers): Headers {
    const next = new Headers(headers);
    const cookie = next.get('cookie');
    if (!cookie) return next;

    const parts = cookie
        .split(';')
        .map(part => part.trim())
        .filter(Boolean);
    const hasPlain = parts.some(part => part.startsWith('better-auth.session_token='));
    const hasSecure = parts.some(part => part.startsWith('__Secure-better-auth.session_token='));

    if (hasPlain && !hasSecure) {
        const plain = parts.find(part => part.startsWith('better-auth.session_token='));
        if (plain) {
            parts.push(plain.replace('better-auth.session_token=', '__Secure-better-auth.session_token='));
            next.set('cookie', parts.join('; '));
        }
    }

    return next;
}

async function resolveSessionFromHeaders(reqHeaders: Headers, url: string | null) {
    const normalizedHeaders = normalizeSessionCookieHeader(reqHeaders);

    const session = await resolveSession({
        headers: normalizedHeaders,
        url,
    });
    return session;
}

const getSessionFromCurrentRequest = cache(async () => {
    const reqHeaders = await headers();
    return resolveSessionFromHeaders(reqHeaders, null);
});

// Observability may reuse verified IDs without another auth lookup. Never retain
// session tokens, or use this best-effort metadata to authorize a request.
const requestIdentities = new WeakMap<NextRequest, { userId: string; sessionId?: string }>();

export function resolvedRequestIdentity(req?: NextRequest | null) {
    return req ? requestIdentities.get(req) : undefined;
}

export async function getSessionFromRequest(req?: NextRequest) {
    if (req) {
        const session = await resolveSessionFromHeaders(req.headers, req.url);
        if (session?.user?.id) requestIdentities.set(req, { userId: session.user.id, sessionId: session.session?.id });
        else requestIdentities.delete(req);
        return session;
    }

    return getSessionFromCurrentRequest();
}

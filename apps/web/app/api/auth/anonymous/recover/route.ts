import { NextResponse } from 'next/server';
import { serializeSignedCookie } from 'better-call';
import { proxyAuthRequest } from '@/lib/auth/auth-proxy';
import { getAuth } from '@/lib/auth';
import {
    appendClearAnonymousRecoveryCookieHeader,
    appendAnonymousRecoveryCookieHeader,
    clearAnonymousRecovery,
    issueAnonymousRecoveryToken,
    resolveAnonymousRecovery,
} from '@/lib/auth/anonymous-recovery';
import { LOCAL_RECOVERY_COOKIE } from '@/lib/auth/desktop-auth-cookies';
import { buildSessionOrganizationPatch } from '@/lib/auth/migration-state';
import { isDesktopAuthRequest, resolveSessionLifetime } from '@/lib/auth/session-lifetime';
import { isDesktopRuntime } from '@dory/shared/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
    const recovery = await resolveAnonymousRecovery(req.headers);
    if (recovery.source === 'cloud') {
        const response = await proxyAuthRequest(req);
        if (response.ok) appendClearAnonymousRecoveryCookieHeader(response.headers, req.url, LOCAL_RECOVERY_COOKIE);
        return response;
    }

    if (!recovery.payload) {
        const response = NextResponse.json({ error: recovery.invalid ? 'ANONYMOUS_RECOVERY_INVALID' : 'ANONYMOUS_RECOVERY_NOT_FOUND' }, { status: 401 });
        // A failed return must not turn the next desktop launch into first use.
        if (!isDesktopRuntime()) clearAnonymousRecovery(response.headers, req.url);
        return response;
    }

    const recoverableUser = recovery.payload;
    const auth = await getAuth();
    const ctx = await auth.$context;
    const desktopRequest = isDesktopRuntime() || isDesktopAuthRequest(req.headers);
    const lifetime = resolveSessionLifetime({
        desktop: desktopRequest,
    });
    const session = await ctx.internalAdapter.createSession(
        recoverableUser.userId,
        false,
        {
            expiresAt: lifetime.expiresAt,
        },
        true,
    );

    if (!session) {
        return NextResponse.json({ error: 'FAILED_TO_CREATE_SESSION' }, { status: 500 });
    }

    const sessionPatch = buildSessionOrganizationPatch({
        activeOrganizationId: recoverableUser.activeOrganizationId,
    });
    if (sessionPatch) {
        await ctx.internalAdapter.updateSession(session.token, sessionPatch);
    }

    const baseAttrs = ctx.authCookies.sessionToken.attributes ?? {};
    const sessionCookie = await serializeSignedCookie(ctx.authCookies.sessionToken.name, session.token, ctx.secret, {
        ...baseAttrs,
        maxAge: lifetime.cookieMaxAgeSeconds,
    });

    const response = NextResponse.json({ success: true });
    response.headers.append('set-cookie', sessionCookie);
    const refreshedRecoveryToken = await issueAnonymousRecoveryToken({
        userId: recoverableUser.userId,
        activeOrganizationId: recoverableUser.activeOrganizationId,
    });
    appendAnonymousRecoveryCookieHeader(response.headers, {
        ...(desktopRequest
            ? {
                  maxAgeSeconds: lifetime.cookieMaxAgeSeconds,
              }
            : {}),
        requestUrl: req.url,
        token: refreshedRecoveryToken,
    });
    if (isDesktopRuntime() && recovery.source === 'legacy') appendClearAnonymousRecoveryCookieHeader(response.headers, req.url);
    return response;
}

export async function DELETE(req: Request) {
    const response = NextResponse.json({ success: true });
    clearAnonymousRecovery(response.headers, req.url);
    return response;
}

import { NextRequest, NextResponse } from 'next/server';
import { proxyAuthRequest, shouldProxyAuthRequest } from '@/lib/auth/auth-proxy';
import { getDesktopGuestSession } from '@/lib/auth/desktop-guest-session';
import { hasDesktopDeviceSession } from '@/lib/auth/desktop-auth-cookies';
import { desktopSessionBinding } from '@/lib/auth/desktop-auth-snapshot';
import { getAuth } from '@/lib/auth';
import { getSessionFromRequest } from '@/lib/auth/session';
import { bootstrapAnonymousOrganization } from '@/lib/auth/anonymous';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { appendAnonymousRecoveryCookieHeader, issueAnonymousRecoveryToken } from '@/lib/auth/anonymous-recovery';
import { isDesktopAuthRequest, resolveSessionLifetime } from '@/lib/auth/session-lifetime';
import { isDesktopRuntime } from '@dory/shared/runtime';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
    const desktopProxy = shouldProxyAuthRequest();
    const session = desktopProxy ? await getDesktopGuestSession(req.headers) : await getSessionFromRequest(req);
    if (!session?.user?.id) {
        // Cloud anonymous sessions are initialized by the same authority that signed them.
        if (desktopProxy && desktopSessionBinding(req.headers) && !hasDesktopDeviceSession(req.headers)) return proxyAuthRequest(req);
        return NextResponse.json({ error: 'UNAUTHORIZED' }, { status: 401 });
    }

    if (!isAnonymousUser(session.user)) {
        return NextResponse.json({ error: 'ANONYMOUS_SESSION_REQUIRED' }, { status: 403 });
    }

    try {
        const desktopRequest = isDesktopRuntime() || isDesktopAuthRequest(req.headers);
        const auth = await getAuth();
        const organization = await bootstrapAnonymousOrganization({
            auth,
            session,
        });

        const response = NextResponse.json({
            organizationId: organization.id,
            organizationSlug: organization.slug ?? organization.id,
            organizationName: organization.name,
        });

        const token = await issueAnonymousRecoveryToken({
            userId: session.user.id,
            activeOrganizationId: organization.id,
        });
        appendAnonymousRecoveryCookieHeader(response.headers, {
            ...(desktopRequest
                ? {
                      maxAgeSeconds: resolveSessionLifetime({
                          desktop: true,
                      }).cookieMaxAgeSeconds,
                  }
                : {}),
            requestUrl: req.url,
            token,
        });

        return response;
    } catch (error) {
        console.error('[auth][anonymous-bootstrap] failed', error);
        return NextResponse.json({ error: 'ANONYMOUS_BOOTSTRAP_FAILED' }, { status: 500 });
    }
}

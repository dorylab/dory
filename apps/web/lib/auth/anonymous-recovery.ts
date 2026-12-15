import { createHmac, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { getAuth } from '@/lib/auth';
import { shouldProxyAuthRequest } from '@/lib/auth/auth-proxy';
import { getClient } from '@dory/database/postgres/client';
import { schema } from '@dory/database/schema';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { ANONYMOUS_RECOVERY_COOKIE, LOCAL_RECOVERY_COOKIE } from './desktop-auth-cookies';
import type { getDesktopGuestSession } from './desktop-guest-session';
import { getActiveOrganizationIdFromSession } from './current-organization';
import { DESKTOP_SESSION_COOKIE_TTL_SECONDS } from './session-lifetime';

const ANONYMOUS_RECOVERY_COOKIE_TTL_SECONDS = 60 * 60 * 24 * 180;
const ANONYMOUS_RECOVERY_TOKEN_VERSION = 1;

type AnonymousRecoveryPayload = {
    version: number;
    userId: string;
    activeOrganizationId: string | null;
};

function toBase64Url(input: string) {
    return Buffer.from(input, 'utf8').toString('base64url');
}

function fromBase64Url(input: string) {
    return Buffer.from(input, 'base64url').toString('utf8');
}

async function getRecoverySecret() {
    const auth = await getAuth();
    const ctx = await auth.$context;
    return ctx.secret;
}

async function signRecoveryPayload(payload: AnonymousRecoveryPayload) {
    const secret = await getRecoverySecret();
    const encodedPayload = toBase64Url(JSON.stringify(payload));
    const signature = createHmac('sha256', secret).update(encodedPayload).digest('base64url');
    return `${encodedPayload}.${signature}`;
}

async function verifyRecoveryToken(token: string): Promise<AnonymousRecoveryPayload | null> {
    const [encodedPayload, providedSignature, extra] = token.split('.');
    if (!encodedPayload || !providedSignature || extra !== undefined) {
        return null;
    }

    const secret = await getRecoverySecret();
    const expectedSignature = createHmac('sha256', secret).update(encodedPayload).digest();
    const providedSignatureBuffer = Buffer.from(providedSignature, 'base64url');

    if (expectedSignature.length !== providedSignatureBuffer.length || !timingSafeEqual(expectedSignature, providedSignatureBuffer)) {
        return null;
    }

    try {
        const payload = JSON.parse(fromBase64Url(encodedPayload)) as AnonymousRecoveryPayload;
        if (payload.version !== ANONYMOUS_RECOVERY_TOKEN_VERSION || !payload.userId) {
            return null;
        }
        return {
            version: ANONYMOUS_RECOVERY_TOKEN_VERSION,
            userId: payload.userId,
            activeOrganizationId: payload.activeOrganizationId ?? null,
        };
    } catch {
        return null;
    }
}

function buildCookieValue(options: { name: string; value: string; maxAge?: number; secure?: boolean }) {
    const parts = [`${options.name}=${options.value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];

    if (typeof options.maxAge === 'number') {
        parts.push(`Max-Age=${options.maxAge}`);
    }

    if (options.secure) {
        parts.push('Secure');
    }

    return parts.join('; ');
}

function getSecureCookieFlag(requestUrl?: string | null) {
    if (!requestUrl) {
        return false;
    }

    try {
        return new URL(requestUrl).protocol === 'https:';
    } catch {
        return false;
    }
}

function readCookie(headers: Pick<Headers, 'get'>, cookieName: string) {
    const cookieHeader = headers.get('cookie');
    if (!cookieHeader) {
        return null;
    }

    const cookies = cookieHeader
        .split(';')
        .map(part => part.trim())
        .filter(Boolean);

    for (const cookie of cookies) {
        const separatorIndex = cookie.indexOf('=');
        if (separatorIndex <= 0) {
            continue;
        }

        const name = cookie.slice(0, separatorIndex);
        if (name !== cookieName) {
            continue;
        }

        return cookie.slice(separatorIndex + 1);
    }

    return null;
}

export function getAnonymousRecoveryCookieName() {
    return ANONYMOUS_RECOVERY_COOKIE;
}

export function hasDesktopAnonymousRecovery(headers: Pick<Headers, 'get'>) {
    return Boolean(readCookie(headers, LOCAL_RECOVERY_COOKIE) || readCookie(headers, ANONYMOUS_RECOVERY_COOKIE));
}

export function appendAnonymousRecoveryCookieHeader(headers: Headers, options: { maxAgeSeconds?: number; requestUrl?: string | null; token: string }) {
    headers.append(
        'set-cookie',
        buildCookieValue({
            name: isDesktopRuntime() ? LOCAL_RECOVERY_COOKIE : ANONYMOUS_RECOVERY_COOKIE,
            value: options.token,
            maxAge: options.maxAgeSeconds ?? ANONYMOUS_RECOVERY_COOKIE_TTL_SECONDS,
            secure: getSecureCookieFlag(options.requestUrl),
        }),
    );
}

export function appendClearAnonymousRecoveryCookieHeader(headers: Headers, requestUrl?: string | null, cookieName = ANONYMOUS_RECOVERY_COOKIE) {
    headers.append(
        'set-cookie',
        buildCookieValue({
            name: cookieName,
            value: '',
            maxAge: 0,
            secure: getSecureCookieFlag(requestUrl),
        }),
    );
}

export async function issueAnonymousRecoveryToken(input: { userId: string; activeOrganizationId?: string | null }) {
    return signRecoveryPayload({
        version: ANONYMOUS_RECOVERY_TOKEN_VERSION,
        userId: input.userId,
        activeOrganizationId: input.activeOrganizationId ?? null,
    });
}

export async function appendDesktopRecoveryForSession(headers: Headers, session: NonNullable<Awaited<ReturnType<typeof getDesktopGuestSession>>>, requestUrl: string) {
    const token = await issueAnonymousRecoveryToken({ userId: session.user.id, activeOrganizationId: getActiveOrganizationIdFromSession(session) });
    appendAnonymousRecoveryCookieHeader(headers, { token, requestUrl, maxAgeSeconds: DESKTOP_SESSION_COOKIE_TTL_SECONDS });
}

export async function resolveAnonymousRecovery(headers: Headers) {
    const local = isDesktopRuntime() && readCookie(headers, LOCAL_RECOVERY_COOKIE);
    if (local) {
        const payload = await resolveRecoverableAnonymousPayload(await verifyRecoveryToken(local));
        if (payload) return { source: 'local', payload } as const;
    }
    const legacy = readCookie(headers, ANONYMOUS_RECOVERY_COOKIE);
    const payload = legacy ? await verifyRecoveryToken(legacy) : null;
    if (legacy && !payload && shouldProxyAuthRequest()) return { source: 'cloud' } as const;
    return { source: 'legacy', payload: await resolveRecoverableAnonymousPayload(payload), invalid: Boolean(payload) } as const;
}

export function clearAnonymousRecovery(headers: Headers, requestUrl: string) {
    if (isDesktopRuntime()) appendClearAnonymousRecoveryCookieHeader(headers, requestUrl, LOCAL_RECOVERY_COOKIE);
    appendClearAnonymousRecoveryCookieHeader(headers, requestUrl);
}

export async function resolveRecoverableAnonymousUser(token: string | null | undefined) {
    if (!token) {
        return null;
    }

    const payload = await verifyRecoveryToken(token);
    if (payload && shouldProxyAuthRequest()) {
        return payload;
    }
    return resolveRecoverableAnonymousPayload(payload);
}

export async function resolveRecoverableAnonymousPayload(payload: AnonymousRecoveryPayload | null | undefined) {
    if (!payload) {
        return null;
    }

    const db = await getClient();
    const [user] = await db
        .select({
            id: schema.user.id,
            isAnonymous: schema.user.isAnonymous,
        })
        .from(schema.user)
        .where(eq(schema.user.id, payload.userId))
        .limit(1);

    if (!user?.isAnonymous) {
        return null;
    }

    return payload;
}

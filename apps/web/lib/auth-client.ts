// lib/auth/client.ts — only import in client components
'use client';
import { dashClient, sentinelClient } from '@better-auth/infra/client';
import { stripeClient } from '@better-auth/stripe/client';
import { createAuthClient } from 'better-auth/react';
import { anonymousClient, inferOrgAdditionalFields, organizationClient } from 'better-auth/client/plugins';
import { translate } from '@dory/i18n/translate';
import { getClientLocale } from '@dory/i18n/client';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { getAuthBaseUrl } from '@/lib/client/auth-runtime';
import { env } from 'next-runtime-env';
import type { getAuth } from './auth';
import { organizationAc, organizationRoles } from './auth/organization-ac';

const authBaseUrl = getAuthBaseUrl();
const sentinelEnabled = typeof window !== 'undefined' && env('NEXT_PUBLIC_BETTER_AUTH_SENTINEL_ENABLED') === 'true';

function createDoryAuthClient(withSentinel: boolean) {
    return createAuthClient({
        // Same origin: omit baseURL
        // Cross-origin (gateway/subdomain): baseURL: process.env.NEXT_PUBLIC_AUTH_ORIGIN,
        ...(authBaseUrl ? { baseURL: authBaseUrl } : {}),
        plugins: [
            dashClient(),
            ...(withSentinel ? [sentinelClient({ identifyUrl: env('NEXT_PUBLIC_BETTER_AUTH_SENTINEL_IDENTIFY_URL') || undefined, autoSolveChallenge: true })] : []),
            anonymousClient(),
            organizationClient({
                ac: organizationAc,
                roles: organizationRoles,
                dynamicAccessControl: { enabled: true },
                schema: inferOrgAdditionalFields<Awaited<ReturnType<typeof getAuth>>>(),
            }),
            stripeClient({
                subscription: true,
            }),
        ],
    });
}

// Sentinel starts a remote device identification as soon as it is initialized.
// Local sessions must work offline. Defer this plugin until an account action.
export const authClient = createDoryAuthClient(sentinelEnabled && !isDesktopRuntime());
let desktopAccountClient: typeof authClient | undefined;
export function getAccountAuthClient() {
    if (!isDesktopRuntime() || !sentinelEnabled) return authClient;
    return (desktopAccountClient ??= createDoryAuthClient(true));
}

// ==== Wrapper: social login ====
export function signInViaGithub(redirectTo = '/') {
    // Usually triggers a redirect; return value is not used
    return getAccountAuthClient().signIn.social({
        provider: 'github',
        callbackURL: redirectTo,
        // Recommended: add an error redirect
        errorCallbackURL: '/auth/error',
    });
}

export function signInViaGoogle(redirectTo = '/') {
    // Usually triggers a redirect; return value is not used
    return getAccountAuthClient().signIn.social({
        provider: 'google',
        callbackURL: redirectTo,
        // Recommended: add an error redirect
        errorCallbackURL: '/auth/error',
    });
}

// ==== Sign up ====
export async function signUpViaEmail(name: string, email: string, password: string, redirectTo = '/') {
    // Sign-up usually auto-signs-in (can be disabled server-side)
    return getAccountAuthClient().signUp.email(
        { name, email, password, callbackURL: redirectTo },
        {
            onError: ctx => {
                // Centralized toast/notice
                console.error('signUp error:', ctx.error);
            },
        },
    );
}

// ==== Sign in ====
export async function signInViaEmail(email: string, password: string, redirectTo = '/') {
    return getAccountAuthClient().signIn.email(
        { email, password, callbackURL: redirectTo },
        {
            onError: ctx => {
                const locale = getClientLocale();
                if (ctx.error.status === 403) {
                    // Email verification required if requireEmailVerification is enabled
                    alert(translate(locale, 'Auth.EmailVerifyRequired'));
                }
                alert(ctx.error.message || translate(locale, 'Auth.SignInFailed'));
            },
        },
    );
}

// Optional: destructure directly from the singleton
export const { signIn, signUp, signOut, useSession } = authClient;

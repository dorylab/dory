import type { DesktopAuthSnapshot } from './desktop-auth-snapshot';

type Workspace = { id?: string | null; slug?: string | null };

export function desktopAuthReturnPath(callbackURL: string | null | undefined, workspace?: Workspace | null) {
    if (typeof callbackURL !== 'string' || !callbackURL.startsWith('/') || callbackURL.startsWith('//') || callbackURL.includes('\\')) return '/';
    const origin = 'https://dory.invalid';
    const url = URL.canParse(callbackURL, origin) ? new URL(callbackURL, origin) : null;
    if (!url || url.origin !== origin || url.pathname.startsWith('//') || /^\/(?:sign-in|sign-up|welcome|reset-password)\/?$/.test(url.pathname)) return '/';

    // After switching accounts, an old local workspace URL must not reactivate
    // that workspace. Non-workspace destinations such as MCP retain their query.
    const [, segment] = url.pathname.split('/');
    if (workspace !== undefined && segment && !['mcp', 'organization', 'create-organization'].includes(segment) && segment !== workspace?.id && segment !== workspace?.slug) {
        return '/';
    }
    return url.pathname + url.search + url.hash;
}

export function desktopSignInRedirect(snapshot: DesktopAuthSnapshot | null, callbackURL: string | null | undefined) {
    return snapshot?.user.id && !snapshot.user.isAnonymous ? desktopAuthReturnPath(callbackURL) : null;
}

type DesktopAuthCallback = { type: 'reset'; token: string } | { type: 'ticket'; ticket: string } | { type: 'error'; message?: string };

export function parseDesktopAuthCallback(deepLink: string): DesktopAuthCallback {
    if (!URL.canParse(deepLink)) return { type: 'error' };
    const url = new URL(deepLink);
    const error = url.searchParams.get('error');
    if (error) return { type: 'error', message: error };
    const path = url.pathname && url.pathname !== '/' ? url.pathname : `/${url.hostname}`;
    if (path === '/reset-password') {
        const token = url.searchParams.get('token');
        return token ? { type: 'reset', token } : { type: 'error' };
    }
    const ticket = url.searchParams.get('ticket');
    return path === '/auth-complete' && ticket ? { type: 'ticket', ticket } : { type: 'error' };
}

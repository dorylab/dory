import { desktopAuthReturnPath } from '@/lib/auth/desktop-sign-in';
import { authFetch } from '@/lib/client/auth-fetch';
import { refreshDesktopAuthSnapshot } from '@/lib/client/desktop-auth-snapshot';

export async function startDesktopProvider(provider: 'github' | 'google') {
    const response = await authFetch(`/api/electron/auth/start/${provider}`);
    const result = await response.json().catch(() => null);
    if (!response.ok || typeof result?.url !== 'string' || !result.url || !window.authBridge) throw new Error('Unable to open provider');
    await window.authBridge.openExternal(result.url);
}

export async function finishDesktopSignIn(callbackURL?: string | null) {
    const snapshot = await refreshDesktopAuthSnapshot().catch(() => null);
    // A full navigation clears cached data and the previous account's client state.
    window.location.replace(desktopAuthReturnPath(callbackURL, snapshot?.organization ?? null));
}

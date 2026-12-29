import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { decrypt, encrypt } from '@dory/shared/utils/crypto';
import { z } from 'zod';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';

const credential = z.object({ token: z.string().min(1), expiresAt: z.string().datetime() });
const stateSchema = z.object({
    installation: z.string().uuid(),
    decisions: z.record(z.string(), z.enum(['allowed', 'declined'])).default({}),
    // The current session binding and any trial credential are cleared on sign-out.
    consent: z
        .object({
            id: z.string().uuid(),
            userId: z.string(),
            origin: z.string(),
            encrypted: z.string().optional(),
        })
        .optional(),
});
type State = z.infer<typeof stateSchema>;
export type DesktopAiConsent = 'pending' | 'allowed' | 'declined';
type Credential = z.infer<typeof credential>;
type ActiveConsent = { id: string; controller: AbortController; pending?: Promise<Credential> };
const globalStore = globalThis as typeof globalThis & { doryGuestAi?: Map<string, ActiveConsent> };
const active = (globalStore.doryGuestAi ??= new Map<string, ActiveConsent>());

function file(snapshot: string) {
    return path.join(path.dirname(snapshot), 'guest-ai.json');
}

function decisionKey(userId: string, origin: string) {
    return createHash('sha256')
        .update(JSON.stringify([userId, origin]))
        .digest('hex');
}

function read(snapshot: string): State | null {
    try {
        const state = stateSchema.parse(JSON.parse(fs.readFileSync(file(snapshot), 'utf8')));
        // Older versions kept an approval only for the current guest.
        if (state.consent) state.decisions[decisionKey(state.consent.userId, state.consent.origin)] ??= 'allowed';
        return state;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        // A corrupt approval must neither authorize a request nor break local sign-in.
        if (error instanceof SyntaxError || error instanceof z.ZodError) return null;
        throw new Error('AI_GUEST_UNAVAILABLE');
    }
}

function write(snapshot: string, state: State) {
    fs.mkdirSync(path.dirname(snapshot), { recursive: true });
    const tmp = file(snapshot) + '.' + randomUUID();
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file(snapshot));
}

export function readDesktopAiConsent(snapshot: string, userId: string, base: string): DesktopAiConsent {
    return read(snapshot)?.decisions[decisionKey(userId, new URL(base).origin)] ?? 'pending';
}

// Keep the decision independent of the short-lived credential and in-flight requests.
function endSession(snapshot: string, state: State, consent: NonNullable<State['consent']>) {
    active.get(snapshot)?.controller.abort();
    active.delete(snapshot);
    const base = getCloudApiBaseUrl();
    if (consent.encrypted && base && consent.origin === new URL(base).origin) {
        void decrypt(consent.encrypted)
            .then(raw =>
                fetch(new URL('/api/ai/guest/session', base), {
                    method: 'DELETE',
                    redirect: 'error',
                    cache: 'no-store',
                    signal: AbortSignal.timeout(5000),
                    headers: { 'x-dory-guest-installation': state.installation, 'x-dory-guest-token': credential.parse(JSON.parse(raw)).token },
                }),
            )
            .catch(() => undefined);
    }
}

export function clearDesktopAiSession(snapshot: string, exceptUserId?: string) {
    const state = read(snapshot);
    const consent = state?.consent;
    if (!state || !consent || consent.userId === exceptUserId) return;
    delete state.consent;
    write(snapshot, state);
    endSession(snapshot, state, consent);
}

export function setDesktopAiConsent(snapshot: string, userId: string, base: string, allowed: boolean) {
    const state: State = read(snapshot) ?? { installation: randomUUID(), decisions: {} };
    const origin = new URL(base).origin;
    const previous = state.consent;
    const same = previous?.userId === userId && previous.origin === origin;
    state.decisions[decisionKey(userId, origin)] = allowed ? 'allowed' : 'declined';
    if (allowed && !same) state.consent = { id: randomUUID(), userId, origin };
    if (!allowed && same) delete state.consent;
    write(snapshot, state);
    if (previous && previous !== state.consent) endSession(snapshot, state, previous);
}

async function issue(snapshot: string, base: string, state: State, signal: AbortSignal) {
    const consent = state.consent!;
    const cached = consent.encrypted
        ? await decrypt(consent.encrypted)
              .then(value => credential.parse(JSON.parse(value)))
              .catch(() => null)
        : null;
    if (cached && Date.parse(cached.expiresAt) > Date.now() + 60000) return cached;
    const headers = new Headers({ 'x-dory-guest-installation': state.installation });
    const request = () =>
        fetch(new URL('/api/ai/guest/session', base), {
            method: 'POST',
            headers,
            signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
            cache: 'no-store',
            redirect: 'error',
        });
    if (cached && Date.parse(cached.expiresAt) > Date.now()) headers.set('x-dory-guest-token', cached.token);
    let response = await request();
    if (response.status === 401 && headers.has('x-dory-guest-token')) {
        headers.delete('x-dory-guest-token');
        response = await request();
    }
    if (!response.ok) throw new Error(response.status === 429 ? 'AI_GUEST_RATE_LIMITED' : 'AI_GUEST_UNAVAILABLE');
    const value = credential.parse(await response.json());
    const encrypted = await encrypt(JSON.stringify(value));
    signal.throwIfAborted();
    const latest = read(snapshot);
    if (latest?.consent?.id !== consent.id) throw new Error('AI_GUEST_CONSENT_REQUIRED');
    latest.consent.encrypted = encrypted;
    write(snapshot, latest);
    return value;
}

function activeConsent(snapshot: string, userId: string, base: string) {
    const state = read(snapshot);
    const origin = new URL(base).origin;
    if (!state || state.decisions[decisionKey(userId, origin)] !== 'allowed') throw new Error('AI_GUEST_CONSENT_REQUIRED');
    // Returning to an approved account creates a fresh binding, never reusing another session's token.
    if (state.consent?.userId !== userId || state.consent.origin !== origin) {
        const previous = state.consent;
        state.consent = { id: randomUUID(), userId, origin };
        write(snapshot, state);
        if (previous) endSession(snapshot, state, previous);
    }
    const consent = state.consent;
    let entry = active.get(snapshot);
    if (entry?.id !== consent.id) {
        entry?.controller.abort();
        entry = { id: consent.id, controller: new AbortController() };
        active.set(snapshot, entry);
    }
    return entry;
}

export function desktopAiConsentSignal(snapshot: string, userId: string, base: string) {
    return activeConsent(snapshot, userId, base).controller.signal;
}

export function guestAuthorization(snapshot: string, userId: string, base: string, sessionCookie?: string) {
    const current = activeConsent(snapshot, userId, base);
    const origin = new URL(base).origin;
    const signal = current.controller.signal;
    async function headers() {
        signal.throwIfAborted();
        const latest = read(snapshot);
        if (latest?.consent?.id !== current.id) throw new Error('AI_GUEST_CONSENT_REQUIRED');
        const headers = new Headers({ 'content-type': 'application/json', 'x-dory-guest-installation': latest.installation });
        if (sessionCookie) headers.set('cookie', sessionCookie);
        else {
            current.pending ??= issue(snapshot, base, latest, signal).finally(() => {
                current.pending = undefined;
            });
            const token = await current.pending.catch(error => {
                if (error instanceof Error && error.message === 'AI_GUEST_RATE_LIMITED') throw error;
                throw new Error('AI_GUEST_UNAVAILABLE');
            });
            signal.throwIfAborted();
            headers.set('x-dory-guest-token', token.token);
        }
        return headers;
    }
    return {
        signal,
        async post(target: URL, body: string, caller?: AbortSignal, { retryAuth = true } = {}) {
            if (target.origin !== origin || !['/api/ai/model/generate', '/api/ai/model/stream', '/api/ai/stream', '/api/ai/workspace-analysis'].includes(target.pathname))
                throw new Error('AI_GUEST_AUTH_REQUIRED');
            const combined = caller ? AbortSignal.any([signal, caller]) : signal;
            combined.throwIfAborted();
            const send = async (requestHeaders: Headers) => {
                combined.throwIfAborted();
                return fetch(target, { method: 'POST', headers: requestHeaders, body, signal: combined, cache: 'no-store', redirect: 'error' }).catch(error => {
                    if (combined.aborted) throw error;
                    throw new Error('AI_GUEST_UNAVAILABLE');
                });
            };
            const initial = await headers();
            const response = await send(initial);
            if (sessionCookie || response.status !== 401 || response.headers.get('x-dory-model-error-code') !== 'AI_GUEST_AUTH_REQUIRED') return response;
            // A rejected local credential may have expired early. Retry once, never
            // exchanging an invalid account cookie for a different trial identity.
            if (retryAuth) await response.body?.cancel();
            combined.throwIfAborted();
            const latest = read(snapshot);
            const ciphertext = latest?.consent?.encrypted;
            if (ciphertext && latest.consent?.id === current.id) {
                const rejected = credential.parse(JSON.parse(await decrypt(ciphertext)));
                const now = read(snapshot);
                if (rejected.token === initial.get('x-dory-guest-token') && now?.consent?.id === current.id && now.consent.encrypted === ciphertext) {
                    delete now.consent.encrypted;
                    write(snapshot, now);
                }
            }
            // A confirmed one-shot request must not be replayed even after a credential refresh.
            return retryAuth ? send(await headers()) : response;
        },
    };
}
export type GuestAuthorization = ReturnType<typeof guestAuthorization>;

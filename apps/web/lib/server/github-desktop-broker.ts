import 'server-only';

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { z } from 'zod';
import { createGitHubInstallationUrl } from './github-app';

export const brokerPath = '/api/knowledge/connectors/github/desktop';
export const brokerHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const prefix = 'desktop.';
const cookieName = (challenge: string) => '__Host-dory-github-' + challenge;
const handshake = z.object({
    ticket: z.string().min(20).max(4096),
    challenge: z.string().regex(/^[\w-]{43}$/),
    scheme: z.enum(['dory', 'dory-beta']),
});
const stateSchema = handshake.extend({
    purpose: z.literal('github-desktop'),
    browser: z.string(),
    expires: z.number(),
    installationId: z.string().regex(/^\d+$/).optional(),
});
const grantSchema = z.object({
    access_token: z.string().min(1),
    expires_in: z.number().positive().optional(),
    refresh_token: z.string().min(1).optional(),
});
export const desktopTokens = z.object({ token: z.string().min(1), expiresAt: z.number().nullable(), refresh: z.string().nullable() });
const exchangeInput = z.discriminatedUnion('type', [
    z.object({ type: z.literal('exchange'), state: z.string().max(10000), verifier: z.string().regex(/^[\w-]{43}$/), code: z.string().min(1).max(512) }),
    z.object({ type: z.literal('refresh'), refresh: z.string().min(1).max(8192) }),
]);

export function pkceChallenge(verifier: string) {
    return createHash('sha256').update(verifier).digest('base64url');
}

function brokerKey() {
    return Buffer.from(process.env.DS_SECRET_KEY ?? '', 'base64');
}

// These envelopes are only created and consumed by the Node.js broker.
function encryptEnvelope(value: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', brokerKey(), iv);
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return [iv, data, cipher.getAuthTag()].map(part => part.toString('base64')).join(':');
}

function decryptEnvelope(value: string) {
    const parts = value.split(':');
    if (parts.length !== 3) throw new Error('Invalid GitHub authorization envelope.');
    const [iv, data, tag] = parts.map(part => Buffer.from(part, 'base64'));
    const decipher = createDecipheriv('aes-256-gcm', brokerKey(), iv, { authTagLength: 16 });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function desktopBrokerConfigured() {
    return (
        getRuntimeForServer() !== 'desktop' &&
        Boolean(process.env.GITHUB_APP_CLIENT_ID?.trim() && process.env.GITHUB_APP_CLIENT_SECRET?.trim() && process.env.GITHUB_APP_SLUG?.trim()) &&
        brokerKey().length === 32
    );
}

function config() {
    const clientId = process.env.GITHUB_APP_CLIENT_ID?.trim();
    const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET?.trim();
    if (!desktopBrokerConfigured() || !clientId || !clientSecret) throw new Error('Desktop GitHub authorization is not configured on this deployment.');
    return { clientId, clientSecret };
}

function seal(value: z.infer<typeof stateSchema>) {
    return prefix + encryptEnvelope(JSON.stringify(value));
}

function unseal(state: string) {
    if (!state.startsWith(prefix) || state.length > 10000) throw new Error('Invalid GitHub state.');
    const parsed = stateSchema.parse(JSON.parse(decryptEnvelope(state.slice(prefix.length))));
    if (parsed.expires <= Date.now()) throw new Error('GitHub authorization expired.');
    return parsed;
}

function redirect(url: string | URL) {
    return new Response(null, { status: 303, headers: { ...brokerHeaders, Location: url.toString() } });
}

export async function startDesktopBrowser(req: Request) {
    config();
    const params = new URL(req.url).searchParams;
    const input = handshake.safeParse({ ticket: params.get('ticket'), challenge: params.get('challenge'), scheme: params.get('scheme') });
    if (!input.success) return new Response('Invalid desktop authorization request.', { status: 400, headers: brokerHeaders });
    const nonce = randomBytes(32).toString('hex');
    let state: string;
    try {
        state = seal({ ...input.data, purpose: 'github-desktop', expires: Date.now() + 15 * 60_000, browser: pkceChallenge(nonce) });
    } catch (error) {
        const reason = error instanceof Error ? error.name : 'UnknownError';
        console.error('[github-desktop] Failed to encrypt the authorization state.', reason);
        return new Response('Desktop authorization is temporarily unavailable.', { status: 503, headers: brokerHeaders });
    }
    const response = redirect(createGitHubInstallationUrl(state));
    response.headers.append('Set-Cookie', `${cookieName(input.data.challenge)}=${nonce}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=900`);
    return response;
}

async function browserState(req: Request) {
    const value = unseal(new URL(req.url).searchParams.get('state') ?? '');
    const cookie = cookieName(value.challenge);
    const nonce = req.headers
        .get('cookie')
        ?.split(';')
        .map(part => part.trim())
        .find(part => part.startsWith(cookie + '='))
        ?.slice(cookie.length + 1);
    if (!nonce || pkceChallenge(nonce) !== value.browser) throw new Error('Open this GitHub connection in the original browser.');
    return value;
}

export async function authorizeDesktopInstallation(req: Request) {
    const { clientId } = config();
    const current = await browserState(req);
    const installationId = z.string().regex(/^\d+$/).parse(new URL(req.url).searchParams.get('installation_id'));
    if (current.installationId) throw new Error('Invalid GitHub installation state.');
    const authorize = new URL('https://github.com/login/oauth/authorize');
    authorize.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: new URL(brokerPath, req.url).href,
        state: seal({ ...current, installationId }),
        code_challenge: current.challenge,
        code_challenge_method: 'S256',
    }).toString();
    return redirect(authorize);
}

export async function desktopReturnLink(req: Request) {
    config();
    const state = await browserState(req);
    const params = new URL(req.url).searchParams;
    const code = z.string().min(1).max(512).parse(params.get('code'));
    if (!state.installationId) throw new Error('Invalid GitHub authorization state.');
    const path = brokerPath + '/finish?' + new URLSearchParams({ ticket: state.ticket, state: params.get('state')!, code });
    const link = new URL(`${state.scheme}://open`);
    link.searchParams.set('path', path);
    return link.href;
}

export async function exchangeDesktopGitHub(req: Request) {
    const { clientId, clientSecret } = config();
    const input = exchangeInput.parse(await req.json());
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret });
    let installationId: string | undefined;
    if (input.type === 'exchange') {
        const state = unseal(input.state);
        if (!state.installationId || pkceChallenge(input.verifier) !== state.challenge) throw new Error('Invalid GitHub proof of possession.');
        installationId = state.installationId;
        body.set('code', input.code);
        body.set('code_verifier', input.verifier);
        body.set('redirect_uri', new URL(brokerPath, req.url).href);
    } else {
        const grant = z.object({ purpose: z.literal('github-desktop-refresh'), token: z.string().min(1) }).parse(JSON.parse(decryptEnvelope(input.refresh)));
        body.set('grant_type', 'refresh_token');
        body.set('refresh_token', grant.token);
    }
    const response = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        body,
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error('GitHub token exchange failed.');
    const result = grantSchema.parse(await response.json());
    return {
        installationId,
        tokens: {
            token: result.access_token,
            expiresAt: result.expires_in ? Date.now() + result.expires_in * 1000 : null,
            refresh: result.refresh_token ? encryptEnvelope(JSON.stringify({ purpose: 'github-desktop-refresh', token: result.refresh_token })) : null,
        },
    };
}

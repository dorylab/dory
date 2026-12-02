import 'server-only';

import { createHash, randomBytes } from 'node:crypto';
import { decrypt, encrypt } from '@dory/web-utils/crypto';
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

export function desktopBrokerConfigured() {
    return (
        getRuntimeForServer() !== 'desktop' &&
        Boolean(process.env.GITHUB_APP_CLIENT_ID && process.env.GITHUB_APP_CLIENT_SECRET && process.env.GITHUB_APP_SLUG) &&
        Buffer.from(process.env.DS_SECRET_KEY ?? '', 'base64').length === 32
    );
}

function config() {
    const clientId = process.env.GITHUB_APP_CLIENT_ID;
    const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET;
    if (!desktopBrokerConfigured() || !clientId || !clientSecret) throw new Error('Desktop GitHub authorization is not configured on this deployment.');
    return { clientId, clientSecret };
}

async function seal(value: z.infer<typeof stateSchema>) {
    return prefix + (await encrypt(JSON.stringify(value)));
}

async function unseal(state: string) {
    if (!state.startsWith(prefix) || state.length > 10000) throw new Error('Invalid GitHub state.');
    const parsed = stateSchema.parse(JSON.parse(await decrypt(state.slice(prefix.length))));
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
        state = await seal({ ...input.data, purpose: 'github-desktop', expires: Date.now() + 15 * 60_000, browser: pkceChallenge(nonce) });
    } catch {
        console.error('[github-desktop] Failed to encrypt the authorization state. Check the service encryption key.');
        return new Response('Desktop authorization is temporarily unavailable.', { status: 503, headers: brokerHeaders });
    }
    const response = redirect(createGitHubInstallationUrl(state));
    response.headers.append('Set-Cookie', `${cookieName(input.data.challenge)}=${nonce}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=900`);
    return response;
}

async function browserState(req: Request) {
    const value = await unseal(new URL(req.url).searchParams.get('state') ?? '');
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
        state: await seal({ ...current, installationId }),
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
        const state = await unseal(input.state);
        if (!state.installationId || pkceChallenge(input.verifier) !== state.challenge) throw new Error('Invalid GitHub proof of possession.');
        installationId = state.installationId;
        body.set('code', input.code);
        body.set('code_verifier', input.verifier);
        body.set('redirect_uri', new URL(brokerPath, req.url).href);
    } else {
        const grant = z.object({ purpose: z.literal('github-desktop-refresh'), token: z.string().min(1) }).parse(JSON.parse(await decrypt(input.refresh)));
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
            refresh: result.refresh_token ? await encrypt(JSON.stringify({ purpose: 'github-desktop-refresh', token: result.refresh_token })) : null,
        },
    };
}

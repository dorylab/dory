import 'server-only';

import { createHash } from 'node:crypto';
import { getDBService, type DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { decrypt, encrypt } from '@dory/web-utils/crypto';
import { z } from 'zod';
import { getCloudApiBaseUrl } from '@/lib/cloud/url';

export type Scope = { organizationId: string; userId: string };
export type Devices = DBService['reportShares']['devices'];
export type Binding = NonNullable<Awaited<ReturnType<Devices['binding']>>>;
type Identity = Pick<Binding, 'origin' | 'remoteUserId' | 'remoteOrganizationId' | 'userId' | 'organizationId'>;
type ShareTarget = Identity & { id: string };
type Transport = { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: string };

export const tokenPattern = /^dory_share_[\w-]{43}$/;
const credential = z
    .object({
        origin: z.string(),
        remoteUserId: z.string(),
        remoteOrganizationId: z.string(),
        userId: z.string(),
        organizationId: z.string(),
        token: z.string().regex(tokenPattern),
        expiresAt: z.number().int().positive(),
    })
    .strict();

export function shareOrigin(value: string) {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new DatabaseError('INVALID_SERVICE', 400);
    }
    const dev = process.env.NODE_ENV !== 'production' && url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !dev) || url.username || url.password || url.href !== url.origin + '/') throw new DatabaseError('INVALID_SERVICE', 400);
    return url.origin;
}

export function cloudShareOrigin() {
    const base = getCloudApiBaseUrl();
    if (!base) throw new DatabaseError('INVALID_SERVICE', 400);
    return shareOrigin(base.replace(/\/api\/?$/, ''));
}

export function tokenHash(token: string) {
    return createHash('sha256').update(token).digest('hex');
}

export function bearerHash(req: Request) {
    const value = req.headers.get('authorization') ?? '';
    if (!value.startsWith('Bearer ') || !tokenPattern.test(value.slice(7))) throw new DatabaseError('RECONNECT', 401);
    return tokenHash(value.slice(7));
}

export async function requireShareDevice(req: Request): Promise<Scope> {
    if (getRuntimeForServer() === 'desktop') throw new DatabaseError('UNAVAILABLE', 404);
    const digest = bearerHash(req);
    const db = await getDBService();
    const actor = await db.reportShares.devices.authenticate(digest);
    if (!actor || actor.expiresAt.getTime() <= Date.now()) throw new DatabaseError('RECONNECT', 401);
    const { organizationId, userId } = actor;
    return { organizationId, userId };
}

function identity(binding: Identity) {
    const { origin, remoteUserId, remoteOrganizationId, userId, organizationId } = binding;
    return { origin, remoteUserId, remoteOrganizationId, userId, organizationId };
}

export async function sealShareCredential(binding: Identity, token: string, expiresAt: number) {
    return encrypt(JSON.stringify(credential.parse({ ...identity(binding), token, expiresAt })));
}

export async function openShareCredential(binding: Binding) {
    try {
        const stored = credential.parse(JSON.parse(await decrypt(binding.credentialEncrypted ?? '')));
        const expected = identity(binding);
        if (stored.expiresAt > Date.now() && (Object.keys(expected) as (keyof Identity)[]).every(key => stored[key] === expected[key])) return stored;
    } catch {
        // Unreadable or copied credentials require authorization with the original service.
    }
    throw new DatabaseError('RECONNECT', 401);
}

export async function resolveShareTarget(scope: Scope, targetId?: string): Promise<ShareTarget> {
    if (getRuntimeForServer() !== 'desktop') throw new DatabaseError('UNAVAILABLE', 404);
    const db = await getDBService();
    const binding = await db.reportShares.devices.binding({ organizationId: scope.organizationId, userId: scope.userId, id: targetId });
    if (!binding || (targetId !== undefined ? binding.id !== targetId : !binding.active)) throw new DatabaseError('RECONNECT', 401);
    await openShareCredential(binding);
    return { ...identity(binding), id: binding.id };
}

// Never forward request headers, cookies, the local runtime secret or a service-provided redirect.
export async function shareRequest(origin: string, path: string, init: Transport = {}, token?: string) {
    if (getRuntimeForServer() !== 'desktop') throw new DatabaseError('UNAVAILABLE', 404);
    const url = new URL(path, shareOrigin(origin));
    if (
        url.origin !== origin ||
        !/^\/api\/report-sharing\/(?:capabilities|auth|recipient|sent(?:\/[\w-]+)?|operations\/[\w-]+)$/.test(url.pathname) ||
        url.username ||
        url.password ||
        url.hash
    )
        throw new DatabaseError('INVALID_SERVICE', 400);
    const headers = new Headers({ Accept: 'application/json' });
    if (init.body !== undefined) headers.set('Content-Type', 'application/json');
    if (token) headers.set('Authorization', 'Bearer ' + token);
    try {
        return await fetch(url, { method: init.method, body: init.body, headers, credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000) });
    } catch {
        throw new DatabaseError('UNAVAILABLE', 503);
    }
}

export async function shareFetch(target: ShareTarget, path: string, init?: Transport) {
    const devices = (await getDBService()).reportShares.devices;
    const binding = await devices.binding({ organizationId: target.organizationId, userId: target.userId, id: target.id });
    if (
        !binding ||
        binding.id !== target.id ||
        binding.origin !== target.origin ||
        binding.remoteOrganizationId !== target.remoteOrganizationId ||
        binding.remoteUserId !== target.remoteUserId
    )
        throw new DatabaseError('RECONNECT', 401);
    const { token } = await openShareCredential(binding);
    return shareRequest(binding.origin, path, init, token);
}

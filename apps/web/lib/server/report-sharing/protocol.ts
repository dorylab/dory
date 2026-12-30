import 'server-only';

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { getRuntimeForServer } from '@dory/shared/runtime';
import { z } from 'zod';
import { bearerHash, tokenHash } from './device';

export const responseHeaders = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
export const capabilities = { version: 1, audiences: ['member', 'link'], maxItems: 50, maxHtmlBytes: 2_000_000 };
export const requestLifetime = 10 * 60_000;
export const authorizationLifetime = 30 * 86400_000;
const proof = z.string().regex(/^[\w-]{43}$/);
const id = z.string().uuid();
const actor = z.string().min(1).max(256);

export const authorization = z.discriminatedUnion('action', [
    z.object({ action: z.literal('start'), challenge: proof }).strict(),
    z.object({ action: z.literal('exchange'), id, verifier: proof }).strict(),
    z.object({ action: z.literal('disconnect') }).strict(),
    z.object({ action: z.literal('decide'), id, session: proof, organizationId: actor, approved: z.boolean(), code: z.string().max(8) }).strict(),
]);

export function challengeFor(verifier: string) {
    return createHash('sha256').update(verifier).digest('base64url');
}

export function approvalCode(challenge: string) {
    return tokenHash(challenge).slice(0, 8).toUpperCase();
}

export async function readSmallJson(req: Request | Response) {
    const reader = req.body?.getReader();
    if (!reader) throw new DatabaseError('INVALID_REQUEST', 400);
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 8192) {
            await reader.cancel();
            throw new DatabaseError('INVALID_REQUEST', 413);
        }
        chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

export async function deviceResponse(req: Request, action: () => Promise<unknown>) {
    try {
        if (req.method === 'POST') {
            const site = req.headers.get('sec-fetch-site');
            if ((site && site !== 'same-origin') || req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new DatabaseError('INVALID_REQUEST', 403);
        }
        return Response.json(await action(), { headers: responseHeaders });
    } catch (error) {
        const status = error instanceof DatabaseError ? error.code : error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 503;
        const reason =
            error instanceof DatabaseError && ['RECONNECT', 'INVALID_SERVICE', 'INCOMPATIBLE', 'DENIED', 'EXPIRED', 'WRONG_ACCOUNT', 'INVALID_CODE'].includes(error.message)
                ? error.message
                : 'UNAVAILABLE';
        return Response.json({ error: reason }, { status, headers: responseHeaders });
    }
}

type BrowserActor = { userId: string; session: string };

export async function authorizeDevice(db: Pick<DBService, 'reportShares' | 'organizations'>, req: Request, input: z.infer<typeof authorization>, browser?: BrowserActor) {
    if (getRuntimeForServer() === 'desktop') throw new DatabaseError('UNAVAILABLE', 404);
    const devices = db.reportShares.devices;
    if (input.action === 'start') {
        const id = randomUUID();
        await devices.start({ id, challenge: input.challenge, expiresAt: new Date(Date.now() + requestLifetime) });
        return { id };
    }
    if (input.action === 'disconnect') {
        await devices.disconnect(bearerHash(req));
        return { status: 'disconnected' };
    }
    const request = await devices.request(input.id);
    if (!request || request.expiresAt.getTime() <= Date.now()) throw new DatabaseError('EXPIRED', 410);
    if (input.action === 'decide') {
        if (!browser || browser.session !== input.session) throw new DatabaseError('DENIED', 403);
        if (input.approved && approvalCode(request.challenge) !== input.code.toUpperCase()) throw new DatabaseError('INVALID_CODE', 400);
        const access = await db.organizations.resolveAccess(input.organizationId, browser.userId);
        if (!access?.isMember) throw new DatabaseError('DENIED', 403);
        if (!(await devices.decide({ id: input.id, userId: browser.userId, organizationId: input.organizationId, approved: input.approved })))
            throw new DatabaseError('EXPIRED', 409);
        return { status: input.approved ? 'approved' : 'denied' };
    }
    const challenge = challengeFor(input.verifier);
    if (request.challenge !== challenge) throw new DatabaseError('DENIED', 403);
    if (request.status === 'pending' || request.status === 'denied') return { status: request.status };
    if (request.status !== 'approved' || !request.userId || !request.organizationId) throw new DatabaseError('EXPIRED', 410);
    const access = await db.organizations.resolveAccess(request.organizationId, request.userId);
    if (!access?.isMember) throw new DatabaseError('DENIED', 403);
    const token = 'dory_share_' + randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + authorizationLifetime);
    const grant = await devices.exchange({ id: input.id, challenge, tokenHash: tokenHash(token), expiresAt });
    if (!grant) throw new DatabaseError('EXPIRED', 409);
    return {
        status: 'connected',
        id: input.id,
        token,
        expiresAt: expiresAt.getTime(),
        remoteUserId: grant.userId,
        remoteOrganizationId: grant.organizationId,
        label: grant.userEmail + ' · ' + access.organization.name + ' (' + access.organization.slug + ')',
    };
}

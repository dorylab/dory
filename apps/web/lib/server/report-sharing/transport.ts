import { getDBService, type DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { withOrganizationMember } from '@/app/api/utils/with-organization-handler';
import type { OrganizationAccess } from '../authz';
import { shareDenied } from '../share-delivery';
import { requireShareDevice } from './device';

const headers = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
export function json(body: unknown, status = 200) {
    return Response.json(body, { status, headers });
}

// Enforce the same bound for chunked and fixed-size requests before decoding JSON.
export async function readInput(req: Request | Response, limit = 64_000): Promise<unknown> {
    if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new DatabaseError('Invalid request.', 415);
    const reader = req.body?.getReader();
    if (!reader) throw new DatabaseError('Invalid request.', 400);
    const chunks: Buffer[] = [];
    let size = 0;
    while (true) {
        const result = await reader.read();
        if (result.done) break;
        size += result.value.length;
        if (size > limit) {
            await reader.cancel();
            throw new DatabaseError('Snapshot too large.', 413);
        }
        chunks.push(Buffer.from(result.value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export type Handler = (db: DBService, access: OrganizationAccess, device: boolean) => Promise<Response>;
async function guarded(run: () => Promise<Response>) {
    try {
        return await run();
    } catch (error) {
        const code = error instanceof DatabaseError ? error.code : error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 500;
        return json({ error: 'Share unavailable.' }, code >= 400 && code <= 599 ? code : 500);
    }
}
export function sessionRoute(req: NextRequest, handler: Handler) {
    return withOrganizationMember(async ({ db, access }) =>
        guarded(async () => {
            const site = req.headers.get('sec-fetch-site');
            if (!access?.isMember || (req.method !== 'GET' && site && site !== 'same-origin')) throw shareDenied();
            return handler(db, access, false);
        }),
    )(req);
}

export function deviceRoute(req: NextRequest, handler: Handler) {
    return guarded(async () => {
        if (isDesktopRuntime()) throw shareDenied();
        const { userId, organizationId } = await requireShareDevice(req);
        const db = await getDBService();
        const access = await db.organizations.resolveAccess(organizationId, userId);
        if (!access?.isMember || access.userId !== userId || access.organizationId !== organizationId) throw shareDenied();
        return handler(db, access, true);
    });
}

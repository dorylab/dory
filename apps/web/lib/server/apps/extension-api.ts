import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppQueryError } from '@dory/drivers/connection-app';
import { NextRequest } from 'next/server';
import { extensionRequest, manifestSchema, MAX_MESSAGE } from '@getdory/app-protocol';
import { getDBService } from '@dory/database';
import { getRuntimeForServer, isAppCenterEnabledForServer } from '@dory/shared/runtime';
import { X_CONNECTION_ID_KEY } from '@/app/config/app';
import { getSessionFromRequest } from '@/lib/auth/session';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { resolveOrganizationAccess } from '../authz';
import { ensureConnection } from '../ensure-connection';
import { runWithSqlAudit } from '../sql-audit';
import { readRequest, error, publicErrors } from './api';
import { getAppHost } from './host';
import { isSameOrigin } from './requests';
import { developmentGrant } from './development';
import { backendExtension, handleExtension } from './extensions';

export async function extensionsPost(req: NextRequest) {
    if (!isAppCenterEnabledForServer()) return error('APP_DISABLED', 404);
    const desktop = getRuntimeForServer() === 'desktop';
    const secret = process.env.DORY_LOCAL_RUNTIME_SECRET;
    if (desktop ? !secret || req.headers.get('x-dory-runtime-secret') !== secret : !isSameOrigin(req)) return error('FORBIDDEN', 403);
    if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return error('INVALID_REQUEST', 415);
    try {
        const auth = await getSessionFromRequest(req);
        const organizationId = resolveCurrentOrganizationId(auth);
        const userId = auth?.user?.id;
        const loginId = auth?.session?.id;
        if (!organizationId || !userId || !loginId || (!desktop && isAnonymousUser(auth.user))) return error('UNAUTHORIZED', 401);
        if (userId !== req.headers.get('x-dory-user-id') || organizationId !== req.headers.get('x-dory-organization-id')) return error('FORBIDDEN', 403);
        const body = await readRequest(req);
        if (!body || typeof body !== 'object') return error('INVALID_REQUEST', 400);
        // This path is available only to the authenticated Electron main
        // process, including calls which do not perform any database query.
        if (desktop && 'action' in body && body.action === 'validate') {
            const validated = z.strictObject({ action: z.literal('validate'), sessionId: z.string().max(160), viewId: z.string().max(80) }).safeParse(body);
            if (!validated.success) return error('INVALID_REQUEST', 400);
            const ctx = await extensionContext(req, organizationId, userId, loginId, true);
            const binding = await backendExtension(ctx, validated.data.sessionId, validated.data.viewId, randomUUID(), new AbortController());
            try {
                await binding.check();
            } finally {
                binding.release();
            }
            return Response.json({ result: null });
        }
        const manifest = desktop && 'manifest' in body ? manifestSchema.parse(body.manifest) : undefined;
        if (manifest) Reflect.deleteProperty(body, 'manifest');
        const dev = manifest && 'development' in body ? developmentGrant.parse(body.development) : undefined;
        if (dev) Reflect.deleteProperty(body, 'development');
        const parsed = extensionRequest.safeParse(body);
        if (!parsed.success) return error('INVALID_REQUEST', 400);
        const result = await handleExtension(
            await extensionContext(req, organizationId, userId, loginId, desktop, parsed.data.action === 'call' ? parsed.data.requestId : undefined),
            parsed.data,
            manifest,
            dev,
        );
        const payload = JSON.stringify({ result: result ?? null }, (_, value) => (typeof value === 'bigint' ? value.toString() : value));
        if (Buffer.byteLength(payload) > MAX_MESSAGE + 64) return error('MESSAGE_TOO_LARGE', 413);
        return new Response(payload, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    } catch (e) {
        const code = e instanceof AppQueryError ? e.code : e instanceof Error && publicErrors.has(e.message) ? e.message : 'DRIVER_ERROR';
        return error(code, code === 'FORBIDDEN' ? 403 : code === 'SESSION_CLOSED' || code === 'CONFLICT' ? 409 : 400);
    }
}

export async function extensionContext(
    req: NextRequest,
    organizationId: string,
    userId: string,
    loginId: string,
    desktop: boolean,
    requestId?: string,
): Promise<import('./extensions').ExtensionContext> {
    return {
        db: await getDBService(),
        organizationId,
        userId,
        loginId,
        signal: req.signal,
        access: () => resolveOrganizationAccess(organizationId, userId),
        installed: desktop ? undefined : async id => (await (await getAppHost()).list()).installed.find(app => app.manifest.id === id),
        connection: async id => {
            const headers = new Headers(req.headers);
            headers.set(X_CONNECTION_ID_KEY, id);
            const conn = await ensureConnection(new NextRequest(req.url, { headers }), { organizationId });
            if ('response' in conn) throw new Error('FORBIDDEN');
            return conn;
        },
        audit: (connectionId, appId, method, operation) =>
            runWithSqlAudit({ organizationId, userId, connectionId, source: 'user_table_preview', extraJson: { appId, method, requestId } }, operation),
    };
}

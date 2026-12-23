import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { appId, connectionEngine, manifestSchema } from '@getdory/app-protocol';
import { getDBService } from '@dory/database';
import { getRuntimeForServer, isAppCenterEnabledForServer } from '@dory/shared/runtime';

import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { getSessionFromRequest } from '@/lib/auth/session';
import { resolveOrganizationAccess } from '../authz';
import { isPlatformAdmin } from '../platform-admin';
import { readRequest, error, publicErrors } from './api';
import { callAi, manageAi } from './backend-ai';
import { abortCalls } from './backend-activity';
import { backendSecrets, backendServices, manageBackend } from './backend-services';
import { getAppHost } from './host';
import { isLocalAppDevelopmentRequest } from './local-request';
import { allowsSource, appPermissions } from './permissions';
import { isSameOrigin } from './requests';

const envelope = z.strictObject({
    appId,
    connectionId: z.string().max(256).optional(),
    manifest: manifestSchema.optional(),
    input: z.looseObject({ action: z.string() }),
});
const authorization = z.strictObject({
    action: z.literal('authorize'),
    procedure: z.string().min(1).max(80),
    stamp: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
});
const operation = authorization.extend({
    action: z.literal('operation'),
    requestId: z.string().regex(/^[\w.-]{1,128}$/),
    method: z.string().max(80),
    args: z.array(z.unknown()).max(3),
});
const audit = z.strictObject({
    action: z.literal('audit'),
    requestId: z.string(),
    method: z.string(),
    durationMs: z.number().nonnegative(),
    bytes: z.number().nonnegative(),
    code: z.string(),
});
function requireAccess(ok: unknown, code = 'FORBIDDEN'): asserts ok {
    if (!ok) throw Error(code);
}
function reason(e: unknown) {
    const code = e instanceof Error ? e.message : '';
    return publicErrors.has(code) || ['QUOTA_EXCEEDED', 'CREDENTIALS_UNAVAILABLE', 'SERVICE_UNAVAILABLE'].includes(code)
        ? code
        : e instanceof z.ZodError
          ? 'INVALID_REQUEST'
          : 'BACKEND_EXECUTION';
}
const success = (result: unknown) => Response.json({ result: result ?? null }, { headers: { 'cache-control': 'no-store' } });
function stream(source: AsyncIterable<string>) {
    const encoder = new TextEncoder();
    const iterator = source[Symbol.asyncIterator]();
    const body = new ReadableStream({
        async pull(sink) {
            try {
                const { done, value } = await iterator.next();
                sink.enqueue(encoder.encode(JSON.stringify(done ? { done: true } : { value }) + '\n'));
                if (done) sink.close();
            } catch (cause) {
                sink.enqueue(encoder.encode(JSON.stringify({ error: reason(cause) }) + '\n'));
                sink.close();
            }
        },
        async cancel() {
            await iterator.return?.();
        },
    });
    return new Response(body, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
}

export async function manageBackendPost(req: NextRequest) {
    if (!isAppCenterEnabledForServer()) return error('APP_DISABLED', 404);
    const desktop = getRuntimeForServer() === 'desktop';
    const secret = process.env.DORY_LOCAL_RUNTIME_SECRET;
    if (desktop ? !secret || req.headers.get('x-dory-runtime-secret') !== secret : !isSameOrigin(req)) return error('FORBIDDEN', 403);
    if (req.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return error('INVALID_REQUEST', 415);
    try {
        const auth = await getSessionFromRequest(req);
        const userId = auth?.user?.id;
        const loginId = auth?.session?.id;
        const organizationId = resolveCurrentOrganizationId(auth);
        if (!userId || !loginId || !organizationId || (!desktop && isAnonymousUser(auth.user))) return error('UNAUTHORIZED', 401);
        requireAccess(userId === req.headers.get('x-dory-user-id') && organizationId === req.headers.get('x-dory-organization-id'));
        const { appId, connectionId, input, manifest: local } = envelope.parse(await readRequest(req));
        const db = await getDBService();
        if (input.action === 'uninstall') {
            requireAccess(desktop);
            return success(await db.apps.backend.uninstall(appId, { userId }));
        }
        requireAccess(connectionId && (desktop ? !!local : !local));
        const installed = async () => (desktop ? undefined : (await (await getAppHost()).list()).installed.find(x => x.manifest.id === appId && x.enabled));
        const current = await installed();
        const manifest = desktop ? local : current?.manifest;
        requireAccess(manifest?.backend && manifest.id === appId);
        const localAdmin = desktop || isLocalAppDevelopmentRequest(req);
        const permissions = async () => {
            const access = await resolveOrganizationAccess(organizationId, userId);
            requireAccess(access?.userId === userId && access.organizationId === organizationId);
            const rights = appPermissions(access);
            // Desktop plugin connections exist only in Main's private registry.
            // Its authenticated sender has already checked the connection grant.
            if (manifest.type === 'datasource') {
                if (desktop) requireAccess(rights.read);
                else {
                    requireAccess(rights.canRead(connectionId));
                    const connection = await db.apps.get(organizationId, connectionId);
                    requireAccess(connection?.appId === appId && connection.driverId === manifest.driver.id);
                    if (connection.remote) {
                        requireAccess('kind' in connection.remote ? manifest.apiVersion === 2 : manifest.driver.fields[0].kind === 'remote');
                    } else {
                        requireAccess(connection.handle);
                        const directory = await db.apps.directory(organizationId, connection.handle);
                        requireAccess(directory?.appId === appId && directory.grantId === connection.grantId);
                    }
                }
            } else {
                requireAccess(rights.canRead(connectionId));
                const row = await db.connections.getById(organizationId, connectionId);
                const engine = connectionEngine.safeParse(row?.connection.type);
                requireAccess(engine.success && manifest.target.drivers.includes(engine.data));
            }
            return {
                canEdit:
                    manifest.type === 'connection'
                        ? !!access.permissions.connection.update && allowsSource(access, connectionId, 'write')
                        : desktop
                          ? !!access.permissions.connection.update
                          : rights.canUpdate(connectionId),
                admin: localAdmin || access.role === 'owner' || access.role === 'admin',
                canExport: !!access.permissions.exports?.run,
                platformAdmin: localAdmin || rights.dockerAdmin || isPlatformAdmin(auth),
            };
        };
        const rights = await permissions();
        let revalidate: (() => Promise<string>) | undefined;
        const check = async () => {
            const now = await getSessionFromRequest(req);
            const active = await installed();
            requireAccess(
                now?.session?.id === loginId &&
                    now.user?.id === userId &&
                    resolveCurrentOrganizationId(now) === organizationId &&
                    (desktop || (active && active.activationId === current?.activationId && active.manifest.version === manifest.version)),
                'SESSION_CLOSED',
            );
            const updated = await permissions();
            requireAccess(
                updated.canEdit === rights.canEdit && updated.canExport === rights.canExport && updated.admin === rights.admin && updated.platformAdmin === rights.platformAdmin,
                'SESSION_CLOSED',
            );
            await revalidate?.();
        };
        const key = desktop ? req.headers.get('x-dory-backend-key') : null;
        const ctx = {
            db,
            organizationId,
            userId,
            connectionId,
            manifest,
            signal: req.signal,
            check,
            runtime: desktop ? ('desktop' as const) : ('web' as const),
            secrets: key ? backendSecrets(key) : undefined,
            ...rights,
        };
        if (input.action === 'operation' || input.action === 'audit' || input.action === 'authorize') {
            requireAccess(desktop);
            const services = backendServices(ctx);
            if (input.action === 'audit') return success(await services.audit(audit.parse(input)));
            if (input.action === 'authorize') {
                const { procedure, stamp } = authorization.parse(input);
                return success(await services.authorize(procedure, stamp));
            }
            const { method, args, requestId, procedure, stamp } = operation.parse(input);
            const spec = manifest.backend.methods[procedure];
            requireAccess(Object.hasOwn(manifest.backend.methods, procedure) && (!spec.services?.length || stamp));
            revalidate = () => services.authorize(procedure, stamp);
            if (method.startsWith('ai.')) {
                requireAccess(stamp);
                // Only the authenticated Desktop Main process can attach the
                // materialized projection. Never accept it in a guest request.
                const [parameters, documents] = args;
                return success(await callAi(ctx, procedure, requestId, method, [parameters], async () => z.array(z.string().min(1).max(4096)).min(1).max(200).parse(documents)));
            }
            if (!method.startsWith('http.')) return success(await services.call(method, args));
            const start = Date.now();
            const auditHttp = (code: string, bytes: number) =>
                services.audit({ requestId, method: method === 'http.stream' ? 'httpStream' : 'httpRequest', code, bytes, durationMs: Date.now() - start });
            try {
                const value = await services.call(method, args);
                if (method === 'http.stream')
                    return stream(
                        (async function* () {
                            let bytes = 0,
                                code = 'CANCELLED';
                            try {
                                for await (const chunk of value as AsyncIterable<string>) {
                                    bytes += Buffer.byteLength(chunk);
                                    yield chunk;
                                }
                                code = 'OK';
                            } catch (e) {
                                code = reason(e);
                                throw e;
                            } finally {
                                await auditHttp(code, bytes);
                            }
                        })(),
                    );
                await auditHttp('OK', Buffer.byteLength(JSON.stringify(value)));
                return success(value);
            } catch (e) {
                await auditHttp(reason(e), 0);
                throw e;
            }
        }
        if (input.action.startsWith('ai.')) {
            const result = await manageAi(ctx, input);
            if (input.action === 'ai.revoke') abortCalls(appId, { organizationId, connectionId, userId });
            return success(result);
        }
        const result = await manageBackend(ctx, input);
        if (!desktop) {
            if (input.action === 'policy') abortCalls(appId, { organizationId });
            if (typeof input.service === 'string') {
                const service = input.service;
                if (['bind', 'unbind', 'allow', 'deny'].includes(input.action)) abortCalls(appId, { organizationId, service });
                if (input.action === 'revoke') abortCalls(appId, { organizationId, service, connectionId });
                if (input.action === 'withdraw') abortCalls(appId, { organizationId, service, connectionId, userId });
            }
        }
        return success(result);
    } catch (e) {
        const code = reason(e);
        return error(code, code === 'FORBIDDEN' ? 403 : code === 'CONFLICT' || code === 'SESSION_CLOSED' ? 409 : 400);
    }
}

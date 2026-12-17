import { randomUUID } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { authorizeBackend, backendCallSchema, type AppSession } from '@getdory/app-protocol';
import { getDBService } from '@dory/database';
import { dataOperation, readRerankDocuments } from '@dory/app-host/client';
import { isServerAppsEnabled } from '@dory/shared/runtime';
import { getSessionFromRequest } from '@/lib/auth/session';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { resolveOrganizationAccess } from '../authz';
import { readRequest, error, publicErrors } from './api';
import { isSameOrigin } from './requests';
import { extensionContext } from './extension-api';
import { backendExtension, handleExtension } from './extensions';
import { active, permissions } from './service';
import { getAppHost } from './host';
import { bindCall } from './backend-activity';
import { callAi } from './backend-ai';
import { backendServices } from './backend-services';
import { allowsSource, appPermissions } from './permissions';

const input = z.strictObject({ sessionId: z.string().min(1).max(160), requestId: z.string().regex(/^[\w.-]{1,128}$/), call: backendCallSchema });
function reason(cause: unknown) {
    return cause instanceof Error && publicErrors.has(cause.message) ? cause.message : 'BACKEND_EXECUTION';
}
export async function backendPost(req: NextRequest) {
    if (!isServerAppsEnabled()) return error('APP_DISABLED', 404);
    if (!isSameOrigin(req) || req.headers.get('content-type')?.split(';')[0] !== 'application/json') return error('FORBIDDEN', 403);
    const auth = await getSessionFromRequest(req);
    const organizationId = resolveCurrentOrganizationId(auth),
        userId = auth?.user?.id,
        loginId = auth?.session?.id;
    if (!organizationId || !loginId || !userId || isAnonymousUser(auth.user)) return error('UNAUTHORIZED', 401);
    if (organizationId !== req.headers.get('x-dory-organization-id') || userId !== req.headers.get('x-dory-user-id')) return error('FORBIDDEN', 403);
    const parsed = input.safeParse(await readRequest(req).catch(() => null));
    if (!parsed.success || !parsed.data.call.viewId) return error('INVALID_REQUEST', 400);
    const { sessionId, requestId, call } = parsed.data;
    const page = parsed.data.call.viewId;
    const scope = { userId, organizationId };
    const host = await getAppHost();
    const run = host.backend;
    if (!run) return error('APP_HOST_UNAVAILABLE', 503);
    const ctx = await extensionContext(req, organizationId, userId, loginId, false, requestId);
    const servicesContext = { db: ctx.db.apps, host, scope, loginId, admin: false, resolveAccess: resolveOrganizationAccess };
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, req.signal, AbortSignal.timeout(call.stream ? 120000 : 30000)]);
    ctx.signal = signal;
    const pipe = new TransformStream<Uint8Array, Uint8Array>();
    const writer = pipe.writable.getWriter();
    void writer.closed.catch(() => controller.abort());
    const write = (frame: unknown) => writer.write(new TextEncoder().encode(JSON.stringify(frame) + '\n'));
    const start = Date.now();
    async function execute() {
        let release: (() => unknown) | undefined;
        let unbind: (() => void) | undefined;
        let bytes = 0;
        try {
            let session: AppSession;
            let verify: () => Promise<void>;
            if (sessionId.startsWith('ext_')) {
                const binding = await backendExtension(ctx, sessionId, page, requestId, controller);
                ({ session, check: verify, release } = binding);
            } else {
                const get = async () => (await active(servicesContext, await permissions(servicesContext), sessionId)).session;
                const source = await get();
                if (source.page !== page) throw Error('FORBIDDEN');
                session = source;
                verify = async () => {
                    await get();
                };
            }
            const { manifest, connection } = session;
            const canEdit = async () => {
                const access = await ctx.access();
                if (!access || access.userId !== userId || access.organizationId !== organizationId) return false;
                return manifest.type === 'connection'
                    ? !!access.permissions.connection.update && allowsSource(access, connection.id, 'write')
                    : appPermissions(access).canUpdate(connection.id);
            };
            const spec = authorizeBackend(manifest, page, session, call.method);
            unbind = bindCall({ ...scope, controller, connectionId: connection.id, appId: manifest.id, services: spec.services ?? [] });
            let stamp: string | undefined;
            const check = async (): Promise<void> => {
                signal.throwIfAborted();
                await verify();
                const now = await getSessionFromRequest(req);
                if (!now || now.session.id !== loginId || now.user.id !== userId || resolveCurrentOrganizationId(now) !== organizationId) throw Error('SESSION_CLOSED');
                authorizeBackend(manifest, page, session, call.method);
                if (spec.permissions.includes('ai.rerank') && !(await ctx.access())?.permissions.exports?.run) throw Error('FORBIDDEN');
                if (spec.permissions.includes('config.write') && !(await canEdit())) throw Error('FORBIDDEN');
                stamp = await service.authorize(call.method, stamp);
                signal.throwIfAborted();
            };
            const installed = await ctx.installed?.(manifest.id);
            if (!installed?.enabled || !installed.activationId || installed.manifest.version !== manifest.version) throw Error('SESSION_CLOSED');
            const service = backendServices({ db: ctx.db, ...scope, connectionId: connection.id, manifest, signal, check, runtime: 'web', canEdit: await canEdit() });
            let code = 'OK';
            try {
                await check();
                const result = await run!(
                    { session, ...scope, activation: installed.activationId, call },
                    {
                        signal,
                        check,
                        event: async event => {
                            bytes += Buffer.byteLength(JSON.stringify(event));
                            await write({ event });
                        },
                        operation: async (method, args) => {
                            if (/^(kv|config|http)\./.test(method)) return service.call(method, args);
                            const nested = randomUUID();
                            const abort = () => {
                                if (manifest.type === 'datasource') void host.cancel(scope, sessionId, nested).catch(() => {});
                            };
                            signal.addEventListener('abort', abort, { once: true });
                            try {
                                if (method.startsWith('ai.')) {
                                    return await callAi(
                                        {
                                            db: await getDBService(),
                                            ...scope,
                                            manifest,
                                            connectionId: connection.id,
                                            check,
                                            signal,
                                            canExport: !!(await ctx.access())?.permissions.exports?.run,
                                        },
                                        call.method,
                                        requestId,
                                        method,
                                        args,
                                        input => readRerankDocuments(session, input, op => host.call(scope, sessionId, nested, op)),
                                    );
                                }
                                return await dataOperation(
                                    session,
                                    method,
                                    args,
                                    op => handleExtension(ctx, { action: 'call', sessionId, requestId: nested, call: op }),
                                    op => host.call(scope, sessionId, nested, op),
                                );
                            } finally {
                                signal.removeEventListener('abort', abort);
                            }
                        },
                    },
                );
                await check();
                bytes += Buffer.byteLength(JSON.stringify(result));
                await write({ result });
            } catch (cause) {
                code = reason(cause);
                throw cause;
            } finally {
                await service.audit({ requestId, method: call.method, durationMs: Date.now() - start, bytes, code });
            }
        } finally {
            unbind?.();
            release?.();
        }
    }
    void execute()
        .catch(cause => write({ error: reason(cause) }))
        .finally(() => {
            controller.abort();
            return writer.close();
        })
        .catch(() => {});
    return new Response(pipe.readable, { headers: { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } });
}

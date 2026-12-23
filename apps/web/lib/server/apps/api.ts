import type { NextRequest } from 'next/server';
import { MAX_MESSAGE } from '@getdory/app-protocol';
import { getDBService } from '@dory/database';
import { isServerAppsEnabled } from '@dory/shared/runtime';

import { isPlatformAdmin } from '../platform-admin';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { isAnonymousUser } from '@/lib/auth/anonymous-user';
import { getSessionFromRequest } from '@/lib/auth/session';
import { resolveOrganizationAccess } from '@/lib/server/authz';
import { isDockerAppAdmin } from './docker-admin';
import { isLocalAppDevelopmentRequest } from './local-request';
import { getAppHost } from './host';
import { handleAppUpload } from './imports';
import { isSameOrigin, requests } from './requests';
import { handleAppRequest } from './service';

// Never put driver exceptions, directory paths or database errors into the envelope.
export const publicErrors = new Set([
    'AI_MODEL_UNAVAILABLE',
    'AI_TIMEOUT',
    'AI_SERVICE_UNAVAILABLE',
    'AI_DIMENSION_MISMATCH',
    'INVALID_AI_RESPONSE',
    'RERANK_TEXT_MISSING',
    'AI_CONSENT_REQUIRED',
    'INVALID_INPUT',
    'INVALID_OUTPUT',
    'BACKEND_OPERATION_LIMIT',
    'BACKEND_EXECUTION',
    'BACKEND_CRASHED',
    'BACKEND_TIMEOUT',
    'QUOTA_EXCEEDED',
    'INVALID_BACKEND',
    'SERVICE_UNAVAILABLE',
    'SERVICE_UNAUTHORIZED',
    'CREDENTIALS_UNAVAILABLE',
    'INVALID_FIELD',
    'UNSUPPORTED_CAPABILITY',
    'QUERY_TIMEOUT',
    'APP_MISSING',
    'APP_BUSY',
    'APP_DISABLED',
    'APP_HOST_UNAVAILABLE',
    'APP_HEALTH_FAILED',
    'APP_INSTALL_TIMEOUT',
    'APP_INSTALL_FAILED',
    'LOCAL_BUILD_REQUIRED',
    'LOCAL_ID_REQUIRED',
    'NATIVE_TRUST_REQUIRED',
    'NEWER_VERSION_REQUIRED',
    'IMPORT_EXPIRED',
    'CATALOG_UNAVAILABLE',
    'INCOMPATIBLE',
    'VERIFICATION_FAILED',
    'DRIVER_UNAVAILABLE',
    'DRIVER_INCOMPATIBLE',
    'DRIVER_CRASHED',
    'DRIVER_TIMEOUT',
    'DRIVER_STOPPED',
    'DRIVER_ERROR',
    'AUTH_FAILED',
    'NETWORK_UNREACHABLE',
    'TLS_FAILED',
    'INVALID_QUERY',
    'CURSOR_EXPIRED',
    'SQL_ERROR',
    'REMOTE_SERVER_INCOMPATIBLE',
    'SQL_READ_ONLY',
    'SQL_OUTCOME_UNKNOWN',
    'ACCESS_DENIED',
    'RESULT_ROW_TOO_LARGE',
    'RESULT_SCHEMA_TOO_LARGE',
    'DIRECTORY_NOT_FOUND',
    'DIRECTORY_DENIED',
    'INVALID_DIRECTORY',
    'INVALID_REQUEST',
    'SESSION_CLOSED',
    'FORBIDDEN',
    'CANCELLED',
    'MESSAGE_TOO_LARGE',
    'CONFLICT',
]);

export function error(code: string, status: number) {
    return Response.json({ error: code }, { status, headers: { 'cache-control': 'no-store' } });
}

async function readBytes(req: NextRequest) {
    const reader = req.body?.getReader();
    if (!reader || Number(req.headers.get('content-length')) > MAX_MESSAGE) throw new Error('INVALID_REQUEST');
    const buffers: Uint8Array[] = [];
    let length = 0;
    while (true) {
        const next = await reader.read();
        if (next.done) break;
        length += next.value.length;
        if (length > MAX_MESSAGE) {
            await reader.cancel();
            throw new Error('MESSAGE_TOO_LARGE');
        }
        buffers.push(next.value);
    }
    return Buffer.concat(buffers);
}

export async function readRequest(req: NextRequest) {
    const bytes = await readBytes(req);
    try {
        return JSON.parse(bytes.toString('utf8')) as unknown;
    } catch {
        throw new Error('INVALID_REQUEST');
    }
}

export function appsPost(resource: keyof typeof requests) {
    return async function POST(req: NextRequest) {
        if (!isServerAppsEnabled()) return error('APP_DISABLED', 404);
        if (!isSameOrigin(req)) return error('FORBIDDEN', 403);
        const contentType = req.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
        const upload = resource === 'imports' && contentType === 'application/octet-stream';
        if (!upload && contentType !== 'application/json') return error('INVALID_REQUEST', 415);
        try {
            const session = await getSessionFromRequest(req);
            const userId = session?.user?.id;
            const loginId = session?.session?.id;
            if (!userId || !loginId || isAnonymousUser(session?.user)) return error('UNAUTHORIZED', 401);
            const organizationId = resolveCurrentOrganizationId(session);
            // A stale tab must not perform operations as a new login in the same organization.
            if (userId !== req.headers.get('x-dory-user-id') || !organizationId || organizationId !== req.headers.get('x-dory-organization-id')) {
                return error('FORBIDDEN', 403);
            }
            const admin = isPlatformAdmin(session);
            const localDevelopment = isLocalAppDevelopmentRequest(req);
            if (resource === 'imports' && !admin && !localDevelopment && !(await isDockerAppAdmin(organizationId, userId))) return error('FORBIDDEN', 403);
            const context = async () => ({
                db: (await getDBService()).apps,
                host: await getAppHost(),
                scope: { userId, organizationId },
                admin,
                localDevelopment,
                loginId,
                resolveAccess: resolveOrganizationAccess,
            });
            if (upload) {
                await handleAppUpload(await context(), await readBytes(req));
                return Response.json({ result: null }, { headers: { 'cache-control': 'no-store' } });
            }
            const parsed = requests[resource].safeParse(await readRequest(req));
            if (!parsed.success) return error('INVALID_REQUEST', 400);
            const result = await handleAppRequest(await context(), parsed.data);
            const payload = JSON.stringify({ result: result ?? null }, (_, value) => {
                if (typeof value === 'bigint') return value.toString();
                if (value instanceof Uint8Array) return Array.from(value);
                return value;
            });
            return new Response(payload, {
                status: resource === 'manage' && parsed.data.action !== 'probe' ? 202 : 200,
                headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
            });
        } catch (e) {
            const code = e instanceof Error && publicErrors.has(e.message) ? e.message : 'APP_HOST_UNAVAILABLE';
            const status = code === 'FORBIDDEN' ? 403 : code === 'APP_HOST_UNAVAILABLE' ? 503 : code === 'CONFLICT' || code === 'SESSION_CLOSED' ? 409 : 400;
            return error(code, status);
        }
    };
}

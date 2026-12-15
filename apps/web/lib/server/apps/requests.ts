import { getExternalRequestOrigin } from '../request-origin';
import { z } from 'zod';
import { appId, callSchema } from '@dory/app-protocol';
import { sourceEnvironments } from '@dory/shared/types/source-scope';

const token = z.string().min(1).max(160);
const id = token.startsWith('app_');
const handle = z.string().regex(/^[a-f0-9]{64}$/);
const name = z.string().trim().min(1).max(120);
const sessionId = token;
const requestId = token;
const viewId = token;
const organizationId = token;

export const requests = {
    snapshot: z.strictObject({ action: z.literal('list') }),
    catalog: z.strictObject({ action: z.enum(['catalog', 'catalogMedia']) }),
    manage: z.discriminatedUnion('action', [
        z.strictObject({ action: z.enum(['install', 'update', 'rollback', 'disable', 'enable', 'uninstall', 'cancel']), appId }),
        z.strictObject({ action: z.literal('probe'), token, success: z.boolean() }),
    ]),
    connections: z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('testConnection'), appId, handle }),
        z.strictObject({
            action: z.literal('saveConnection'),
            input: z.strictObject({ appId, name, handle, id: id.optional(), environment: z.enum(sourceEnvironments).nullable().optional() }),
        }),
        z.strictObject({ action: z.literal('removeConnection'), id }),
        z.strictObject({ action: z.literal('preview'), organizationId }),
    ]),
    sessions: z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('open'), id }),
        z.strictObject({ action: z.literal('call'), sessionId, requestId, call: callSchema }),
        z.strictObject({ action: z.literal('cancel'), sessionId, requestId }),
        z.strictObject({ action: z.literal('close'), sessionId }),
    ]),
    state: z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('getState'), sessionId, viewId }),
        z.strictObject({
            action: z.literal('setState'),
            sessionId,
            viewId,
            state: z.record(z.string(), z.unknown()).refine(value => Buffer.byteLength(JSON.stringify(value)) <= 16384),
        }),
    ]),
    directories: z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('list'), appId }),
        z.strictObject({ action: z.literal('admin') }),
        z.strictObject({ action: z.literal('assign'), handle, label: name.regex(/^[^/\\]+$/), appId, organizationId: organizationId.nullable(), version: z.int().nonnegative() }),
    ]),
};

export type AppRequest = z.output<(typeof requests)[keyof typeof requests]>;

export function isSameOrigin(req: Request) {
    const site = req.headers.get('sec-fetch-site');
    return (!site || site === 'same-origin') && req.headers.get('origin') === getExternalRequestOrigin(req);
}

import { isDesktopAgentRuntime } from '@dory/shared/runtime';
import { getExternalRequestOrigin } from '../request-origin';
import { z } from 'zod';
import { appId, screenshotRequest, remoteDraft, remoteNetworkSchema, remoteValues, callSchema, viewStateSchema } from '@getdory/app-protocol';
import { connectionTagColors } from '@dory/shared/types/connections';
import { sourceEnvironments } from '@dory/shared/types/source-scope';

const token = z.string().min(1).max(160);
const id = token.startsWith('app_');
const handle = z.string().regex(/^[a-f0-9]{64}$/);
const remoteHandle = z.string().regex(/^remote:[a-f0-9-]{36}$/);
const resource = z.union([handle, remoteHandle]);
const name = z.string().trim().min(1).max(120);
const sessionId = token;
const requestId = token;
const viewId = token;
const organizationId = token;
const importToken = z.uuid();

export const requests = {
    snapshot: z.strictObject({ action: z.literal('list') }),
    catalog: z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('catalog') }),
        z.strictObject({ action: z.literal('catalogSnapshot'), mode: z.enum(['cached', 'auto', 'refresh']) }),
        z.strictObject({ action: z.literal('catalogMedia'), revision: z.int().positive().optional(), force: z.boolean().optional() }),
        z.strictObject({ action: z.literal('catalogScreenshot'), input: screenshotRequest }),
    ]),
    manage: z.discriminatedUnion('action', [
        z.strictObject({ action: z.enum(['install', 'update', 'disable', 'enable', 'uninstall', 'cancel']), appId }),
        z.strictObject({ action: z.literal('rollback'), appId, nativeApproved: z.boolean().optional() }),
        z.strictObject({ action: z.literal('probe'), token, success: z.boolean() }),
    ]),
    imports: z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('startImport'), kind: z.enum(['archive', 'folder']) }),
        z.strictObject({ action: z.literal('prepareImport'), token: importToken }),
        z.strictObject({ action: z.literal('approveImport'), token: importToken, nativeApproved: z.boolean() }),
        z.strictObject({ action: z.literal('cancelImport'), token: importToken }),
        z.strictObject({ action: z.literal('setNativeTrust'), enabled: z.boolean() }),
    ]),
    connections: z.discriminatedUnion('action', [
        z
            .strictObject({
                action: z.literal('testConnection'),
                appId,
                handle: z.union([resource, remoteDraft]).optional(),
                id: id.optional(),
                fields: remoteValues.optional(),
                network: remoteNetworkSchema.optional(),
            })
            .refine(v => (v.fields ? v.handle === undefined && !v.id : v.handle !== undefined && !v.network)),
        z.strictObject({
            action: z.literal('saveConnection'),
            input: z
                .strictObject({
                    appId,
                    name,
                    handle: resource.optional(),
                    remote: remoteDraft.optional(),
                    fields: remoteValues.optional(),
                    network: remoteNetworkSchema.optional(),
                    metadataOnly: z.literal(true).optional(),
                    configVersion: z.int().positive().optional(),
                    id: id.optional(),
                    environment: z.enum(sourceEnvironments).nullable().optional(),
                    tags: z.enum(connectionTagColors).nullable().optional(),
                })
                .refine(
                    v =>
                        [v.handle, v.remote, v.fields, v.metadataOnly].filter(Boolean).length === 1 &&
                        (!v.network || !!v.fields) &&
                        (v.metadataOnly ? !!v.id && !!v.configVersion : !v.configVersion),
                ),
        }),
        z.strictObject({ action: z.literal('removeConnection'), id }),
        z.strictObject({ action: z.literal('preview'), organizationId }),
    ]),
    sessions: z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('open'), id, viewId: viewId.optional() }),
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
            state: viewStateSchema,
        }),
    ]),
    directories: z.discriminatedUnion('action', [
        z.strictObject({ action: z.literal('list'), appId }),
        z.strictObject({ action: z.literal('admin') }),
        z.strictObject({ action: z.literal('testRemote'), appId, remote: remoteValues, network: remoteNetworkSchema.optional() }),
        z.strictObject({
            action: z.literal('assignRemote'),
            appId,
            organizationId: organizationId.nullable(),
            label: name,
            version: z.int().nonnegative(),
            handle: remoteHandle.optional(),
            remote: remoteValues.optional(),
            network: remoteNetworkSchema.optional(),
        }),
        z.strictObject({ action: z.literal('assign'), handle, label: name.regex(/^[^/\\]+$/), appId, organizationId: organizationId.nullable(), version: z.int().nonnegative() }),
    ]),
};

export type AppRequest = z.output<(typeof requests)[keyof typeof requests]>;

function matchesOrigin(req: Request, origin: string) {
    const site = req.headers.get('sec-fetch-site');
    return (!site || site === 'same-origin') && req.headers.get('origin') === origin;
}

export function isSameOrigin(req: Request) {
    return matchesOrigin(req, getExternalRequestOrigin(req));
}

export function isPluginTaskOrigin(req: Request) {
    if (!isDesktopAgentRuntime()) return isSameOrigin(req);
    // Desktop's BETTER_AUTH_URL points to the cloud. Electron serves the workspace on its own loopback port.
    const port = Number(process.env.PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
    const host = `127.0.0.1:${port}`;
    return req.headers.get('host') === host && matchesOrigin(req, `http://${host}`);
}

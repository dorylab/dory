import { createHash } from 'node:crypto';
import { authorizeCall, callSchema, isWorkWrite, type AppFeatures, type DriverCall, type Manifest } from '@getdory/app-protocol';
import { z } from 'zod';

const connectionId = z.string().startsWith('app_').min(5).max(160);
const method = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,79}$/);
// Keep the public tool schema finite for providers that reject recursive JSON schema.
const args = z.string().max(16384).describe('JSON object encoded as a string. Never include credentials.');
export const pluginReadInput = z.strictObject({
    workId: z.string().min(1).max(160),
    requestId: z.string().max(160).optional(),
    connectionId: connectionId.optional(),
    operation: z.enum(['list', 'describe', 'read']),
    method: method.optional(),
    args: args.optional(),
});
export const pluginWriteInput = z.strictObject({ connectionId, method: method.refine(isWorkWrite), args });
export const pluginRequest = z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('list') }),
    z.strictObject({
        operation: z.enum(['describe', 'read', 'write']),
        connectionId,
        revision: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
        call: callSchema.optional(),
    }),
]);
export type PluginRequest = z.infer<typeof pluginRequest>;
type Connection = { id: string; name: string; appId: string; driverId: string; configVersion: number };
const standard = [
    ['listDatabases', 'catalog.databases', '{}'],
    ['listTables', 'catalog.list', '{database?}'],
    ['describeTable', 'schema.read', '{table, database?}'],
    ['scan', 'data.scan', '{table, database?, columns?, offset?, limit? (1-50)}'],
] as const;

export function pluginCall(name: string, json = '{}', write = false) {
    const params = z.record(z.string(), z.json()).parse(JSON.parse(json));
    if (write !== isWorkWrite(name)) throw Error('FORBIDDEN');
    if (name === 'scan')
        params.limit = z
            .int()
            .min(1)
            .max(50)
            .parse(params.limit ?? 20);
    return callSchema.parse(standard.some(([key]) => key === name) ? { method: name, params } : { method: 'invoke', params: { method: name, args: params } });
}

export function pluginInfo(connection: Connection, manifest: Manifest, mayWrite: boolean) {
    const { id, name, appId, driverId, configVersion } = connection;
    if (manifest.type !== 'datasource' || manifest.id !== appId || manifest.driver.id !== driverId) throw Error('FORBIDDEN');
    const revision = createHash('sha256')
        .update(JSON.stringify([id, configVersion, appId, manifest.version, driverId, manifest.driver.work]))
        .digest('hex');
    const writable = mayWrite && Boolean(manifest.driver.work?.some(entry => isWorkWrite(entry.method)));
    return { id, name, appId, driverId, revision, writable };
}
export type PluginInfo = ReturnType<typeof pluginInfo>;

export async function runPluginCall(
    input: Exclude<PluginRequest, { operation: 'list' }>,
    connection: Connection,
    manifest: Manifest,
    features: AppFeatures,
    mayWrite: boolean,
    invoke: (call: DriverCall) => Promise<unknown>,
) {
    const info = pluginInfo(connection, manifest, mayWrite);
    if (manifest.type !== 'datasource' || input.connectionId !== info.id || (input.revision && input.revision !== info.revision)) throw Error('FORBIDDEN');
    const custom = (manifest.driver.work ?? []).filter(entry => features.methods.includes(entry.method));
    const read = standard
        .filter(([, cap]) => features.capabilities.includes(cap) && manifest.driver.capabilities.includes(cap))
        .map(([method, , description]) => ({ method: String(method), description: String(description) }));
    read.push(...custom.filter(entry => !isWorkWrite(entry.method)));
    const write = info.writable ? custom.filter(entry => isWorkWrite(entry.method)) : [];
    if (input.operation === 'describe') return { read, write };
    const writing = input.operation === 'write';
    if (writing && !input.revision) throw Error('FORBIDDEN');
    const call = authorizeCall(features, input.call, false, writing);
    if (call.method === 'invoke') {
        if (!custom.some(entry => entry.method === call.params.method) || (writing && !info.writable)) throw Error('FORBIDDEN');
    } else if (!read.some(entry => entry.method === call.method) || (call.method === 'scan' && call.params.limit > 50)) throw Error('FORBIDDEN');
    const result = await invoke(call);
    if (writing) return z.object({ affected: z.int().nonnegative() }).parse(result);
    const json = JSON.stringify(result, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value));
    if (!json) throw Error('DRIVER_ERROR');
    if (json.length > 48000) return { truncated: true, preview: json.slice(0, 48000) };
    return { data: JSON.parse(json) as unknown };
}

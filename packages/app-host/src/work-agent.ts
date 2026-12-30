import { createHash } from 'node:crypto';
import { verifyDataChange } from '@dory/app-host/data-verification';
import { readStatement } from '@dory/app-host/runtime/remote-sql';
import { legacyChange, verifyStudio } from '@dory/app-host/legacy-work-verification';
import {
    batchPageRequest,
    batchPage,
    PREPARE_BATCH,
    dataMethods,
    isDataMethod,
    isDataMutation,
    isWorkVerifier,
    mutationResult,
    workVerifierFor,
    workVerificationSchema,
    tableMetadataSchema,
    sqlMethodAccess,
    remoteSqlResult,
    tableResult,
    authorizeCall,
    callSchema,
    isWorkWrite,
    type AppFeatures,
    type DriverCall,
    type Manifest,
} from '@getdory/app-protocol';
import { z } from 'zod';

export { normalizePluginResult, normalizeLanceResult, type PluginTableResult } from '@dory/app-host/work-result';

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
    topK: z.int().positive().optional().describe('Only for an explicit request for the top K results. Keep the requested K separate from the page size.'),
});
const mutation = (name: string) => isDataMutation(name) || isWorkWrite(name);
export const singleRecordValues = 'For insert and update, values must be one JSON object, never an array. Array fields belong inside the object, e.g. "values":{"vector":[1,2]}.';
export const pluginWriteInput = z.strictObject({
    connectionId,
    method: method.refine(mutation),
    args: args.describe(args.description + ' ' + singleRecordValues),
});
export const pluginRequest = z.discriminatedUnion('operation', [
    z.strictObject({ operation: z.literal('list') }),
    z.strictObject({
        operation: z.enum(['describe', 'read', 'write', 'verify', 'plan']),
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
    [
        'executeSql',
        'sql.execute',
        '{sql, database?, limit?:1-1000}. One read-only SELECT, SHOW or DESCRIBE. Prefer source aggregates and GROUP BY. No writes, comments, batches or arbitrary functions.',
    ],
    ['query', 'data.query', '{table, id? OR filter?: object of scalar equalities, limit?:1-50}. Returns rows with id, values and version. Use exact table from listTables.'],
    ['scan', 'data.scan', '{table, database?, columns?, offset?, limit? (1-50)}'],
] as const;

export function pluginCall(name: string, json = '{}', write = false) {
    const params = z.record(z.string(), z.json()).parse(JSON.parse(json));
    if (isWorkVerifier(name) || write !== mutation(name)) throw Error('FORBIDDEN');
    if (name === 'scan')
        params.limit = z
            .int()
            .min(1)
            .max(50)
            .parse(params.limit ?? 20);
    return callSchema.parse(isDataMethod(name) || standard.some(([key]) => key === name) ? { method: name, params } : { method: 'invoke', params: { method: name, args: params } });
}

export function pluginInfo(connection: Connection, manifest: Manifest, mayWrite: boolean) {
    const { id, name, appId, driverId, configVersion } = connection;
    if (manifest.type !== 'datasource' || manifest.id !== appId || manifest.driver.id !== driverId) throw Error('FORBIDDEN');
    const revision = createHash('sha256')
        .update(
            JSON.stringify([
                id,
                configVersion,
                appId,
                manifest.version,
                driverId,
                manifest.driver.work,
                ...(manifest.driver.mutations ? [manifest.driver.mutations] : []),
                manifest.driver.methods.filter(isWorkVerifier),
                ...(manifest.driver.reads?.length || manifest.driver.capabilities.includes('data.query') ? [manifest.driver.reads, manifest.driver.capabilities] : []),
            ]),
        )
        .digest('hex');
    const { driver } = manifest;
    const writable =
        mayWrite &&
        Boolean(
            driver.work?.some(entry => isWorkWrite(entry.method)) ||
            (driver.capabilities.includes('data.query') && dataMethods.some(m => isDataMutation(m) && driver.capabilities.includes(`data.${m}`))),
        );
    return { id, name, appId, driverId, revision, writable, ...(driver.mutations ? { configVersion, version: manifest.version, mutations: driver.mutations } : {}) };
}
export type PluginInfo = ReturnType<typeof pluginInfo>;

export async function runPluginCall(
    input: Exclude<PluginRequest, { operation: 'list' }>,
    connection: Connection,
    manifest: Manifest,
    features: AppFeatures,
    mayWrite: boolean,
    invoke: (call: DriverCall) => Promise<unknown>,
    signal: AbortSignal = new AbortController().signal,
) {
    const info = pluginInfo(connection, manifest, mayWrite);
    if (manifest.type !== 'datasource' || input.connectionId !== info.id || (input.revision && input.revision !== info.revision)) throw Error('FORBIDDEN');
    const custom = [...(manifest.driver.work ?? []), ...(manifest.driver.reads ?? [])].filter(entry => {
        const access = sqlMethodAccess(entry.method);
        return (
            features.methods.includes(entry.method) &&
            (!access || (access === 'sql.execute' && features.capabilities.includes(access) && manifest.driver.capabilities.includes(access)))
        );
    });
    const read = standard
        .filter(([, cap]) => features.capabilities.includes(cap) && manifest.driver.capabilities.includes(cap))
        .map(([method, , description]) => ({ method: String(method), description: String(description) }));
    const consoleRead = read.find(entry => entry.method === 'executeSql');
    if (consoleRead && manifest.driver.analyticDialect) {
        consoleRead.description += ' Supports read-only WITH, JOIN and aggregate or ranking windows (' + manifest.driver.analyticDialect + ').';
    }
    read.push(...custom.filter(entry => !isWorkWrite(entry.method)));
    const write = info.writable ? custom.filter(entry => isWorkWrite(entry.method)) : [];
    const snapshots = features.capabilities.includes('data.snapshots') && manifest.driver.capabilities.includes('data.snapshots');
    const query = read.find(entry => entry.method === 'query');
    if (snapshots && query)
        query.description =
            '{table, id? OR filter?: scalar equalities, version?, limit?:1-50}. Returns a table version and rows with id and values. Omit version for the latest snapshot.';
    const canVerify = query && (!snapshots || read.some(entry => entry.method === 'describeTable'));
    if (info.writable && canVerify) {
        const descriptions = {
            insert: snapshots
                ? '{table, version, values: {field: value}}. Use the latest table version, include every field and omit id.'
                : '{table, id, values: {field: value}}. Use a new unique ID.',
            update: '{table, id, version, values} with only the fields to change.',
            delete: '{table, id, version}.',
        };
        for (const name of dataMethods) {
            if (!isDataMutation(name) || !features.capabilities.includes(`data.${name}`) || !manifest.driver.capabilities.includes(`data.${name}`)) continue;
            write.push({
                method: name,
                description:
                    descriptions[name] +
                    (name === 'delete' ? '' : ' ' + singleRecordValues) +
                    (name === 'insert'
                        ? ''
                        : snapshots
                          ? ' Use the latest query page version and exact row id from that version.'
                          : ' For changes to an existing record, query its exact id and copy its row version.'),
            });
        }
    }
    const batch = info.mutations?.batch;
    if (input.operation === 'describe') {
        if (info.writable && batch && features.methods.includes(batch.planner)) read.push({ method: PREPARE_BATCH, description: batch.description });
        return { read, write, ...(snapshots && { snapshots: true }), ...(info.mutations && { approval: info.mutations.approval }) };
    }
    if (input.operation === 'plan') {
        if (!input.revision || !info.writable || !batch || input.call?.method !== 'invoke' || input.call.params.method !== batch.planner) throw Error('FORBIDDEN');
        const args = batchPageRequest.parse(input.call.params.args);
        const page = batchPage.parse(await invoke(authorizeCall(features, { method: 'invoke', params: { method: batch.planner, args } })));
        if (!write.some(entry => entry.method === page.mutation.method)) throw Error('FORBIDDEN');
        return page;
    }
    if (input.operation === 'verify') {
        // The input identifies the approved write. Never forward that call to the driver.
        if (!input.revision || !info.writable) throw Error('FORBIDDEN');
        const call = authorizeCall(features, input.call, false, true);
        const read = (request: DriverCall) => {
            signal.throwIfAborted();
            return invoke(authorizeCall(features, request, false, false));
        };
        if (call.method === 'insert' || call.method === 'update' || call.method === 'delete') {
            if (!write.some(entry => entry.method === call.method)) throw Error('FORBIDDEN');
            if (info.mutations?.verify) {
                const args = { ...call.params, method: call.method };
                return workVerificationSchema.parse(await read({ method: 'invoke', params: { method: info.mutations.verify, args } }));
            }
            return verifyDataChange(call, snapshots, read);
        }
        if (call.method !== 'invoke') throw Error('FORBIDDEN');
        const { method, args } = call.params;
        if (!write.some(entry => entry.method === method)) throw Error('FORBIDDEN');
        const verifier = workVerifierFor(method);
        if (manifest.driver.methods.includes(verifier)) {
            const result = await read({ method: 'invoke', params: { method: verifier, args } });
            return workVerificationSchema.parse(result);
        }
        const legacy = legacyChange(manifest, method, args);
        return legacy ? verifyStudio(legacy, read, signal) : { verdict: 'inconclusive' as const };
    }
    const writing = input.operation === 'write';
    if (writing && !input.revision) throw Error('FORBIDDEN');
    const sql = !writing && input.call?.method === 'executeSql';
    const call = authorizeCall(features, input.call, sql, writing);
    // The Work channel never inherits SQL write privileges, even for the owner.
    if (call.method === 'executeSql' && !readStatement(call.params.sql, manifest.driver.analyticDialect)) throw Error('SQL_READ_ONLY');
    if (call.method === 'invoke') {
        if (!custom.some(entry => entry.method === call.params.method) || (writing && !info.writable)) throw Error('FORBIDDEN');
    } else if (!(writing ? write : read).some(entry => entry.method === call.method) || (call.method === 'scan' && call.params.limit > 50)) throw Error('FORBIDDEN');
    let result: unknown;
    if (call.method === 'describeTable' && call.params.metadata) {
        // Keep the Explorer signature intact, including for drivers with a strict older SDK.
        const { table, database } = call.params;
        const params = { table, ...(database !== undefined && { database }) };
        if (manifest.driver.reads?.some(entry => entry.method === 'describeMetadata') && features.methods.includes('describeMetadata')) {
            const reply = await invoke(authorizeCall(features, { method: 'invoke', params: { method: 'describeMetadata', args: params } }));
            result = tableMetadataSchema.parse(reply);
        } else result = await invoke({ method: 'describeTable', params });
    } else result = await invoke(call);
    if (writing) return call.method === 'invoke' ? z.object({ affected: z.int().nonnegative() }).parse(result) : mutationResult.parse(result);
    if (call.method === 'executeSql') {
        const data = remoteSqlResult.parse(result);
        if (!data.columns.length || data.affectedRows !== undefined || data.rows.length > call.params.limit) throw Error('DRIVER_ERROR');
        const names = new Set<string>();
        const columns = data.columns.map(column => {
            let name = column.name;
            for (let i = 2; names.has(name.toLowerCase()); i++) name = column.name + '_' + i;
            names.add(name.toLowerCase());
            return { ...column, name };
        });
        const rows = data.rows.map(row => Object.fromEntries(columns.map(({ name }, i) => [name, row[i]])));
        result = tableResult({
            columns,
            rows,
            scope: data.truncated || /\b(?:LIMIT|OFFSET)\s+\d/i.test(call.params.sql) ? 'partial' : 'complete',
        });
    }
    const json = JSON.stringify(result, (_key, value: unknown) => (typeof value === 'bigint' ? String(value) : value));
    if (!json) throw Error('DRIVER_ERROR');
    if (json.length > 48000) {
        // A JSON prefix could expose the driver's opaque cursor before its first row.
        if (result && typeof result === 'object' && 'kind' in result && result.kind === 'dory.table.v1') return { truncated: true };
        return { truncated: true, preview: json.slice(0, 48000) };
    }
    const data: unknown = JSON.parse(json);
    // A connection can grant scan/query without granting schema introspection.
    if (
        (call.method === 'scan' || call.method === 'query') &&
        !read.some(entry => entry.method === 'describeTable') &&
        data &&
        typeof data === 'object' &&
        'rows' in data &&
        Array.isArray(data.rows) &&
        data.rows.length === 0
    )
        return { data, canDescribe: false };
    return { data };
}

// Loaded by an isolated driver process only. Native modules stay outside both hosts.
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import {
    DRIVER_PROTOCOL_VERSION,
    objectStorage,
    remoteCredentials,
    commonFeatures,
    dataMethods,
    mutationResult,
    queryResult,
    remoteSqlParams,
    remoteSqlResult,
    featureSet,
    type AppDriver,
    type DriverConfig,
    type RemoteConfig,
    remoteValues,
    type DriverConnection,
    type DriverRequest,
    type DriverResponse,
    type Features,
} from '@getdory/app-protocol';

import { checkedCall, checkSize, errorCode } from './wire.js';
import { openNetwork } from './network.js';

const sessions = new Map<string, { connection: DriverConnection; features: Features; closeNetwork?: () => Promise<void> }>();
const active = new Map<string, { sessionId: string; controller: AbortController }>();
let driver: AppDriver<RemoteConfig | DriverConfig>;
let supported: Features;

function parseFeatures(input: unknown) {
    const parsed = featureSet.safeParse(input);
    if (!parsed.success) throw new Error('DRIVER_INCOMPATIBLE');
    return parsed.data;
}

async function hello(declared: unknown) {
    try {
        driver = createRequire(import.meta.url)(process.argv[2]);
    } catch {
        throw new Error('DRIVER_UNAVAILABLE');
    }
    if (typeof driver?.hello !== 'function' || typeof driver.test !== 'function' || typeof driver.open !== 'function') throw new Error('DRIVER_INCOMPATIBLE');
    const { protocolVersion, ...actual } = await driver.hello();
    if (protocolVersion !== DRIVER_PROTOCOL_VERSION) throw new Error('DRIVER_INCOMPATIBLE');
    supported = commonFeatures(parseFeatures(declared), parseFeatures(actual));
    return supported;
}

async function connectionConfig(params: Record<string, unknown>) {
    if ('remote' in params) {
        if (params.directory === '' && !('storage' in params)) return { directory: '', remote: remoteCredentials.parse(params.remote) };
        if ('directory' in params || 'storage' in params) throw Error('INVALID_DIRECTORY');
        return { remote: remoteValues.parse(params.remote) };
    }
    if (params.storage !== undefined) {
        if (params.directory !== '' || !supported.methods.includes('objectStorage')) throw Error('INVALID_DIRECTORY');
        return { directory: '', storage: objectStorage.parse(params.storage) };
    }
    const { directory } = params;
    if (typeof directory !== 'string' || !isAbsolute(directory) || !(await stat(directory)).isDirectory()) throw new Error('INVALID_DIRECTORY');
    await access(directory, constants.R_OK | constants.X_OK);
    return { directory };
}
async function dispatch({ sessionId, method, params, context }: DriverRequest, signal: AbortSignal) {
    if (method === 'hello') return hello(params);
    if (method === 'open' || method === 'test') {
        const config = await connectionConfig(params);
        signal.throwIfAborted();
        const network = 'httpEndpoint' in params ? await openNetwork(params.httpEndpoint, params.network, signal) : undefined;
        const driverNetwork = network && { fetch: network.fetch };
        let connection: DriverConnection | undefined;
        try {
            if (method === 'test') {
                await driver.test(config, signal, driverNetwork);
                return;
            }
            connection = await driver.open(config, signal, driverNetwork);
            const features = commonFeatures(supported, parseFeatures(await connection.capabilities()));
            if (
                (features.capabilities.includes('catalog.list') && !connection.listTables) ||
                (features.capabilities.includes('catalog.databases') && !connection.listDatabases) ||
                (features.capabilities.includes('sql.execute') && !connection.executeSql) ||
                (features.capabilities.includes('schema.read') && !connection.describeTable) ||
                dataMethods.some(name => features.capabilities.includes(`data.${name}`) && typeof connection?.[name] !== 'function') ||
                (features.capabilities.includes('data.scan') && !connection.scan) ||
                (features.methods.length && !connection.invoke) ||
                typeof connection.close !== 'function'
            )
                throw new Error('DRIVER_INCOMPATIBLE');
            signal.throwIfAborted();
            if (sessions.has(sessionId)) throw new Error('INVALID_REQUEST');
            sessions.set(sessionId, { connection, features, closeNetwork: network?.close });
            return;
        } catch (error) {
            await connection?.close?.();
            throw error;
        } finally {
            if (!connection || sessions.get(sessionId)?.connection !== connection) await network?.close();
        }
    }
    const session = sessions.get(sessionId);
    if (!session && method === 'close') return;
    if (!session) throw new Error('SESSION_CLOSED');
    const { connection, features } = session;
    if (method === 'capabilities') return features;
    if (method === 'close') {
        sessions.delete(sessionId);
        for (const request of active.values()) {
            if (request.sessionId === sessionId && request.controller.signal !== signal) request.controller.abort();
        }
        try {
            await connection.close();
        } finally {
            await session.closeNetwork?.();
        }
        return;
    }
    if (method === 'executeSql') {
        // readOnly is attached on the host side of the IPC boundary.
        const { readOnly, ...input } = params;
        if (typeof readOnly !== 'boolean' || !features.capabilities.includes('sql.execute') || (!readOnly && !features.capabilities.includes('sql.write')))
            throw Error('FORBIDDEN');
        const query = remoteSqlParams.parse(input);
        const result = remoteSqlResult.safeParse(await connection.executeSql!({ ...query, readOnly }, signal));
        if (!result.success || result.data.rows.length > query.limit) throw Error('DRIVER_ERROR');
        return result.data;
    }
    const call = checkedCall(features, { method, params }, false, context?.workWrite);
    switch (call.method) {
        case 'listDatabases': {
            const databases = await connection.listDatabases?.(call.params, signal);
            if (!Array.isArray(databases) || !databases.every(item => typeof item?.database === 'string' && item.database.length > 0 && item.database.length <= 1024))
                throw Error('DRIVER_ERROR');
            return databases.map(({ database }) => ({ database }));
        }
        case 'listTables': {
            const tables = await connection.listTables?.(call.params, signal);
            if (!Array.isArray(tables) || !tables.every(name => typeof name === 'string')) throw new Error('DRIVER_ERROR');
            return tables;
        }
        case 'describeTable': {
            const columns = await connection.describeTable?.(call.params, signal);
            if (!Array.isArray(columns) || !columns.every(c => typeof c?.name === 'string' && typeof c.type === 'string')) throw new Error('DRIVER_ERROR');
            return columns;
        }
        case 'scan': {
            const page = await connection.scan?.(call.params, signal);
            if (
                !page ||
                !Array.isArray(page.rows) ||
                page.rows.length > call.params.limit ||
                !page.rows.every(row => row !== null && typeof row === 'object' && !Array.isArray(row)) ||
                page.nextOffset !== call.params.offset + page.rows.length ||
                typeof page.hasMore !== 'boolean' ||
                (page.hasMore && page.rows.length === 0) ||
                (page.partial !== undefined && typeof page.partial !== 'boolean') ||
                (page.total !== undefined && (!Number.isSafeInteger(page.total) || page.total < 0))
            )
                throw new Error('DRIVER_ERROR');
            return page;
        }
        case 'query': {
            const page = queryResult.parse(await connection.query!(call.params, signal));
            if (page.rows.length > call.params.limit || (call.params.id !== undefined && (page.hasMore || page.rows.length > 1))) throw Error('DRIVER_ERROR');
            return page;
        }
        case 'insert':
            return mutationResult.parse(await connection.insert!(call.params, signal));
        case 'update':
            return mutationResult.parse(await connection.update!(call.params, signal));
        case 'delete':
            return mutationResult.parse(await connection.delete!(call.params, signal));
        case 'invoke':
            return connection.invoke?.(call.params, signal, context);
    }
}

export async function receive(request: DriverRequest, send: (reply: DriverResponse) => void) {
    const { protocolVersion, requestId, sessionId, method } = request;
    if (protocolVersion !== DRIVER_PROTOCOL_VERSION) return;
    if (method === 'cancel') {
        const target = active.get(requestId);
        if (target?.sessionId === sessionId) target.controller.abort();
        return;
    }
    const controller = new AbortController();
    const envelope = { protocolVersion, requestId, sessionId };
    active.set(requestId, { sessionId, controller });
    try {
        const result = await dispatch(request, controller.signal);
        controller.signal.throwIfAborted();
        const response: DriverResponse = { ...envelope, result };
        checkSize(response);
        send(response);
    } catch (error) {
        const fallback = !('remote' in request.params) && (method === 'test' || method === 'open') ? 'INVALID_DIRECTORY' : 'DRIVER_ERROR';
        send({ ...envelope, error: controller.signal.aborted ? 'CANCELLED' : errorCode(error, fallback) });
    } finally {
        active.delete(requestId);
    }
}

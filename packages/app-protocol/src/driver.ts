import { z } from 'zod';

import {
    DRIVER_PROTOCOL_VERSION,
    authorizeCall,
    commonFeatures,
    featureSet,
    isDataMutation,
    isWorkWrite,
    isWorkVerifier,
    mutationResult,
    queryResult,
    remoteSqlResult,
    type AppDriver,
    type Capability,
    type DriverCall,
    type DriverConfig,
    type DriverConnection,
    type DriverInvocationContext,
    type DriverNetwork,
    type Features,
    type ParsedCall,
    type RemoteConfig,
} from './index.ts';

export { tableContinuationSchema, tableMetadata, tableResult, tableResultPage, type TableResult } from './analysis.ts';

export type DriverOperations = Omit<DriverConnection, 'capabilities'> & Partial<Pick<DriverConnection, 'capabilities'>>;
export interface DriverDefinition<Config extends DriverConfig | RemoteConfig> {
    /** Accept the driver section of the manifest. Only the two feature lists leave the driver. */
    features: { capabilities: readonly string[]; methods: readonly string[] };
    open(config: Config, signal: AbortSignal, network?: DriverNetwork): DriverOperations | Promise<DriverOperations>;
    /** Optional native probe. By default test the same connection and release it immediately. */
    test?: AppDriver<Config>['test'];
}

const handlers: Partial<Record<Capability, keyof DriverOperations>> = {
    'catalog.databases': 'listDatabases',
    'catalog.list': 'listTables',
    'schema.read': 'describeTable',
    'data.scan': 'scan',
    'data.query': 'query',
    'data.insert': 'insert',
    'data.update': 'update',
    'data.delete': 'delete',
    'sql.execute': 'executeSql',
};

const identifier = z.string().min(1).max(1024);
const databases = z.array(z.object({ database: identifier }));
const tables = z.array(identifier);
const columns = z.array(z.object({ name: identifier, type: z.string(), nullable: z.boolean().optional() }));
const scanPage = z.object({
    rows: z.array(z.record(z.string(), z.unknown())),
    nextOffset: z.int().nonnegative(),
    hasMore: z.boolean(),
    partial: z.boolean().optional(),
    total: z.int().nonnegative().optional(),
});

function result<T>(schema: z.ZodType<T>, value: unknown, signal?: AbortSignal): T {
    signal?.throwIfAborted();
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw Error('DRIVER_ERROR');
    return parsed.data;
}

function checkFeatures(features: Features, operations?: DriverOperations) {
    if (features.methods.some(method => isDataMutation(method) || isWorkWrite(method) || isWorkVerifier(method))) throw Error('DRIVER_INCOMPATIBLE');
    const has = (cap: Capability) => features.capabilities.includes(cap);
    const snapshots = has('data.snapshots');
    if ((snapshots && !has('data.query')) || (has('sql.write') && !has('sql.execute'))) throw Error('DRIVER_INCOMPATIBLE');
    if ((has('data.insert') || has('data.update') || has('data.delete')) && (!has('data.query') || (snapshots && !has('schema.read')))) throw Error('DRIVER_INCOMPATIBLE');
    if (!operations) return;
    if (typeof operations.close !== 'function' || (features.methods.length && typeof operations.invoke !== 'function')) throw Error('DRIVER_INCOMPATIBLE');
    for (const capability of features.capabilities) {
        const method = handlers[capability];
        if (method && typeof operations[method] !== 'function') throw Error('DRIVER_INCOMPATIBLE');
    }
}

type Input<M extends DriverCall['method']> = Extract<DriverCall, { method: M }>['params'];
type SqlInput = Input<'executeSql'> & { readOnly: boolean };

function managedConnection(driver: DriverOperations, features: Features) {
    const closed = new AbortController();
    let closing: Promise<void> | undefined;
    const snapshots = features.capabilities.includes('data.snapshots');
    const versioned = features.capabilities.includes('data.update') || features.capabilities.includes('data.delete');

    function active(signal?: AbortSignal) {
        if (closed.signal.aborted) throw Error('SESSION_CLOSED');
        signal?.throwIfAborted();
        return signal ? AbortSignal.any([signal, closed.signal]) : closed.signal;
    }

    function checked<M extends DriverCall['method']>(method: M, params: Input<M>): Extract<ParsedCall, { method: M }> {
        // Authorization for the user's turn belongs to the host. This second check
        // limits dispatch to the active connection and validates direct SDK calls.
        const matches = (call: ParsedCall): call is Extract<ParsedCall, { method: M }> => call.method === method;
        try {
            const call = authorizeCall(features, { method, params }, method === 'executeSql', isDataMutation(method));
            if (matches(call)) return call;
        } catch (error) {
            if (error instanceof Error && error.message === 'FORBIDDEN') throw error;
        }
        throw Error('INVALID_REQUEST');
    }

    return {
        capabilities: () => featureSet.parse(features),
        async listDatabases(params: Input<'listDatabases'>, signal?: AbortSignal) {
            const request = active(signal);
            return result(databases, await driver.listDatabases!(checked('listDatabases', params).params, request), request);
        },
        async listTables(params: Input<'listTables'>, signal?: AbortSignal) {
            const request = active(signal);
            return result(tables, await driver.listTables!(checked('listTables', params).params, request), request);
        },
        async describeTable(params: Input<'describeTable'>, signal?: AbortSignal) {
            const request = active(signal);
            return result(columns, await driver.describeTable!(checked('describeTable', params).params, request), request);
        },
        async scan(params: Input<'scan'>, signal?: AbortSignal) {
            const request = active(signal);
            const input = checked('scan', params).params;
            const page = result(scanPage, await driver.scan!(input, request), request);
            if (page.rows.length > input.limit || page.nextOffset !== input.offset + page.rows.length || (page.hasMore && !page.rows.length)) throw Error('DRIVER_ERROR');
            return page;
        },
        async query(params: Input<'query'>, signal?: AbortSignal) {
            const request = active(signal);
            const input = checked('query', params).params;
            const page = result(queryResult, await driver.query!(input, request), request);
            if (page.rows.length > input.limit || (input.id !== undefined && (page.hasMore || page.rows.length > 1))) throw Error('DRIVER_ERROR');
            if (snapshots) {
                if (!page.version || page.total === undefined || page.total < page.rows.length || (input.version !== undefined && page.version !== input.version))
                    throw Error('DRIVER_ERROR');
            } else if (versioned && page.rows.some(row => row.version === undefined)) throw Error('DRIVER_ERROR');
            return page;
        },
        async insert(params: Input<'insert'>, signal?: AbortSignal) {
            const request = active(signal);
            return result(mutationResult, await driver.insert!(checked('insert', params).params, request));
        },
        async update(params: Input<'update'>, signal?: AbortSignal) {
            const request = active(signal);
            return result(mutationResult, await driver.update!(checked('update', params).params, request));
        },
        async delete(params: Input<'delete'>, signal?: AbortSignal) {
            const request = active(signal);
            return result(mutationResult, await driver.delete!(checked('delete', params).params, request));
        },
        async invoke(params: Input<'invoke'>, signal?: AbortSignal, context?: DriverInvocationContext) {
            const request = active(signal);
            const reply = await driver.invoke!(checked('invoke', params).params, request, context);
            request.throwIfAborted();
            return reply;
        },
        async executeSql({ readOnly, ...params }: SqlInput, signal?: AbortSignal) {
            const request = active(signal);
            if (typeof readOnly !== 'boolean' || (!readOnly && !features.capabilities.includes('sql.write'))) throw Error('FORBIDDEN');
            const input = checked('executeSql', params).params;
            const page = result(remoteSqlResult, await driver.executeSql!({ ...input, readOnly }, request), readOnly ? request : undefined);
            if (page.rows.length > input.limit) throw Error('DRIVER_ERROR');
            return page;
        },
        close() {
            if (!closing) {
                closing = Promise.resolve().then(() => driver.close());
                closed.abort();
            }
            return closing;
        },
    } satisfies DriverConnection;
}

/** Project a full manifest driver onto the protocol's capability lists. */
export function driverFeatures({ capabilities, methods }: DriverDefinition<DriverConfig>['features']): Features {
    const features = featureSet.parse({ capabilities, methods });
    checkFeatures(features);
    return features;
}

/** Define a driver once for preview, the packaged host, and contract tests. */
export function defineDriver<Config extends DriverConfig | RemoteConfig = DriverConfig>(definition: DriverDefinition<Config>) {
    const declared = driverFeatures(definition.features);

    async function open(config: Config, signal = new AbortController().signal, network?: DriverNetwork) {
        signal.throwIfAborted();
        const driver = await definition.open(config, signal, network);
        try {
            signal.throwIfAborted();
            const features = driver.capabilities ? commonFeatures(declared, featureSet.parse(await driver.capabilities())) : declared;
            checkFeatures(features, driver);
            signal.throwIfAborted();
            return managedConnection(driver, features);
        } catch (error) {
            await driver.close?.();
            throw error;
        }
    }

    async function test(config: Config, signal = new AbortController().signal, network?: DriverNetwork) {
        signal.throwIfAborted();
        if (definition.test) await definition.test(config, signal, network);
        else await (await open(config, signal, network)).close();
        signal.throwIfAborted();
    }
    return { hello: () => ({ protocolVersion: DRIVER_PROTOCOL_VERSION, ...featureSet.parse(declared) }), open, test } satisfies AppDriver<Config>;
}

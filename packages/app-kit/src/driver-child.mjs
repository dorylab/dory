import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { build } from 'esbuild';
import { authorizeCall, commonFeatures, DRIVER_PROTOCOL_VERSION, featureSet, MAX_MESSAGE } from '@getdory/app-protocol';

const [entry, directory] = process.argv.slice(2);
const active = new Map();
let connection, grant, loading;

async function load(driver) {
    const require = createRequire(import.meta.url);
    let api;
    if (entry.endsWith('.ts')) {
        const tmp = await mkdtemp(join(dirname(entry), '.dory-dev-'));
        try {
            const outfile = join(tmp, 'index.cjs');
            await build({ entryPoints: [entry], outfile, bundle: true, packages: 'external', platform: 'node', format: 'cjs', logLevel: 'silent' });
            api = require(outfile);
        } finally {
            await rm(tmp, { recursive: true, force: true });
        }
    } else {
        api = require(entry);
    }
    if (['hello', 'open', 'test'].some(method => typeof api[method] !== 'function')) throw Error('DRIVER_INCOMPATIBLE');
    const { protocolVersion, ...features } = await api.hello();
    if (protocolVersion !== DRIVER_PROTOCOL_VERSION) throw Error('DRIVER_INCOMPATIBLE');
    return { api, features: commonFeatures(driver, featureSet.parse(features)) };
}

async function shutdown() {
    for (const controller of active.values()) controller.abort();
    const previous = connection;
    connection = undefined;
    grant = undefined;
    await previous?.close();
}
async function execute({ requestId, sessionId, driver, method, params, protocolVersion, development, context }) {
    if (protocolVersion !== DRIVER_PROTOCOL_VERSION) throw Error('DRIVER_INCOMPATIBLE');
    if (method === 'cancel') return active.get(params.requestId)?.abort();
    if (method === 'close') return shutdown();
    if (method === 'open' && connection) await shutdown();
    const controller = new AbortController();
    active.set(requestId, controller);
    try {
        const { signal } = controller;
        const { api, features } = await (loading ??= load(driver));
        signal.throwIfAborted();
        if (method === 'hello') return { protocolVersion, ...features };
        if (method === 'capabilities') return grant ?? features;
        if (method === 'open' || method === 'test') {
            const config = driver.fields?.[0]?.kind !== 'directory' && driver.fields?.length ? { remote: {}, preview: true } : { directory: await realpath(directory) };
            if (config.directory && !(await stat(config.directory)).isDirectory()) throw Error('INVALID_DIRECTORY');
            await api.test(config, signal);
            signal.throwIfAborted();
            if (method === 'test') return;
            if (config.directory && development) {
                config.development = {
                    ...development,
                    setMode(mode) {
                        if (process.connected) process.send({ protocolVersion, sessionId, mode });
                    },
                };
            }
            const next = await api.open(config, signal);
            try {
                const actual = featureSet.parse(await next.capabilities());
                signal.throwIfAborted();
                if (connection) throw Error('APP_BUSY');
                connection = next;
                grant = commonFeatures(features, actual);
            } catch (error) {
                await next.close();
                throw error;
            }
            return grant;
        }
        if (!connection || !grant) throw Error('SESSION_CLOSED');
        const call = authorizeCall(grant, { method, params });
        const result = call.method === 'invoke' ? await connection.invoke(call.params, signal, context) : await connection[call.method](call.params, signal);
        signal.throwIfAborted();
        return result;
    } finally {
        active.delete(requestId);
    }
}
process.on('disconnect', async () => {
    try {
        await shutdown();
    } finally {
        process.exit();
    }
});
process.on('message', async request => {
    const { protocolVersion, requestId, sessionId } = request;
    const reply = { protocolVersion, requestId, sessionId };
    try {
        const result = await execute(request);
        if (Buffer.byteLength(JSON.stringify({ ...reply, result })) > MAX_MESSAGE) throw Error('RESPONSE_TOO_LARGE');
        if (process.connected) process.send({ ...reply, result });
    } catch (error) {
        if (!process.connected) return;
        const code = error?.name === 'AbortError' ? 'CANCELLED' : /^[A-Z_]{1,64}$/.test(error?.message) ? error.message : 'DRIVER_ERROR';
        // Driver exceptions can include connection strings and local paths. Return only the code.
        process.send({ ...reply, error: code });
    }
});

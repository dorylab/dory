import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { authorizeBackend, backendCallSchema, parseBackendContract, validateBackendValue, MAX_MESSAGE } from '@getdory/app-protocol';

const maxInput = 1024 * 1024;
const size = value => Buffer.byteLength(JSON.stringify(value) ?? '');
const requireOk = (ok, reason = 'FORBIDDEN') => {
    if (!ok) throw Error(reason);
};
let spawnWorker = () =>
    fork(fileURLToPath(new URL('./worker.mjs', import.meta.url)), [], {
        env: { LANG: 'en_US.UTF-8' },
        execArgv: [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
export function configureWorker(spawn) {
    spawnWorker = spawn;
}
const active = new Map();
const queue = [];
let running = 0;
function schedule() {
    while (queue.length && running < 12) {
        const index = queue.findIndex(job => (active.get(job.key) ?? 0) < 4);
        if (index < 0) return;
        const [job] = queue.splice(index, 1);
        running++;
        active.set(job.key, (active.get(job.key) ?? 0) + 1);
        job.start();
    }
}
function acquire(key, signal) {
    requireOk(queue.length < 64, 'APP_BUSY');
    return new Promise((resolve, reject) => {
        const cancel = () => {
            const i = queue.indexOf(job);
            if (i >= 0) queue.splice(i, 1);
            reject(Error('CANCELLED'));
        };
        const job = {
            key,
            start() {
                signal.removeEventListener('abort', cancel);
                resolve(() => {
                    running--;
                    const count = active.get(key) - 1;
                    if (count === 0) active.delete(key);
                    else active.set(key, count);
                    schedule();
                });
            },
        };
        if (signal.aborted) return cancel();
        signal.addEventListener('abort', cancel, { once: true });
        queue.push(job);
        schedule();
    });
}

function execute(payload, dispatch, signal, measure) {
    return new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const worker = spawnWorker();
        let settled = false;
        let idle;
        function finish(error, value) {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', abort);
            clearTimeout(idle);
            try {
                worker.kill('SIGKILL');
            } catch {}
            if (error) reject(error);
            else resolve(value);
        }
        const abort = () => finish(Error(signal.reason?.name === 'TimeoutError' ? 'BACKEND_TIMEOUT' : 'CANCELLED'));
        const arm = () => {
            clearTimeout(idle);
            idle = setTimeout(() => finish(Error('BACKEND_TIMEOUT')), 30000);
        };
        signal.addEventListener('abort', abort, { once: true });
        worker.once('exit', () => finish(Error('BACKEND_CRASHED')));
        worker.once('error', () => finish(Error('BACKEND_CRASHED')));
        const send = message => (worker.postMessage ? worker.postMessage(message) : worker.send(message));
        worker.on('message', async message => {
            if (settled) return;
            try {
                if (message.type === 'done') {
                    if (Number.isSafeInteger(message.memory)) measure?.(message.memory);
                    return finish(null, message.value);
                }
                if (message.type === 'failed') return finish(Error(message.code));
                requireOk(message.type === 'request', 'INVALID_REQUEST');
                arm();
                const value = await dispatch(message.method, message.args);
                if (!settled) send({ value });
            } catch (error) {
                finish(error);
            }
        });
        arm();
        try {
            send(payload);
        } catch (error) {
            finish(error);
        }
    });
}

export async function probeBackend(manifest, bundle) {
    if (!manifest.backend) return;
    requireOk(bundle && typeof bundle.code === 'string' && size(bundle.code) <= 8 * maxInput, 'INVALID_BACKEND');
    const contract = parseBackendContract(manifest.backend, bundle.contract);
    const signal = AbortSignal.timeout(8000);
    const release = await acquire('probe', signal);
    try {
        const ready = await execute(
            { code: bundle.code, methods: Object.keys(contract), timeout: 8000 },
            () => {
                throw Error('FORBIDDEN');
            },
            signal,
        );
        requireOk(ready === true, 'INVALID_BACKEND');
    } finally {
        release();
    }
}

const permissions = {
    'data.scan': 'data.scan',
    'data.query': 'data.read',
    'data.aggregate': 'data.aggregate',
    'catalog.describeTable': 'schema.read',
    'views.list': 'schema.read',
    'kv.get': 'kv.read',
    'kv.list': 'kv.read',
    'kv.set': 'kv.write',
    'kv.delete': 'kv.write',
    'config.get': 'config.read',
    'config.set': 'config.write',
    'http.request': 'http.request',
    'http.stream': 'http.request',
};
export async function runBackend(options) {
    const { manifest, bundle, operation, onEvent, connection, check } = options;
    const call = backendCallSchema.parse(options.call);
    const backend = manifest.backend;
    const spec = authorizeBackend(
        manifest,
        call.viewId ?? manifest.workspace.defaultView,
        options.features ?? manifest.driver ?? { capabilities: manifest.permissions, methods: [] },
        call.method,
    );
    // Structured clone (Electron) keeps optional undefined properties that JSON omits.
    // Validate exactly what the guest and the HTTP transport will receive.
    const json = JSON.stringify(call.input);
    requireOk(typeof json === 'string', 'INVALID_INPUT');
    requireOk(Buffer.byteLength(json) <= maxInput, 'MESSAGE_TOO_LARGE');
    call.input = JSON.parse(json);
    const contract = parseBackendContract(backend, bundle.contract);
    const procedure = contract[call.method];
    requireOk(!!procedure.chunk === call.stream && validateBackendValue(procedure.input, call.input), 'INVALID_INPUT');
    const timeout = call.stream ? 120000 : 30000;
    const controller = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(timeout), controller.signal, ...(options.signal ? [options.signal] : [])]);
    const release = await acquire(options.scope ?? manifest.id, signal);
    let output = 0,
        seq = 0,
        count = 0,
        iterator;
    async function dispatch(method, args) {
        await check?.();
        signal.throwIfAborted();
        if (method === '$progress' || method === '$chunk') {
            const type = method.slice(1);
            const value = args[0];
            const length = size(value);
            output += length;
            requireOk(length <= 65536 && output <= MAX_MESSAGE && seq < 8192, 'MESSAGE_TOO_LARGE');
            requireOk(procedure[type] && validateBackendValue(procedure[type], value), 'INVALID_OUTPUT');
            await onEvent?.({ type, value, seq: seq++ });
            return null;
        }
        if (method === 'http.next') {
            requireOk(iterator);
            return iterator.next();
        }
        requireOk(++count <= 32, 'BACKEND_OPERATION_LIMIT');
        if (method.startsWith('log.') && ['info', 'warn', 'error', 'debug'].includes(method.slice(4))) {
            if (size(args) <= 4096) options.log?.(method, args);
            return null;
        }
        if (method === 'driver.invoke') {
            requireOk(manifest.type === 'datasource' && spec.driverMethods?.includes(args[0]));
        } else {
            const capability =
                method === 'catalog.listTables' ? (manifest.type === 'datasource' ? 'catalog.list' : 'schema.read') : Object.hasOwn(permissions, method) && permissions[method];
            requireOk(capability && spec.permissions.includes(capability));
        }
        if (method.startsWith('http.')) {
            const [alias, op] = args;
            requireOk(spec.services?.includes(alias) && typeof op === 'string' && Object.hasOwn(backend.services[alias].operations, op));
            requireOk(method !== 'http.stream' || backend.services[alias].operations[op].stream);
            requireOk(spec.permissions.includes('data.export') || options.mock === true);
        }
        const result = await operation(method, args, signal);
        if (method === 'http.stream') {
            requireOk(!iterator, 'INVALID_REQUEST');
            iterator = result[Symbol.asyncIterator]?.() ?? result[Symbol.iterator]();
            return iterator.next();
        }
        return result;
    }
    try {
        await check?.();
        const metadata = {
            app: { id: manifest.id, name: manifest.name, version: manifest.version, locale: call.locale ?? 'en', type: manifest.type },
            connection: { id: connection.id, name: connection.name, driverId: connection.driverId },
        };
        const value = await execute({ code: bundle.code, methods: Object.keys(contract), metadata, call, timeout, measure: !!options.measure }, dispatch, signal, options.measure);
        signal.throwIfAborted();
        await check?.();
        requireOk(size(value) + output <= MAX_MESSAGE, 'MESSAGE_TOO_LARGE');
        requireOk(validateBackendValue(procedure.output, value), 'INVALID_OUTPUT');
        return value;
    } finally {
        controller.abort();
        if (iterator?.return)
            void Promise.resolve()
                .then(() => iterator.return())
                .catch(() => {});
        release();
    }
}

export function createDevelopmentStore() {
    const items = new Map();
    const store = async (method, [key, value, options]) => {
        const id = method.split('.')[0] + ':' + key;
        const now = Date.now();
        for (const [name, item] of items) if (item.expiry <= now) items.delete(name);
        const current = items.get(id) ?? { version: 0, value: null };
        if (method === 'kv.list') return [...items.keys()].filter(k => k.startsWith('kv:' + (key ?? ''))).map(k => k.slice(3));
        requireOk(typeof key === 'string' && key.length > 0 && key.length <= 256, 'INVALID_REQUEST');
        if (method === 'kv.get') return current.value;
        if (method === 'config.get') return current;
        if (method === 'kv.delete') {
            items.delete(id);
            return null;
        }
        requireOk(method === 'config.set' || method === 'kv.set');
        const shared = method === 'config.set';
        if (shared) requireOk(current.version === options?.expectedVersion, 'CONFLICT');
        const item = { value, version: current.version + 1, ...(!shared && options?.ttlMs ? { expiry: now + options.ttlMs } : {}) };
        const bytes = [...items].reduce((n, [k, v]) => (k !== id && k.startsWith(shared ? 'config:' : 'kv:') ? n + size(v) : n), 0);
        requireOk(size(value) <= 262144 && bytes + size(item) <= (shared ? 1 : 10) * maxInput, 'QUOTA_EXCEEDED');
        items.set(id, item);
        return shared ? item : null;
    };
    return Object.assign(store, { snapshot: () => Object.fromEntries(Array.from(items).filter(([, v]) => !v.expiry || v.expiry > Date.now())) });
}

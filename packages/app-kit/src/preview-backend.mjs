import { previewAi } from './preview-ai.mjs';
import { authorizeBackend, backendCallSchema, backendContext } from '@getdory/app-protocol';

function available(manifest, bundle, context) {
    const services = Object.fromEntries(Object.keys(manifest.backend.services ?? {}).map(alias => [alias, !!bundle.mocks?.[alias]]));
    return backendContext(manifest, context.viewId, context, services);
}

const codeFor = error => (/^[A-Z_]{2,64}$/.test(error?.message) ? error.message : 'BACKEND_EXECUTION');

// Browser preview always uses its own fixtures and ephemeral storage. Keep its
// sample connections, native driver and signing credentials out of the guest.
export function previewBackend(snapshot, handle, emit) {
    const active = new Map();
    const ai = previewAi();
    let store;
    function cancel(reset = false) {
        for (const request of active.values()) request.controller.abort(Error('CANCELLED'));
        ai.clear();
        if (reset) store = undefined;
    }

    async function execute({ requestId, params, viewId, locale }, res) {
        const { manifest, backend: bundle, revision } = snapshot();
        if (!manifest.backend || !bundle || typeof requestId !== 'string' || requestId.length > 80 || active.has(requestId)) throw Error('INVALID_REQUEST');
        if (active.size >= 4) throw Error('APP_BUSY');
        const call = backendCallSchema.parse({ ...params, viewId, locale });
        const controller = new AbortController();
        const { signal } = controller;
        const started = Date.now();
        const request = { controller };
        const close = () => controller.abort(Error('CANCELLED'));
        const check = () => {
            signal.throwIfAborted();
            if (snapshot().backend?.digest !== bundle.digest || res.destroyed) throw Error('CANCELLED');
        };
        res.once('close', close);
        active.set(requestId, request);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        const write = data => res.write(JSON.stringify(data) + '\n');
        const diagnostic = { requestId, revision, method: call.method, operations: [] };
        emit?.('backend-started', diagnostic);
        try {
            const context = await handle({ method: 'getContext', viewId, locale }, res);
            check();
            const policy = authorizeBackend(manifest, viewId, context, call.method);
            if (!context.backend?.methods.includes(call.method)) throw Error('SERVICE_UNAVAILABLE');
            const { runBackend, createDevelopmentStore } = await import('./execution.mjs');
            check();
            store ??= createDevelopmentStore();
            const operation = async (method, args, operationSignal) => {
                check();
                diagnostic.operations.push(method);
                if (method.startsWith('ai.')) {
                    return ai.run(viewId, method, args[0], async projection => {
                        const params = { method: 'readRerankFields', args: projection };
                        const result = await handle({ method: 'invoke', params, viewId, locale }, res, operationSignal);
                        check();
                        return result;
                    });
                }
                if (method.startsWith('kv.') || method.startsWith('config.')) return store(method, args);
                if (method.startsWith('http.')) {
                    const [alias, op] = args;
                    const mock = policy.services?.includes(alias) && bundle.mocks?.[alias]?.[op];
                    if (!mock || !Object.hasOwn(manifest.backend.services[alias].operations, op)) throw Error('SERVICE_UNAVAILABLE');
                    return method === 'http.stream' ? (mock.chunks ?? []) : mock.response;
                }
                if (method === 'log') return;
                const source = manifest.type === 'datasource';
                const methods = {
                    'views.list': ['listViews', {}],
                    'data.query': ['query', args[0]],
                    'data.aggregate': ['aggregate', args[0]],
                    'catalog.listTables': ['listTables', source ? {} : args[0]],
                    'catalog.describeTable': ['describeTable', source ? { table: args[0] } : args[0]],
                    'data.scan': ['scan', args[0]],
                    'driver.invoke': ['invoke', { method: args[0], args: args[1] }],
                };
                if (!Object.hasOwn(methods, method)) throw Error('FORBIDDEN');
                const [name, input] = methods[method];
                const result = await handle({ method: name, params: input, viewId, locale }, res, operationSignal);
                check();
                return result;
            };
            const onEvent = async event => {
                check();
                // Acknowledge only when the UI consumer has actually processed
                // this frame. HTTP socket buffering alone is not backpressure.
                const ack = Promise.withResolvers();
                const interrupted = () => ack.reject(signal.reason);
                signal.addEventListener('abort', interrupted, { once: true });
                const timer = setTimeout(close, 30000);
                request.ack = { seq: event.seq, resolve: ack.resolve };
                try {
                    write({ event });
                    await ack.promise;
                } finally {
                    signal.removeEventListener('abort', interrupted);
                    clearTimeout(timer);
                    request.ack = undefined;
                }
            };
            const result = await runBackend({
                manifest,
                bundle,
                call: { ...call, locale: context.locale },
                signal,
                onEvent,
                operation,
                check,
                measure(bytes) {
                    diagnostic.memoryBytes = bytes;
                },
                mock: true,
                features: context,
                connection: { id: context.connectionId, name: context.connectionName, driverId: context.driverId },
            });
            check();
            write({ result });
        } catch (error) {
            diagnostic.error = codeFor(signal.reason ?? error);
            if (!res.destroyed) write({ error: diagnostic.error });
        } finally {
            res.off('close', close);
            active.delete(requestId);
            res.end();
            emit?.('backend-call', { ...diagnostic, durationMs: Date.now() - started });
        }
    }

    return {
        execute,
        authorizeAi: ai.authorize,
        cancel,
        abort(requestId) {
            active.get(requestId)?.controller.abort(Error('CANCELLED'));
        },
        ack({ requestId, seq }) {
            const frame = active.get(requestId)?.ack;
            if (!frame || frame.seq !== seq) throw Error('INVALID_REQUEST');
            frame.resolve();
        },
        context(context) {
            const { manifest, backend } = snapshot();
            if (backend) context.backend = available(manifest, backend, context);
            return context;
        },
    };
}

import { authorizeBackend, backendCallSchema, validateBackendValue, MAX_MESSAGE } from '@getdory/app-protocol';
import { acquire } from '../scheduler/index.mjs';
import { verifyArtifact } from '../contracts/artifact.mjs';
import { createBroker } from '../capabilities/broker.mjs';
import { maxInput, requireOk, size } from '../limits.mjs';
import { executeRuntime } from './execute.mjs';

// Runtime selection comes exclusively from the host's closed registry. No
// project paths, executables or language identifiers reach this boundary.
export function createGateway(adapters) {
    const registry = new Map(adapters.map(adapter => [adapter.id + ':' + adapter.abiVersion, adapter]));
    const resolve = backend => {
        const runtime = registry.get(backend?.runtime + ':' + backend?.abiVersion);
        requireOk(runtime && runtime.id === backend.runtime && runtime.abiVersion === backend.abiVersion, 'UNSUPPORTED_BACKEND_RUNTIME');
        return runtime;
    };

    async function probeBackend(manifest, bundle) {
        if (!manifest.backend) return;
        const runtime = resolve(manifest.backend);
        const artifact = verifyArtifact(manifest.backend, bundle);
        const signal = AbortSignal.timeout(8000);
        const release = await acquire('probe', signal);
        try {
            await runtime.probe(artifact, signal);
        } finally {
            release();
        }
    }

    async function runBackend(options) {
        const { manifest, bundle, connection } = options;
        const call = backendCallSchema.parse(options.call);
        const runtime = resolve(manifest.backend);
        const authorize = () =>
            authorizeBackend(
                manifest,
                call.viewId ?? manifest.workspace.defaultView,
                options.features ?? manifest.driver ?? { capabilities: manifest.permissions, methods: [] },
                call.method,
            );
        const spec = authorize();
        // Structured clone keeps optional undefined values that JSON omits.
        // Validate exactly what the guest and the HTTP transport will receive.
        const json = JSON.stringify(call.input);
        requireOk(typeof json === 'string', 'INVALID_INPUT');
        requireOk(Buffer.byteLength(json) <= maxInput, 'MESSAGE_TOO_LARGE');
        call.input = JSON.parse(json);
        const artifact = verifyArtifact(manifest.backend, bundle);
        const procedure = artifact.contract.methods[call.method];
        requireOk(!!procedure.chunk === call.stream && validateBackendValue(procedure.input, call.input), 'INVALID_INPUT');

        const timeout = call.stream ? 120000 : 30000;
        const controller = new AbortController();
        const signal = AbortSignal.any([AbortSignal.timeout(timeout), controller.signal, ...(options.signal ? [options.signal] : [])]);
        const release = await acquire(options.scope ?? manifest.id, signal);
        const check = async () => {
            signal.throwIfAborted();
            await options.check?.();
            signal.throwIfAborted();
            authorize();
        };
        const broker = createBroker(options, spec, signal, check);
        let output = 0,
            seq = 0;
        const onEvent = async ({ type, value }) => {
            await check();
            const length = size(value);
            output += length;
            requireOk(length <= 65536 && output <= MAX_MESSAGE && seq < 8192, 'MESSAGE_TOO_LARGE');
            requireOk(procedure[type] && validateBackendValue(procedure[type], value), 'INVALID_OUTPUT');
            await options.onEvent?.({ type, value, seq: seq++ });
            await check();
        };
        const start = Date.now();
        let outcome = 'OK';
        try {
            await check();
            const metadata = {
                app: { id: manifest.id, name: manifest.name, version: manifest.version, locale: call.locale ?? 'en', type: manifest.type },
                connection: { id: connection.id, name: connection.name, driverId: connection.driverId },
            };
            const invocation = { artifact, metadata, call, timeout, measure: options.measure };
            const value = await executeRuntime(runtime, invocation, broker, signal, onEvent);
            await check();
            output += size(value);
            requireOk(output <= MAX_MESSAGE, 'MESSAGE_TOO_LARGE');
            requireOk(validateBackendValue(procedure.output, value), 'INVALID_OUTPUT');
            return value;
        } catch (error) {
            outcome = /^[A-Z_]{2,64}$/.test(error.message) ? error.message : 'BACKEND_EXECUTION';
            throw error;
        } finally {
            controller.abort();
            broker.dispose();
            release();
            options.audit?.({ method: call.method, runtime: runtime.id, durationMs: Date.now() - start, bytes: output, outcome });
        }
    }
    return { probeBackend, runBackend };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { createDevelopmentStore, runBackend } from '../src/index.mjs';
import { sealArtifact } from '../src/contracts/artifact.mjs';
import { createGateway } from '../src/gateway/index.mjs';

// A self-contained binary fixture. The app supplies a sequence of opcodes,
// not JS callbacks, a TS project or Zod metadata. This adapter is never
// imported from the production entry point or registered in the JS registry.
const fixture = {
    id: 'fixture',
    abiVersion: 7,
    async probe(artifact) {
        assert.equal(artifact.files.get(artifact.entry)[0], 0xff);
    },
    async *execute({ artifact, call }, host, signal) {
        let value = call.input;
        for (const instruction of artifact.files.get(artifact.entry).subarray(1)) {
            signal.throwIfAborted();
            if (instruction === 0) yield { type: 'result', value };
            if (instruction === 1) yield { type: 'progress', value: 0.5 };
            if (instruction === 2) yield { type: 'chunk', value };
            if (instruction === 3) await host.call('kv.set', ['item', value]);
            if (instruction === 4) value = await host.call('kv.get', ['item']);
            if (instruction === 5) yield { type: 'error', code: 'TEST_FAILURE' };
            if (instruction === 6) await host.call('data.query', [{}]);
        }
    },
};
const manifest = {
    schemaVersion: 2,
    apiVersion: 1,
    id: 'test.probe',
    name: 'Probe',
    version: '0.1.0',
    type: 'connection',
    permissions: ['data.read'],
    workspace: { defaultView: 'data' },
    backend: { runtime: 'fixture', abiVersion: 7, entry: 'artifact.bin', methods: { run: { views: ['data'], permissions: ['kv.write', 'kv.read'] } } },
};
const gateway = createGateway([fixture]);
function options(...instructions) {
    const stream = instructions.includes(2);
    const integer = { type: 'integer' };
    const contract = { contractVersion: 1, methods: { run: { input: integer, output: integer, ...(stream ? { chunk: integer } : {}) } } };
    const files = new Map([['artifact.bin', Uint8Array.of(255, ...instructions)]]);
    return {
        manifest,
        connection: { id: 'test', name: 'sample', driverId: 'duckdb' },
        call: { method: 'run', input: 12, stream },
        bundle: sealArtifact(manifest.backend, files, contract),
        operation: createDevelopmentStore(),
    };
}

test('same gateway applies storage, sequencing, permissions, validation and audit to a binary artifact', async () => {
    const config = options(3, 1, 2, 4, 0);
    await gateway.probeBackend(config.manifest, config.bundle);
    const audit = [],
        frames = [];
    assert.equal(await gateway.runBackend({ ...config, audit: event => audit.push(event), onEvent: async event => frames.push(event) }), 12);
    assert.deepEqual(frames, [
        { type: 'progress', value: 0.5, seq: 0 },
        { type: 'chunk', value: 12, seq: 1 },
    ]);
    assert.equal(audit[0].outcome, 'OK');
    assert.equal(audit[0].bytes, 7);
    assert.equal(await gateway.runBackend({ ...options(4, 0), operation: config.operation }), 12);
    await assert.rejects(gateway.runBackend(options(4, 0)), /INVALID_OUTPUT/);
    await assert.rejects(gateway.runBackend({ ...config, call: { ...config.call, input: '12' } }), /INVALID_INPUT/);
    await assert.rejects(gateway.runBackend({ ...config, call: { ...config.call, viewId: 'denied' } }), /FORBIDDEN/);
    await assert.rejects(gateway.runBackend({ ...options(6), audit: event => audit.push(event) }), /FORBIDDEN/);
    assert.equal(audit.at(-1).outcome, 'FORBIDDEN');
    await assert.rejects(gateway.runBackend(options(5)), /TEST_FAILURE/);
    await assert.rejects(runBackend(config), /UNSUPPORTED_BACKEND_RUNTIME/);
});

test('the fifth concurrent binary call waits for an available slot and can be cancelled', async () => {
    const controller = new AbortController();
    const ready = Promise.withResolvers(),
        release = Promise.withResolvers();
    let count = 0;
    const config = {
        ...options(2, 0),
        onEvent: async () => {
            if (++count === 4) ready.resolve();
            await release.promise;
        },
    };
    const running = Array.from({ length: 4 }, () => gateway.runBackend(config));
    await ready.promise;
    const queued = gateway.runBackend({ ...config, signal: controller.signal });
    controller.abort();
    await assert.rejects(queued, /CANCELLED/);
    assert.equal(count, 4);
    release.resolve();
    assert.deepEqual(await Promise.all(running), [12, 12, 12, 12]);
});

test('revocation while awaiting a chunk acknowledgement prevents a subsequent write', async () => {
    let active = true;
    const config = options(2, 3, 0);
    await assert.rejects(
        gateway.runBackend({
            ...config,
            check: async () => {
                if (!active) throw Error('SESSION_CLOSED');
            },
            onEvent: async () => {
                active = false;
            },
        }),
        /SESSION_CLOSED/,
    );
    assert.deepEqual(config.operation.snapshot(), {});
});

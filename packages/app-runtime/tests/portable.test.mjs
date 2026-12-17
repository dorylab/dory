import assert from 'node:assert/strict';
import test from 'node:test';
import { executeRuntime } from '../src/gateway/execute.mjs';

// Test-only bytecode interpreter. No user code or language-specific SDK.
const fixture = {
    id: 'fixture',
    abiVersion: 1,
    async *execute({ artifact }, host, signal) {
        for (const opcode of artifact.files.get(artifact.entry)) {
            signal.throwIfAborted();
            const value = await host.call('kv.get', ['count']);
            if (opcode === 0) yield { type: 'result', value };
            if (opcode === 1) yield { type: 'progress', value };
            if (opcode === 2) yield { type: 'chunk', value };
            if (opcode === 255) yield { type: 'error', code: 'TEST_ERROR' };
        }
    },
};
const invocation = (...bytes) => ({ artifact: { entry: 'binary', files: new Map([['binary', Uint8Array.from(bytes)]]) } });

test('binary fixture shares one-shot, progress, streaming and error dispatch', async () => {
    const host = { call: async () => 42 };
    const signal = new AbortController().signal;
    const events = [];
    const run = (...ops) => executeRuntime(fixture, invocation(...ops), host, signal, event => events.push(event));
    assert.equal(await run(0), 42);
    assert.equal(await run(1, 2, 0), 42);
    assert.deepEqual(events, [
        { type: 'progress', value: 42 },
        { type: 'chunk', value: 42 },
    ]);
    await assert.rejects(run(255), /TEST_ERROR/);
    await assert.rejects(run(), /INVALID_OUTPUT/);
});

test('blocked consumer receives no extra frames after cancellation', async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers();
    let count = 0;
    const running = executeRuntime(fixture, invocation(2, 2, 0), { call: async () => ++count }, controller.signal, () => {
        started.resolve();
        return new Promise(() => {});
    });
    await started.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(count, 1);
    controller.abort();
    await assert.rejects(running, /CANCELLED/);
    assert.equal(count, 1);
});

test('broker validates AI scope before dispatch and bounds public replies', async () => {
    const { createBroker } = await import('../src/capabilities/broker.mjs');
    const granted = { permissions: ['ai.models.read', 'ai.embed', 'ai.rerank', 'data.export'], driverMethods: ['readRerankFields'] };
    const scope = { table: 'test', version: 1, modelId: 'public-model', revision: 'rev', text: 'query' };
    const embed = { ...scope, column: 'vector' };
    const rerank = { ...scope, fields: ['title'], rowIds: ['0', '1'] };
    const signal = new AbortController().signal;
    const call = (method, input, result, spec = granted) =>
        createBroker(
            {
                manifest: { backend: {} },
                operation: async (name, args, cancellation) => {
                    assert.equal(name, method);
                    assert.equal(cancellation, signal);
                    assert.deepEqual(args, [input]);
                    return result;
                },
            },
            spec,
            signal,
            () => {},
        ).call(method, [input]);
    const model = { id: 'public-model', name: 'words', provider: 'preview', model: 'words', purpose: 'embedding', revision: 'rev', isDefault: true };
    assert.deepEqual(await call('ai.listModels', {}, [model]), [model]);
    await assert.rejects(call('ai.listModels', {}, [{ ...model, apiKey: 'forbidden' }]), /INVALID_OUTPUT/);
    assert.deepEqual(await call('ai.embed', embed, [1, 0]), [1, 0]);
    await assert.rejects(call('ai.embed', embed, [Infinity]), /INVALID_OUTPUT/);
    await assert.rejects(call('ai.embed', embed, [], { permissions: ['ai.embed'] }), /FORBIDDEN/);
    await assert.rejects(call('ai.embed', { ...embed, headers: {} }, [1]), /INVALID_REQUEST/);
    const ranked = [
        { index: 1, score: 1 },
        { index: 0, score: 0 },
    ];
    assert.deepEqual(await call('ai.rerank', rerank, ranked), ranked);
    await assert.rejects(call('ai.rerank', rerank, ranked, { ...granted, driverMethods: [] }), /FORBIDDEN/);
    await assert.rejects(call('ai.rerank', { ...rerank, documents: ['x'] }, ranked), /INVALID_REQUEST/);
    await assert.rejects(call('ai.rerank', rerank, [ranked[0], ranked[0]]), /INVALID_OUTPUT/);
    await assert.rejects(call('ai.rerank', rerank, [ranked[0], { index: 2, score: 1 }]), /INVALID_OUTPUT/);
});

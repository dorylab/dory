import assert from 'node:assert/strict';
import test from 'node:test';
import { createArtifact, serializeArtifact, deserializeArtifact, maxBundle, maxContract, probeBackend } from '../src/index.mjs';

const manifest = {
    schemaVersion: 2,
    apiVersion: 1,
    backend: {
        runtime: 'javascript',
        abiVersion: 1,
        entry: 'backend/index.js',
        contract: 'backend/contract.json',
        methods: { read: { views: ['box'], permissions: [] } },
        services: { example: { operations: { show: { method: 'GET', path: '/' } } } },
    },
};
const contract = { contractVersion: 1, methods: { read: { input: { type: 'integer' }, output: { type: 'integer' } } } };
const code = 'globalThis.__doryBackend={default:{handlers:{read:()=>2}}}';
const build = (input = contract, mock = 'ok') => createArtifact(manifest, code, input, { example: { show: { response: mock } } });

test('fingerprint is stable across JSON key order and sensitive to bytes, mocks and contract', async () => {
    const artifact = build(),
        wire = serializeArtifact(artifact);
    assert.equal(deserializeArtifact(manifest, JSON.parse(JSON.stringify(wire))).digest, artifact.digest);
    assert.equal(build({ methods: contract.methods, contractVersion: 1 }).digest, artifact.digest);
    assert.notEqual(build(contract, 'changed').digest, artifact.digest);
    assert.notEqual(build({ contractVersion: 1, methods: { read: { ...contract.methods.read, input: { type: 'string' } } } }).digest, artifact.digest);
    assert.notEqual(createArtifact(manifest, code + ' ', contract, artifact.mocks).digest, artifact.digest);
    await probeBackend(manifest, artifact);
    artifact.files.get(artifact.entry)[0] = 32;
    await assert.rejects(probeBackend(manifest, artifact), /INVALID_BACKEND/);
});

test('rejects stale, corrupt, oversized, additional and undeclared artifacts', () => {
    const good = serializeArtifact(build());
    for (const patch of [
        { abiVersion: 2 },
        { runtime: 'node' },
        { entry: 'worker.js' },
        { files: { ...good.files, 'other.js': 'aA==' } },
        { digest: '0'.repeat(64) },
        { mocks: { secret: {} } },
        { mocks: {} },
        { contract: contract.methods },
        { files: { 'backend/index.js': good.files[good.entry] + ' ' } },
    ])
        assert.throws(() => deserializeArtifact(manifest, { ...good, ...patch }), /INVALID_BACKEND/);
    assert.throws(() => deserializeArtifact(manifest, { code, contract }), /INVALID_BACKEND/);
    assert.throws(() => createArtifact(manifest, 'é'.repeat(maxBundle / 2 + 1), contract), /INVALID_BACKEND/);
    assert.throws(() => createArtifact(manifest, Buffer.from([0xff]), contract), /INVALID_BACKEND/);
    assert.throws(
        () => createArtifact(manifest, code, { contractVersion: 1, methods: { read: { input: { const: 'x'.repeat(maxContract) }, output: {} } } }),
        /INVALID_BACKEND_CONTRACT/,
    );
    assert.throws(() => createArtifact({ ...manifest, backend: { ...manifest.backend, abiVersion: 2 } }, code, contract), /UNSUPPORTED_BACKEND_RUNTIME/);
    assert.equal(createArtifact(manifest, 'é'.repeat(maxBundle / 2), contract).files.get(good.entry).byteLength, maxBundle);
});

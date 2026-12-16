import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { parseBackendContract } from '@getdory/app-protocol';
import { maxBundle, maxContract, requireOk, size } from '../limits.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const valid = ok => requireOk(ok, 'INVALID_BACKEND');
function canonical(value, depth = 0) {
    valid(depth <= 64);
    if (Array.isArray(value)) return value.map(item => canonical(item, depth + 1));
    if (!record(value)) return value;
    return Object.fromEntries(
        Object.keys(value)
            .sort()
            .map(key => [key, canonical(value[key], depth + 1)]),
    );
}
export function contractDigest(contract) {
    return digest(JSON.stringify(canonical(contract)));
}

function validateMocks(services, mocks) {
    if (mocks === undefined) return;
    valid(record(mocks) && size(mocks) <= maxBundle);
    for (const [service, operations] of Object.entries(mocks)) {
        valid(record(operations) && Object.hasOwn(services ?? {}, service));
        for (const [op, mock] of Object.entries(operations)) {
            valid(Object.hasOwn(services[service].operations, op) && record(mock));
            valid(Object.keys(mock).every(key => key === 'chunks' || key === 'response'));
            valid(mock.chunks === undefined || (Array.isArray(mock.chunks) && mock.chunks.every(chunk => typeof chunk === 'string')));
        }
    }
    return JSON.parse(JSON.stringify(mocks));
}

// The digest covers actual bytes, the relative filenames, metadata, the
// normalized contract and mock services. File bytes never pass through JSON.
export function sealArtifact(backend, files, raw, mocks) {
    const { runtime, abiVersion, entry } = backend;
    valid(files instanceof Map && files.has(entry));
    const hashes = [];
    const snapshot = new Map();
    let bytes = 0;
    for (const [name, data] of files) {
        valid(typeof name === 'string' && data instanceof Uint8Array && data.length > 0);
        bytes += data.byteLength;
        valid(bytes <= maxBundle);
        const copied = Buffer.from(data);
        hashes.push([name, digest(copied)]);
        snapshot.set(name, copied);
    }
    const contract = parseBackendContract(backend, raw);
    requireOk(size(contract) <= maxContract, 'INVALID_BACKEND_CONTRACT');
    const meta = { runtime, abiVersion, entry, contract, mocks: validateMocks(backend.services, mocks) };
    const fingerprint = contractDigest({ ...meta, files: hashes.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) });
    return { ...meta, files: snapshot, digest: fingerprint };
}

export function verifyArtifact(backend, artifact) {
    valid(backend && artifact && ['runtime', 'abiVersion', 'entry'].every(key => artifact[key] === backend[key]));
    const verified = sealArtifact(backend, artifact.files, artifact.contract, artifact.mocks);
    valid(verified.digest === artifact.digest);
    return verified;
}

// Production accepts exactly this runtime, ABI and file layout. Additional
// adapters can use sealArtifact internally, but cannot register guest code.
export function createArtifact(manifest, code, contract, mocks) {
    valid(manifest.schemaVersion === 2 && manifest.apiVersion === 1);
    const backend = manifest.backend;
    requireOk(backend?.runtime === 'javascript' && backend.abiVersion === 1, 'UNSUPPORTED_BACKEND_RUNTIME');
    valid(backend.entry === 'backend/index.js' && backend.contract === 'backend/contract.json');
    valid(typeof code === 'string' || code instanceof Uint8Array);
    const data = typeof code === 'string' ? Buffer.from(code) : code;
    valid(data.byteLength <= maxBundle && isUtf8(data));
    return sealArtifact(backend, new Map([[backend.entry, data]]), contract, mocks);
}

export function serializeArtifact(bundle) {
    const files = Object.fromEntries(Array.from(bundle.files, ([name, data]) => [name, Buffer.from(data).toString('base64')]));
    return { ...bundle, files };
}

export function deserializeArtifact(manifest, wire) {
    valid(record(wire) && record(wire.files) && Object.keys(wire.files).length === 1);
    valid(Object.keys(wire).every(key => ['runtime', 'abiVersion', 'entry', 'files', 'contract', 'digest', 'mocks'].includes(key)));
    valid(manifest.backend && ['runtime', 'abiVersion', 'entry'].every(key => wire[key] === manifest.backend[key]));
    const encoded = wire.files[wire.entry];
    valid(typeof encoded === 'string' && encoded.length <= Math.ceil(maxBundle / 3) * 4);
    const bytes = Buffer.from(encoded, 'base64');
    valid(bytes.toString('base64') === encoded);
    const artifact = createArtifact(manifest, bytes, wire.contract, wire.mocks);
    valid(artifact.digest === wire.digest);
    return artifact;
}

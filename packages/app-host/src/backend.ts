import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Manifest } from '@getdory/app-protocol';
import { createArtifact, maxBundle, maxContract, probeBackend, type BackendArtifact } from '@dory/app-runtime';
export { dataOperation, readRerankDocuments } from './backend-data.js';
export { configureWorker, contractDigest, createDevelopmentStore, deserializeArtifact, runBackend, probeBackend, type BackendArtifact, type Operation } from '@dory/app-runtime';

export async function loadBundle(root: string, manifest: Manifest): Promise<BackendArtifact> {
    if (!manifest.backend) throw Error('FORBIDDEN');
    const read = async (name: string, limit: number) => {
        const file = join(root, name);
        const info = await lstat(file);
        if (!info.isFile() || info.size > limit) throw Error('INVALID_BACKEND');
        const bytes = await readFile(file);
        if (bytes.byteLength > limit) throw Error('INVALID_BACKEND');
        return bytes;
    };
    const code = await read(manifest.backend.entry, maxBundle);
    const contract = new TextDecoder('utf-8', { fatal: true }).decode(await read(manifest.backend.contract, maxContract));
    return createArtifact(manifest, code, JSON.parse(contract));
}

export async function backendHealth(root: string, manifest: Manifest) {
    if (manifest.backend) await probeBackend(manifest, await loadBundle(root, manifest));
}

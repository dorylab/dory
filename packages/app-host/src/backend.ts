import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Manifest } from '@getdory/app-protocol';
export { dataOperation } from './backend-data.js';
import { probeBackend, type Bundle } from '../../app-kit/src/runtime/index.mjs';
export * from '../../app-kit/src/runtime/index.mjs';

export async function loadBundle(root: string, manifest: Manifest): Promise<Bundle> {
    if (!manifest.backend) throw Error('FORBIDDEN');
    const read = async (name: string, limit: number) => {
        const file = join(root, name);
        if ((await stat(file)).size > limit) throw Error('INVALID_BACKEND');
        return readFile(file, 'utf8');
    };
    const code = await read(manifest.backend.entry, 8 * 1024 * 1024);
    return { code, contract: JSON.parse(await read(manifest.backend.contract, 1024 * 1024)) };
}
export async function backendHealth(root: string, manifest: Manifest) {
    if (manifest.backend) await probeBackend(manifest, await loadBundle(root, manifest));
}

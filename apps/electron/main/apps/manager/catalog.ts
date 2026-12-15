import { createHash, createPublicKey, verify } from 'node:crypto';
import { open } from 'node:fs/promises';
import { catalogSchema, HOST_API, type CatalogEntry } from '@dory/app-protocol';

export type Trust = { url: string; publicKey: string };
export type FetchAsset = (url: string, signal: AbortSignal) => Promise<Response>;
export type CatalogProof = { data: string; signature: string };

export function decodeCatalog(proof: CatalogProof, trust: Trust) {
    const key = createPublicKey(trust.publicKey);
    const raw = Buffer.from(proof.data, 'base64');
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, raw, key, Buffer.from(proof.signature, 'base64'))) throw new Error('VERIFICATION_FAILED');
    return catalogSchema.parse(JSON.parse(raw.toString('utf8')));
}

export function compatible(entry: CatalogEntry) {
    return process.platform === 'darwin' && process.arch === 'arm64' && entry.platform === process.platform && entry.arch === process.arch && entry.hostApi === HOST_API;
}
export function pickEntries(entries: CatalogEntry[]) {
    const picked = new Map<string, CatalogEntry>();
    for (const entry of entries) if (!picked.has(entry.id) || compatible(entry)) picked.set(entry.id, entry);
    return Array.from(picked.values());
}

async function bytes(fetchAsset: FetchAsset, url: string, limit: number) {
    const response = await fetchAsset(url, AbortSignal.timeout(15000));
    if (!response.ok || !response.body) throw new Error('CATALOG_UNAVAILABLE');
    const result: Buffer[] = [];
    let total = 0;
    const reader = response.body.getReader();
    for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value.byteLength;
        if (total > limit) {
            await reader.cancel();
            throw new Error('VERIFICATION_FAILED');
        }
        result.push(Buffer.from(chunk.value));
    }
    return Buffer.concat(result);
}
export async function readCatalog(fetchAsset: FetchAsset, trust: Trust) {
    if (!trust.publicKey || new URL(trust.url).protocol !== 'https:') throw new Error('CATALOG_UNAVAILABLE');
    const [raw, signature] = await Promise.all([bytes(fetchAsset, trust.url, 2 * 1024 * 1024), bytes(fetchAsset, trust.url + '.sig', 256)]).catch(() => {
        throw new Error('CATALOG_UNAVAILABLE');
    });
    const proof = { data: raw.toString('base64'), signature: signature.toString('ascii').trim() };
    try {
        return { proof, catalog: decodeCatalog(proof, trust) };
    } catch {
        throw new Error('VERIFICATION_FAILED');
    }
}

export async function download(fetchAsset: FetchAsset, entry: CatalogEntry, file: string, signal: AbortSignal, onProgress: (n: number) => void) {
    const response = await fetchAsset(entry.url, signal);
    if (!response.ok || !response.body) throw new Error('CATALOG_UNAVAILABLE');
    const handle = await open(file, 'wx', 0o600);
    const hash = createHash('sha256');
    let size = 0,
        last = 0;
    const reader = response.body.getReader();
    try {
        while (true) {
            signal.throwIfAborted();
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > entry.size) throw new Error('VERIFICATION_FAILED');
            hash.update(chunk.value);
            await handle.writeFile(chunk.value);
            if (Date.now() - last > 150 || size === entry.size) {
                last = Date.now();
                onProgress(size);
            }
        }
        if (size !== entry.size || hash.digest('hex') !== entry.sha256) throw new Error('VERIFICATION_FAILED');
    } finally {
        await reader.cancel().catch(() => {});
        await handle.close();
    }
}

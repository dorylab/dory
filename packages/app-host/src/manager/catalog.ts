import { createHash, createPublicKey, verify } from 'node:crypto';
import { open } from 'node:fs/promises';
import {
    catalogMediaSchema,
    catalogSchema,
    supportsBackend,
    supportsHostVersion,
    supportsApiVersion,
    MAX_MESSAGE,
    type CatalogEntry,
    type CatalogMedia,
} from '@getdory/app-protocol';
import { iconDataUrl } from './icon.js';

export type Trust = { url: string; publicKey: string };
export type FetchAsset = (url: string, signal: AbortSignal) => Promise<Response>;
export type CatalogProof = { data: string; signature: string };

function verifiedDocument(proof: CatalogProof, trust: Trust): unknown {
    const key = createPublicKey(trust.publicKey);
    const raw = Buffer.from(proof.data, 'base64');
    if (key.asymmetricKeyType !== 'ed25519' || !verify(null, raw, key, Buffer.from(proof.signature, 'base64'))) throw new Error('VERIFICATION_FAILED');
    return JSON.parse(raw.toString('utf8'));
}

export function decodeCatalog(proof: CatalogProof, trust: Trust) {
    return catalogSchema.parse(verifiedDocument(proof, trust));
}

// Only existing installations may use a proof from before the official key rotation.
// Network responses, catalog caches and custom trust roots never take this path.
const officialKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA35nAzb/nb5xpq/P/IUTkFRpZfZY3P7kQKooEOlhZGcE=
-----END PUBLIC KEY-----`;
const legacyKey = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAI7bE40woXis7K7mjeRUhm0btv5pSuR9x2rR/NcIFmKs=
-----END PUBLIC KEY-----`;
const officialUrl = 'https://github.com/dorylab/dory-apps/releases/latest/download/catalog-v6.json';
const officialChannels = [officialUrl, officialUrl.replace('v6.json', 'v5.json'), officialUrl.replace('v6.json', 'v4.json')];
const defaultUrl = 'https://github.com/dorylab/dory-apps/releases/latest/download/catalog-v3.json';

export function serverCatalogTrust({ url, publicKey }: Trust, macDev: boolean): Trust {
    // An explicit channel or key always takes precedence, including private catalogs.
    if (macDev && !url && !publicKey) return { url: officialUrl, publicKey: officialKey };
    return { url: url || defaultUrl, publicKey };
}

export function decodeInstalledCatalog(proof: CatalogProof, trust: Trust) {
    try {
        return decodeCatalog(proof, trust);
    } catch (error) {
        if (trust.publicKey.trim() !== officialKey || !officialChannels.includes(trust.url)) throw error;
        const previous = decodeCatalog(proof, { ...trust, publicKey: legacyKey });
        if (previous.revision > 5) throw error;
        return previous;
    }
}

export type Target = 'desktop' | 'server';
function matchesPlatform(entry: CatalogEntry) {
    return entry.platform === process.platform && entry.arch === process.arch;
}
export function compatible(entry: CatalogEntry, target: Target = 'desktop') {
    const supported =
        target === 'desktop' ? process.platform === 'darwin' && process.arch === 'arm64' : process.platform === 'linux' && (process.arch === 'x64' || process.arch === 'arm64');
    return (
        supported &&
        matchesPlatform(entry) &&
        supportsHostVersion(entry.minHostVersion) &&
        (entry.apiVersion !== 2 || (entry.type === 'datasource' && !entry.backend)) &&
        supportsApiVersion(entry.apiVersion) &&
        supportsBackend(entry.backend)
    );
}
export function pickEntries(entries: CatalogEntry[], target?: Target) {
    const picked = new Map<string, CatalogEntry>();
    for (const entry of entries) {
        const current = picked.get(entry.id);
        if (!current) {
            picked.set(entry.id, entry);
            continue;
        }
        if (!compatible(entry, target)) {
            // When no build can be installed, let App Center explain the failure for this platform.
            if (!matchesPlatform(current) && matchesPlatform(entry)) picked.set(entry.id, entry);
            continue;
        }
        const newer = compareVersions(entry.version, current.version);
        if (!compatible(current, target) || newer > 0 || (newer === 0 && entry.apiVersion > current.apiVersion)) picked.set(entry.id, entry);
    }
    return Array.from(picked.values());
}

class MissingCatalog extends Error {
    constructor() {
        super('CATALOG_UNAVAILABLE');
    }
}

async function bytes(fetchAsset: FetchAsset, url: string, limit: number, signal: AbortSignal) {
    const response = await fetchAsset(url, signal);
    if (response.status === 404) {
        await response.body?.cancel();
        throw new MissingCatalog();
    }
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
async function readProof(fetchAsset: FetchAsset, url: string, limit: number, parent?: AbortSignal): Promise<CatalogProof> {
    if (new URL(url).protocol !== 'https:') throw new Error('CATALOG_UNAVAILABLE');
    const timeout = AbortSignal.timeout(15000);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    const [raw, signature] = await Promise.allSettled([bytes(fetchAsset, url, limit, signal), bytes(fetchAsset, url + '.sig', 256, signal)]);
    if (raw.status === 'rejected') throw raw.reason instanceof MissingCatalog ? raw.reason : new Error('CATALOG_UNAVAILABLE');
    if (signature.status === 'rejected') throw new Error('CATALOG_UNAVAILABLE');
    return { data: raw.value.toString('base64'), signature: signature.value.toString('ascii').trim() };
}

export async function readCatalog(fetchAsset: FetchAsset, trust: Trust, signal?: AbortSignal) {
    if (!trust.publicKey) throw new Error('CATALOG_UNAVAILABLE');
    const limit = 2 * 1024 * 1024;
    let url = trust.url;
    const proof = await readProof(fetchAsset, url, limit, signal).catch(error => {
        // Until the reviewed public channel is published, existing apps remain installable.
        if (url !== defaultUrl || !(error instanceof MissingCatalog)) throw error;
        url = new URL('catalog-v2.json', url).href;
        return readProof(fetchAsset, url, limit, signal);
    });
    try {
        return { proof, catalog: decodeCatalog(proof, trust), url };
    } catch {
        throw new Error('VERIFICATION_FAILED');
    }
}

// Optional, independently signed display assets. Never include them in the install proof.
export async function readCatalogMedia(fetchAsset: FetchAsset, trust: Trust, catalog: ReturnType<typeof decodeCatalog>, target?: Target): Promise<CatalogMedia[]> {
    return decodeMedia(await readMediaProof(fetchAsset, trust.url), trust, catalog, target);
}

export async function readMediaProof(fetchAsset: FetchAsset, source: string) {
    const catalogUrl = new URL(source);
    const channel = /\/catalog-(v[23456])\.json$/.exec(catalogUrl.pathname)?.[1];
    const mediaFile = channel ? 'catalog-media-' + channel + '.json' : 'catalog-media.json';
    const url = new URL(mediaFile, catalogUrl).href;
    return readProof(fetchAsset, url, MAX_MESSAGE);
}

export function decodeMedia(proof: CatalogProof, trust: Trust, catalog: ReturnType<typeof decodeCatalog>, target?: Target) {
    const media = catalogMediaSchema.parse(verifiedDocument(proof, trust));
    if (media.revision !== catalog.revision) throw new Error('VERIFICATION_FAILED');
    const entries = new Map(pickEntries(catalog.apps, target).map(entry => [entry.id, entry.sha256]));
    return media.apps.filter(item => entries.get(item.id) === item.sha256).map(item => ({ ...item, icon: item.icon ? iconDataUrl(Buffer.from(item.icon, 'base64')) : undefined }));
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

export function compareVersions(a: string, b: string) {
    const aa = a.split('.').map(Number),
        bb = b.split('.').map(Number);
    return aa[0] - bb[0] || aa[1] - bb[1] || aa[2] - bb[2];
}

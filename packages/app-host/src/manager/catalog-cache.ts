import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { get } from 'node:https';
import { BlockList } from 'node:net';
import path from 'node:path';
import type { CatalogProof, Trust } from './catalog.js';

const maxImage = 8 * 1024 * 1024;
const maxCache = 100 * 1024 * 1024;
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

async function save(file: string, data: Buffer | string) {
    const tmp = file + '.' + randomUUID() + '.tmp';
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    try {
        await writeFile(tmp, data, { flag: 'wx', mode: 0o600 });
        await rename(tmp, file);
    } finally {
        await rm(tmp, { force: true }).catch(() => {});
    }
}

// Resolve each hop once and pin the connection to a public IPv4 address.
// Never forward the renderer's cookies, authorization or referrer.
const blocked = new BlockList();
for (const cidr of [
    '0.0.0.0/8',
    '10.0.0.0/8',
    '100.64.0.0/10',
    '127.0.0.0/8',
    '169.254.0.0/16',
    '172.16.0.0/12',
    '192.0.0.0/24',
    '192.0.2.0/24',
    '192.88.99.0/24',
    '192.168.0.0/16',
    '198.18.0.0/15',
    '198.51.100.0/24',
    '203.0.113.0/24',
    '224.0.0.0/3',
]) {
    const [base, bits] = cidr.split('/');
    blocked.addSubnet(base, Number(bits));
}
async function fetchImage(source: string): Promise<Buffer> {
    let url = new URL(source);
    const signal = AbortSignal.timeout(15000);
    for (let hop = 0; hop < 6; hop++) {
        if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hostname.includes(':')) break;
        const { address } = await lookup(url.hostname, { family: 4 });
        if (blocked.check(address)) break;
        signal.throwIfAborted();
        const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
            get(url, { signal, agent: false, family: 4, lookup: (_host, _opts, done) => done(null, address, 4) }, resolve).on('error', reject);
        });
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (status !== 200) {
            response.destroy();
            if (!location || ![301, 302, 303, 307, 308].includes(status)) break;
            url = new URL(location, url);
            continue;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
            size += chunk.length;
            if (size > maxImage) throw new Error('VERIFICATION_FAILED');
            chunks.push(chunk);
        }
        return Buffer.concat(chunks);
    }
    throw new Error('CATALOG_UNAVAILABLE');
}

function dataUrl(data: Buffer) {
    const header = data.subarray(0, 12).toString('hex');
    const type = header.startsWith('89504e470d0a1a0a0000000d')
        ? 'png'
        : header.startsWith('ffd8ff') && data.readUInt16BE(data.length - 2) === 0xffd9
          ? 'jpeg'
          : header.startsWith('52494646') && header.endsWith('57454250')
            ? 'webp'
            : /^47494638(37|39)61/.test(header)
              ? 'gif'
              : null;
    if (!type || data.length > maxImage || data.length < 24) throw new Error('VERIFICATION_FAILED');
    return 'data:image/' + type + ';base64,' + data.toString('base64');
}

type CachedProof = { proof: CatalogProof; savedAt: number; url: string };
export class CatalogCache {
    private readonly directory: string;
    private readonly images: string;
    private readonly pending = new Map<string, Promise<string>>();
    private eviction = Promise.resolve();
    constructor(
        root: string,
        trust: Trust,
        private readonly download: (source: string, limit: number) => Promise<Buffer> = fetchImage,
    ) {
        this.directory = path.join(root, 'catalog-cache', hash(JSON.stringify([trust.url, trust.publicKey])));
        this.images = path.join(root, 'catalog-cache', 'screenshots');
    }
    async read<T>(name: 'catalog' | 'media', decode: (record: CachedProof) => T) {
        const file = path.join(this.directory, name + '.json');
        try {
            if ((await stat(file)).size > 6 * 1024 * 1024) throw new Error();
            const record: CachedProof = JSON.parse(await readFile(file, 'utf8'));
            if (!Number.isSafeInteger(record.savedAt) || record.savedAt < 0) throw new Error();
            return decode(record);
        } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') await rm(file, { force: true }).catch(() => {});
            return undefined;
        }
    }
    write(name: 'catalog' | 'media', record: CachedProof) {
        return save(path.join(this.directory, name + '.json'), JSON.stringify(record)).catch(() => {});
    }
    screenshot(key: string, url: string) {
        const file = path.join(this.images, hash(key));
        const pending = this.pending.get(file);
        if (pending) return pending;
        const load = this.load(file, url).finally(() => this.pending.delete(file));
        this.pending.set(file, load);
        return load;
    }
    private async load(file: string, url: string) {
        try {
            if ((await stat(file)).size > maxImage + 64) throw new Error();
            const bytes = await readFile(file);
            const body = bytes.subarray(64);
            if (hash(body) !== bytes.toString('ascii', 0, 64)) throw new Error();
            const result = dataUrl(body);
            const now = new Date();
            await utimes(file, now, now).catch(() => {});
            return result;
        } catch {
            await rm(file, { force: true }).catch(() => {});
        }
        const body = await this.download(url, maxImage);
        const result = dataUrl(body);
        await save(file, Buffer.concat([Buffer.from(hash(body)), body])).catch(() => {});
        this.eviction = this.eviction.then(() => this.trim()).catch(() => {});
        await this.eviction;
        return result;
    }
    private async trim() {
        const files = (await readdir(this.images)).filter(name => /^[a-f0-9]{64}$/.test(name));
        const entries = await Promise.all(
            files.map(async name => {
                const file = path.join(this.images, name);
                const info = await stat(file).catch(() => undefined);
                return { file, size: info?.size ?? 0, used: info?.mtimeMs ?? 0 };
            }),
        );
        let size = entries.reduce((total, entry) => total + entry.size, 0);
        for (const entry of entries.sort((a, b) => a.used - b.used)) {
            if (size <= maxCache) break;
            await rm(entry.file, { force: true });
            size -= entry.size;
        }
    }
}

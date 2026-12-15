import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { crc32 } from 'node:zlib';
import { create } from 'tar';

const MiB = 1024 * 1024;

// Match the App Center's static PNG requirements before a third party sends a package for review.
export function validateIcon(data) {
    const error = Error('assets/icon.png must be a static PNG no larger than 256 × 256 and 32 KiB.');
    if (data.length < 33 || data.length > 32768 || data.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452') throw error;
    for (const dimension of [data.readUInt32BE(16), data.readUInt32BE(20)]) if (!dimension || dimension > 256) throw error;
    let pixels = false;
    for (let offset = 8; offset + 12 <= data.length; ) {
        const length = data.readUInt32BE(offset);
        const end = offset + 8 + length;
        if (end + 4 > data.length || crc32(data.subarray(offset + 4, end)) !== data.readUInt32BE(end)) throw error;
        const type = data.toString('ascii', offset + 4, offset + 8);
        if (type === 'acTL' || (type === 'IHDR' && offset !== 8)) throw error;
        if (type === 'IDAT' && length) pixels = true;
        if (type === 'IEND') {
            if (pixels && !length && end + 4 === data.length) return;
            throw error;
        }
        offset = end + 4;
    }
    throw error;
}

async function digest(file, name) {
    const hash = createHash('sha256');
    let tail = '';
    for await (const bytes of createReadStream(file)) {
        hash.update(bytes);
        if (name && /\.(?:m?[jt]s|cjs|html|css|json|txt)$/i.test(name)) {
            const text = tail + bytes.toString('utf8');
            if (/-----BEGIN [\w ]*PRIVATE KEY-----|@vite\/client|dory-refresh\.js|__doryRefresh\./.test(text)) throw Error('Private key or development runtime in ' + name);
            tail = text.slice(-128);
        }
    }
    return hash.digest('hex');
}

// The host authenticates both the compressed archive and the canonical digest of all extracted files.
export async function archive(root, file) {
    const entries = [];
    const seen = new Set();
    const hash = createHash('sha256');
    let total = 0;
    for (const name of (await readdir(root, { recursive: true })).map(path => path.split(sep).join('/')).sort()) {
        const normalized = name.normalize('NFC').toLowerCase();
        const parts = normalized.split('/');
        if (parts.some(part => part.startsWith('.')) || name.endsWith('.map')) continue;
        if (
            seen.has(normalized) ||
            name.length > 1024 ||
            parts.length > 48 ||
            /[\\:\x00-\x1f]/.test(name) ||
            parts.some(part => part.endsWith('.asar')) ||
            !['frontend', 'driver', 'assets', 'dory.manifest.json'].includes(parts[0]) ||
            /\.(?:pem|pfx|p12|key)$/i.test(name)
        ) {
            throw Error('Invalid or sensitive archive entry: ' + name);
        }
        seen.add(normalized);
        if (seen.size > 25000) throw Error('Package exceeds 25,000 entries.');
        const source = join(root, name);
        const info = await lstat(source);
        if (!info.isDirectory()) {
            if (!info.isFile() || info.nlink !== 1) throw Error('Unexpected link or non-regular file: ' + name);
            total += info.size;
            if (info.size > 384 * MiB || total > 640 * MiB) throw Error('App Center expanded size limit exceeded at ' + name);
            hash.update(JSON.stringify([name, await digest(source, name)]) + '\n');
        }
        entries.push(name);
    }
    await create({ file, cwd: root, gzip: true, portable: true, noMtime: true, strict: true, noDirRecurse: true }, entries);
    const { size } = await lstat(file);
    if (size > 256 * MiB) throw Error('Compressed package exceeds 256 MiB.');
    return { size, sha256: await digest(file), contentSha256: hash.digest('hex') };
}

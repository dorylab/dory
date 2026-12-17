import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { x } from 'tar';
import { isConnectionDriverType } from '@dory/drivers/core/driver-types';
import { isDeepStrictEqual } from 'node:util';
import { parseBackendContract, manifestSchema, validBuildPath, type CatalogEntry, type Manifest } from '@getdory/app-protocol';
import { iconDataUrl, MAX_ICON_BYTES } from './icon.js';
import type { Target } from './catalog.js';

export function validateLocalPath(name: string) {
    if (!validBuildPath(name)) throw new Error('VERIFICATION_FAILED');
}

function checkNativeTarget(chunk: Buffer) {
    if (chunk.length < 20) throw new Error('INCOMPATIBLE');
    if (process.platform === 'linux') {
        if (chunk.readUInt32BE() !== 0x7f454c46 || chunk.readUInt16LE(18) !== (process.arch === 'x64' ? 62 : 183)) throw new Error('INCOMPATIBLE');
        return;
    }
    const arm64 = 0x0100000c;
    if (chunk.readUInt32LE() === 0xfeedfacf && chunk.readUInt32LE(4) === arm64) return;
    // A universal Mach-O may also include an Intel slice.
    if (chunk.readUInt32BE() === 0xcafebabe) {
        for (let i = 0; i < chunk.readUInt32BE(4) && 12 + i * 20 <= chunk.length; i++) {
            if (chunk.readUInt32BE(8 + i * 20) === arm64) return;
        }
    }
    throw new Error('INCOMPATIBLE');
}

// The publisher signs both the compressed archive and the extracted files.
// Recompute the latter on recovery, enable and rollback before loading native code.
async function inspectPackage(root: string, local = false) {
    const icon: Buffer[] = [];
    let iconSize = 0;
    const digest = createHash('sha256');
    const paths: string[] = [];
    const seen = new Set<string>();
    let count = 0;
    let expanded = 0;
    async function walk(directory: string) {
        for (const item of await readdir(directory, { withFileTypes: true })) {
            if (++count > 25000 || item.name.toLowerCase().endsWith('.asar')) throw new Error('VERIFICATION_FAILED');
            const file = path.join(directory, item.name);
            if (local) {
                const normalized = path.relative(root, file).normalize('NFC').toLowerCase();
                if (seen.has(normalized) || normalized.length > 1024 || normalized.split('/').length > 48) throw new Error('VERIFICATION_FAILED');
                seen.add(normalized);
            }
            if (item.isDirectory()) await walk(file);
            else if (item.isFile()) paths.push(path.relative(root, file).split(path.sep).join('/'));
            else throw new Error('VERIFICATION_FAILED');
        }
    }
    if ((await realpath(root)) !== root) throw new Error('VERIFICATION_FAILED');
    await walk(root);
    for (const name of paths.sort()) {
        const file = path.join(root, name);
        const isIcon = name === 'assets/icon.png';
        if (local) validateLocalPath(name);
        if (local || isIcon) {
            const info = await lstat(file);
            if (info.nlink !== 1 || info.size > 384 * 1024 * 1024) throw new Error('VERIFICATION_FAILED');
        }
        let first = true;
        let tail = '';
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
            expanded += chunk.length;
            if (expanded > 640 * 1024 * 1024) throw new Error('VERIFICATION_FAILED');
            if (local && first && name.endsWith('.node')) checkNativeTarget(chunk);
            first = false;
            if (local && /\.(?:[cm]?js|html|css|json|txt)$/i.test(name)) {
                const text = tail + chunk.toString('utf8');
                if (/-----BEGIN [\w ]*PRIVATE KEY-----|@vite\/client|dory-refresh\.js|__doryRefresh\./.test(text)) throw new Error('VERIFICATION_FAILED');
                tail = text.slice(-128);
            }
            hash.update(chunk);
            // Keep only the bytes covered by the signed digest. Never reopen a path to serve an icon.
            if (isIcon) {
                iconSize += chunk.length;
                if (iconSize <= MAX_ICON_BYTES) icon.push(chunk);
            }
        }
        digest.update(JSON.stringify([name, hash.digest('hex')]) + '\n');
    }
    return { paths, digest: digest.digest('hex'), icon: iconSize && iconSize <= MAX_ICON_BYTES ? Buffer.concat(icon) : undefined };
}

export async function contentDigest(root: string) {
    return (await inspectPackage(root)).digest;
}

// Both arrays have already passed the duplicate checks in the signed schemas.
function sameSet(a: string[], b: string[]) {
    return a.length === b.length && a.every(value => b.includes(value));
}

async function readManifest(root: string) {
    const file = path.join(root, 'dory.manifest.json');
    const info = await lstat(file);
    if (!info.isFile() || info.size > 65536) throw new Error('VERIFICATION_FAILED');
    const data = await readFile(file);
    const manifest = manifestSchema.parse(JSON.parse(data.toString('utf8')));
    if (manifest.type === 'datasource' && isConnectionDriverType(manifest.driver.id.toLowerCase())) throw new Error('VERIFICATION_FAILED');
    return { manifest, manifestDigest: createHash('sha256').update(data).digest('hex') };
}

export async function verifyManifest(root: string, entry: CatalogEntry) {
    const { paths, digest, icon } = await inspectPackage(root);
    if (digest !== entry.contentSha256) throw new Error('VERIFICATION_FAILED');
    const { manifest, manifestDigest } = await readManifest(root);
    if (
        !isDeepStrictEqual(manifest.backend, entry.backend) ||
        manifest.id !== entry.id ||
        manifest.publisher !== entry.publisher ||
        manifest.name !== entry.name ||
        manifest.version !== entry.version ||
        manifest.minHostVersion !== entry.minHostVersion ||
        manifest.apiVersion !== entry.apiVersion
    )
        throw new Error('VERIFICATION_FAILED');
    if (manifest.type === 'datasource') {
        const { driver } = manifest;
        if (
            entry.type !== 'datasource' ||
            driver.id !== entry.driverId ||
            driver.name !== entry.driverName ||
            !sameSet(driver.capabilities, entry.capabilities) ||
            !sameSet(driver.methods, entry.methods)
        )
            throw new Error('VERIFICATION_FAILED');
    } else if (entry.type !== 'connection' || !sameSet(manifest.target.drivers, entry.target.drivers) || !sameSet(manifest.permissions, entry.permissions)) {
        throw new Error('VERIFICATION_FAILED');
    }
    await checkFiles(root, manifest, paths, entry);
    return { manifest, icon: icon && iconDataUrl(icon), manifestDigest };
}

// Local approval is scoped to the extracted bytes. It never substitutes for a catalog proof.
export async function verifyLocal(root: string, target: Target = 'desktop') {
    try {
        const { paths, digest, icon } = await inspectPackage(root, true);
        const { manifest, manifestDigest } = await readManifest(root);
        // Prevent a local app disguising its identity in the approval UI.
        JSON.stringify(manifest, (_key, value) => {
            if (typeof value === 'string' && /[\p{Cc}\p{Bidi_Control}]/u.test(value)) throw new Error('VERIFICATION_FAILED');
            return value;
        });
        if (!manifest.id.startsWith('local.')) throw new Error('LOCAL_ID_REQUIRED');
        if (manifest.type !== 'datasource' && paths.some(name => name.startsWith('driver/'))) throw new Error('VERIFICATION_FAILED');
        const platform = target === 'desktop' ? 'darwin' : 'linux';
        if (process.platform !== platform || (process.arch !== 'arm64' && !(target === 'server' && process.arch === 'x64'))) throw new Error('INCOMPATIBLE');
        if (paths.includes('assets/dory-target.json')) {
            const file = path.join(root, 'assets/dory-target.json');
            if ((await lstat(file)).size > 1024) throw new Error('VERIFICATION_FAILED');
            const meta = JSON.parse(await readFile(file, 'utf8'));
            if (meta.platform !== platform || meta.arch !== (manifest.type === 'datasource' ? process.arch : 'any')) throw new Error('INCOMPATIBLE');
        }
        await checkFiles(root, manifest, paths, null);
        return { manifest, icon: icon && iconDataUrl(icon), manifestDigest, contentSha256: digest };
    } catch (err) {
        if (err instanceof Error && ['LOCAL_ID_REQUIRED', 'INCOMPATIBLE'].includes(err.message)) throw err;
        throw new Error('VERIFICATION_FAILED');
    }
}

async function checkFiles(root: string, manifest: Manifest, paths: string[], entry: CatalogEntry | null) {
    const files = [manifest.ui.entry, ...manifest.workspace.views.flatMap(v => ('path' in v ? [v.path] : []))].map(page => path.join(manifest.ui.root, page, 'index.html'));
    const backendFiles = paths.filter(name => name.startsWith('backend/'));
    if (backendFiles.length !== (manifest.backend ? 2 : 0)) throw new Error('VERIFICATION_FAILED');
    if (manifest.backend) {
        const { entry: script, contract } = manifest.backend;
        if (![script, contract].every(name => backendFiles.includes(name))) throw new Error('VERIFICATION_FAILED');
        const bytes = await lstat(path.join(root, script));
        const file = path.join(root, contract);
        if (!bytes.size || bytes.size > 4 * 1024 * 1024 || (await lstat(file)).size > 1024 * 1024) throw new Error('VERIFICATION_FAILED');
        const data = await readFile(file);
        if (entry && createHash('sha256').update(data).digest('hex') !== entry.contractSha256) throw new Error('VERIFICATION_FAILED');
        parseBackendContract(manifest.backend, JSON.parse(data.toString('utf8')));
        files.push(script, contract);
    }
    if (manifest.type === 'datasource') files.push(manifest.driver.entry);
    for (const name of files) {
        const stat = await lstat(path.join(root, name));
        if (!stat.isFile() || !stat.size) throw new Error('VERIFICATION_FAILED');
        if (!entry && name.endsWith('.html')) {
            if (stat.size > 8 * 1024 * 1024) throw new Error('VERIFICATION_FAILED');
            const html = await readFile(path.join(root, name), 'utf8');
            // Validate the actual Vite asset base even for older builds without target metadata.
            const prefix = '/dory-app/' + manifest.id + '/' + manifest.version + '/';
            for (const [, src] of html.matchAll(/<(?:script|link)\b[^>]*\b(?:href|src)=["'](\/[^"']*)["']/gi)) {
                if (process.platform === 'linux' ? !src.startsWith(prefix) : src.startsWith('/dory-app/')) throw new Error('INCOMPATIBLE');
            }
        }
    }
}

// Only regular files and directories enter a fresh, private staging directory.
// The signed archive is hashed before any entry is expanded.
export async function extractArchive(file: string, root: string, signal: AbortSignal) {
    const names = new Set<string>();
    let expanded = 0;
    let rejected = false;
    await x({
        file,
        cwd: root,
        strict: true,
        preservePaths: false,
        noChmod: true,
        noMtime: true,
        filter: (name, item) => {
            const normalized = name.replace(/\/$/, '').normalize('NFC').toLowerCase();
            const segments = normalized.split('/');
            expanded += item.size;
            if (
                signal.aborted ||
                rejected ||
                !('type' in item) ||
                names.size >= 25000 ||
                names.has(normalized) ||
                !['File', 'Directory'].includes(item.type) ||
                !Number.isSafeInteger(item.size) ||
                item.size < 0 ||
                item.size > 384 * 1024 * 1024 ||
                expanded > 640 * 1024 * 1024 ||
                name.length > 1024 ||
                segments.length > 48 ||
                /[\\:\x00-\x1f]/.test(name) ||
                segments.some(part => part === '' || part === '.' || part === '..' || part.endsWith('.asar')) ||
                !['frontend', 'driver', 'assets', 'backend', 'dory.manifest.json'].includes(segments[0])
            ) {
                rejected = true;
                return false;
            }
            names.add(normalized);
            return true;
        },
    });
    if (rejected) throw new Error('VERIFICATION_FAILED');
}

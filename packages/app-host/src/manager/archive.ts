import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { x } from 'tar';
import { isConnectionDriverType } from '@dory/drivers/core/driver-types';
import { isDeepStrictEqual } from 'node:util';
import { parseBackendContract, manifestSchema, type CatalogEntry } from '@getdory/app-protocol';
import { iconDataUrl, MAX_ICON_BYTES } from './icon.js';

// The publisher signs both the compressed archive and the extracted files.
// Recompute the latter on recovery, enable and rollback before loading native code.
async function inspectPackage(root: string) {
    const icon: Buffer[] = [];
    let iconSize = 0;
    const digest = createHash('sha256');
    const paths: string[] = [];
    let count = 0;
    let expanded = 0;
    async function walk(directory: string) {
        for (const item of await readdir(directory, { withFileTypes: true })) {
            if (++count > 25000 || item.name.toLowerCase().endsWith('.asar')) throw new Error('VERIFICATION_FAILED');
            const file = path.join(directory, item.name);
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
        if (isIcon && (await lstat(file)).nlink !== 1) throw new Error('VERIFICATION_FAILED');
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
            expanded += chunk.length;
            if (expanded > 640 * 1024 * 1024) throw new Error('VERIFICATION_FAILED');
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

export async function verifyManifest(root: string, entry: CatalogEntry) {
    const { paths, digest, icon } = await inspectPackage(root);
    if (digest !== entry.contentSha256) throw new Error('VERIFICATION_FAILED');
    const file = path.join(root, 'dory.manifest.json');
    const info = await lstat(file);
    if (!info.isFile() || info.size > 65536) throw new Error('VERIFICATION_FAILED');
    const data = await readFile(file);
    const manifest = manifestSchema.parse(JSON.parse(data.toString('utf8')));
    if (
        !isDeepStrictEqual(manifest.backend, entry.backend) ||
        manifest.id !== entry.id ||
        manifest.publisher !== entry.publisher ||
        manifest.name !== entry.name ||
        manifest.version !== entry.version ||
        manifest.apiVersion !== entry.apiVersion
    )
        throw new Error('VERIFICATION_FAILED');
    if (manifest.type === 'datasource') {
        const { driver } = manifest;
        if (
            entry.type !== 'datasource' ||
            isConnectionDriverType(driver.id.toLowerCase()) ||
            driver.id !== entry.driverId ||
            driver.name !== entry.driverName ||
            !sameSet(driver.capabilities, entry.capabilities) ||
            !sameSet(driver.methods, entry.methods)
        )
            throw new Error('VERIFICATION_FAILED');
    } else if (entry.type !== 'connection' || !sameSet(manifest.target.drivers, entry.target.drivers) || !sameSet(manifest.permissions, entry.permissions)) {
        throw new Error('VERIFICATION_FAILED');
    }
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
        if (createHash('sha256').update(data).digest('hex') !== entry.contractSha256) throw new Error('VERIFICATION_FAILED');
        parseBackendContract(manifest.backend, JSON.parse(data.toString('utf8')));
        files.push(script, contract);
    }
    if (manifest.type === 'datasource') files.push(manifest.driver.entry);
    for (const name of files) {
        const stat = await lstat(path.join(root, name));
        if (!stat.isFile() || !stat.size) throw new Error('VERIFICATION_FAILED');
    }
    return { manifest, icon: icon && iconDataUrl(icon), manifestDigest: createHash('sha256').update(data).digest('hex') };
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

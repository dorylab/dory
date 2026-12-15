import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { x } from 'tar';
import { manifestSchema, type CatalogEntry } from '@dory/app-protocol';

export async function verifyManifest(root: string, entry: CatalogEntry) {
    const file = path.join(root, 'dory.manifest.json');
    const info = await lstat(file);
    if (!info.isFile() || info.size > 65536) throw new Error('VERIFICATION_FAILED');
    const data = await readFile(file);
    const manifest = manifestSchema.parse(JSON.parse(data.toString('utf8')));
    if (
        manifest.id !== entry.id ||
        manifest.publisher !== entry.publisher ||
        manifest.name !== entry.name ||
        manifest.version !== entry.version ||
        manifest.driver?.name !== entry.driverName ||
        manifest.hostApi !== entry.hostApi
    )
        throw new Error('VERIFICATION_FAILED');
    const files = [manifest.ui.entry, ...manifest.workspace.views.flatMap(v => ('path' in v ? [v.path] : []))].map(page => path.join(manifest.ui.root, page, 'index.html'));
    if (manifest.driver) files.push(manifest.driver.entry);
    for (const name of files) {
        const stat = await lstat(path.join(root, name));
        if (!stat.isFile() || !stat.size) throw new Error('VERIFICATION_FAILED');
    }
    return { manifest, manifestDigest: createHash('sha256').update(data).digest('hex') };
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
                !['frontend', 'driver', 'assets', 'dory.manifest.json'].includes(segments[0])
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

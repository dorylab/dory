import { validBuildPath, type LocalImportKind } from '@getdory/app-protocol';

export const MAX_BATCH_BYTES = 2 * 1024 * 1024;
export const MAX_BATCH_PARTS = 128;
const MiB = 1024 * 1024;

type UploadEntry = { path: string; file: File };

// A directory picker returns every file in the project. Never send source paths,
// the parent directory, local state, or project credentials to the server.
export function importFiles(kind: LocalImportKind, files: File[]): UploadEntry[] {
    if (kind === 'archive') {
        if (files.length !== 1 || !files[0].name.toLowerCase().endsWith('.doryapp') || !files[0].size) throw Error('VERIFICATION_FAILED');
        if (files[0].size > 256 * MiB) throw Error('MESSAGE_TOO_LARGE');
        return [{ path: 'package.doryapp', file: files[0] }];
    }

    const root = files[0]?.webkitRelativePath.split('/')[0];
    if (!root || files.some(file => !file.webkitRelativePath.startsWith(root + '/'))) throw Error('LOCAL_BUILD_REQUIRED');
    const paths = files.map(file => ({ path: file.webkitRelativePath.slice(root.length + 1), file }));
    const build = '.dory/build/';
    const fromProject = paths.some(entry => entry.path === build + 'dory.manifest.json');
    if (!fromProject && (paths.some(entry => entry.path === 'dory.config.json') || !paths.some(entry => entry.path.startsWith('frontend/out/')))) {
        throw Error('LOCAL_BUILD_REQUIRED');
    }
    const seen = new Set<string>();
    const entries: UploadEntry[] = [];
    let size = 0;
    for (const entry of paths) {
        if (fromProject && !entry.path.startsWith(build)) continue;
        const path = fromProject ? entry.path.slice(build.length) : entry.path;
        if (path.endsWith('.map') || path.split('/').some(part => /^\.[^.]/.test(part))) continue;
        const key = path.normalize('NFC').toLowerCase();
        if (!validBuildPath(path) || seen.has(key)) throw Error('VERIFICATION_FAILED');
        seen.add(key);
        size += entry.file.size;
        if (seen.size > 25000 || size > 640 * MiB || entry.file.size > 384 * MiB) throw Error('MESSAGE_TOO_LARGE');
        entries.push({ path, file: entry.file });
    }
    if (!entries.some(entry => entry.path === 'dory.manifest.json')) throw Error('LOCAL_BUILD_REQUIRED');
    return entries;
}

// One JSON line describes the binary slices that follow. Batch tiny native
// dependency files together, without buffering the package in memory.
export function* uploadBatches(token: string, entries: UploadEntry[]) {
    let parts: Array<{ path: string; offset: number; bytes: number }> = [];
    let blobs: Blob[] = [];
    let size = 0;
    const batch = () => ({ body: new Blob([JSON.stringify({ token, parts }) + '\n', ...blobs], { type: 'application/octet-stream' }), size });
    for (const { path, file } of entries) {
        let offset = 0;
        do {
            if (size === MAX_BATCH_BYTES || parts.length === MAX_BATCH_PARTS) {
                yield batch();
                parts = [];
                blobs = [];
                size = 0;
            }
            const bytes = Math.min(file.size - offset, MAX_BATCH_BYTES - size);
            parts.push({ path, offset, bytes });
            blobs.push(file.slice(offset, offset + bytes));
            offset += bytes;
            size += bytes;
        } while (offset < file.size);
    }
    if (parts.length) yield batch();
}

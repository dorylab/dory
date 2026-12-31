import { lstatSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { getRuntimeForServer } from '@dory/shared/runtime';
import type { LocalFileSourceDescriptor } from '@dory/shared/types/local-files';

function storageRoot() {
    return path.resolve(/* turbopackIgnore: true */ process.env.DORY_LOCAL_FILES_STORAGE_DIR?.trim() || 'localdata/local-files');
}

function pathId(id: string) {
    if (getRuntimeForServer() === 'desktop') return id.replace(/[^a-zA-Z0-9_-]/g, '_');
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid DuckDB workspace identifier.');
    return id;
}

// Only the deployment controls the root. No symlinks or hard-linked files
// beneath it, including when the final database has not been created yet.
function checkedPath(file: string) {
    const root = storageRoot();
    let current = root;
    for (const part of path.relative(root, file).split(path.sep)) {
        current = path.join(current, part);
        const stat = lstatSync(current, { throwIfNoEntry: false });
        if (!stat) break;
        if (current === file ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) throw new Error('Unsafe DuckDB storage path.');
    }
    return file;
}

export function getWorkspacePath(organizationId: string, connectionId: string) {
    const file = path.join(storageRoot(), pathId(organizationId), 'datasets', pathId(connectionId), 'workspace.duckdb');
    return getRuntimeForServer() === 'desktop' ? file : checkedPath(file);
}

export function uploadSnapshotPath(organizationId: string, connectionId: string, revision: string) {
    return checkedPath(path.join(storageRoot(), pathId(organizationId), 'datasets', pathId(connectionId), 'versions', pathId(revision), 'workspace.duckdb'));
}

export async function removeUploadVersion(organizationId: string, connectionId: string, revision: string) {
    try {
        const directory = path.dirname(uploadSnapshotPath(organizationId, connectionId, revision));
        await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    } catch {
        // Publication or deletion has already committed. A failure to reclaim
        // storage should not cause a retry of that operation.
        console.warn('Could not remove obsolete upload snapshot', connectionId, revision);
    }
}

function scopedFile(organizationId: string, folder: 'databases' | 'files', file: string) {
    const directory = path.join(storageRoot(), pathId(organizationId), folder);
    if (!path.isAbsolute(file) || !file.startsWith(directory + path.sep) || file !== path.resolve(file) || /[*?[\]]/.test(file) || file.includes('\0')) {
        throw new Error(`DuckDB requires an absolute file path under ${directory} without wildcards or traversal.`);
    }
    return checkedPath(file);
}

export function checkDuckDbPath(organizationId: string, file: string, workspaceId?: string, uploadRevision?: string) {
    if (getRuntimeForServer() === 'desktop') return;
    if (workspaceId && uploadRevision && file === uploadSnapshotPath(organizationId, workspaceId, uploadRevision)) return;
    if (workspaceId && file === getWorkspacePath(organizationId, workspaceId)) return;
    scopedFile(organizationId, 'databases', file);
    if (!/\.(duckdb|db)$/i.test(file)) throw new Error('DuckDB file name must use .duckdb or .db');
}

export function checkLocalFileSource(organizationId: string, source: LocalFileSourceDescriptor) {
    if (getRuntimeForServer() === 'desktop') return;
    if (source.backend !== 'serverPath') throw new Error('Expected a server file.');
    scopedFile(organizationId, 'files', source.filePath.trim());
}

export function duckDbCopyPath(organizationId: string, id: string) {
    return scopedFile(organizationId, 'databases', path.join(storageRoot(), pathId(organizationId), 'databases', pathId(id), 'workspace.duckdb'));
}

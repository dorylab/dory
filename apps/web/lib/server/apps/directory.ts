import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { storageProfiles } from '@dory/app-host/storage';
import type { StorageChoice } from '@getdory/app-protocol';

type Candidate = { handle: string; label: string; directory: string; profile?: StorageChoice; teamScoped?: boolean };

function overlaps(a: string, b: string) {
    return a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
}

// An administrator mounts a read-only data root. Handles refer to one physical
// child, never a relative path supplied by a browser. Replacement needs a grant.
export async function discoverDirectories(
    base = process.env.DORY_APP_DATA_ROOT,
    storage = process.env.DORY_APPS_STORAGE_DIR?.trim() || 'localdata/apps',
    teamScoped = false,
): Promise<Map<string, Candidate>> {
    const found = new Map<string, Candidate>();
    if (!teamScoped)
        for (const profile of storageProfiles()) found.set(profile.handle, { handle: profile.handle, label: profile.label, directory: 'store:' + profile.handle, profile });
    if (!base || !path.isAbsolute(base)) return found;
    const root = path.resolve(base);
    const managed = path.resolve(/* turbopackIgnore: true */ storage);
    if (root === path.parse(root).root || overlaps(root, managed)) return found;
    try {
        if ((await realpath(root)) !== root || overlaps(root, await realpath(/* turbopackIgnore: true */ managed).catch(() => managed))) return found;
        const physical = new Map<string, string>();
        for (const child of await readdir(root, { withFileTypes: true })) {
            if (!child.isDirectory() || child.name.startsWith('.') || /[\\/\p{Cc}]/u.test(child.name)) continue;
            const directory = path.join(root, child.name);
            const info = await lstat(directory, { bigint: true }).catch(() => null);
            if (!info?.isDirectory() || (await realpath(directory).catch(() => null)) !== directory) continue;
            // Two bind mounts can point to the same database despite both
            // passing realpath checks. Never offer either alias for assignment.
            const identity = [info.dev, info.ino, info.birthtimeNs].join(':');
            const previous = physical.get(identity);
            if (previous) {
                found.delete(previous);
                continue;
            }
            const handle = createHash('sha256')
                .update(JSON.stringify([directory, identity]))
                .digest('hex');
            physical.set(identity, handle);
            found.set(handle, { directory, handle, label: child.name.slice(0, 120), teamScoped });
        }
    } catch {
        // A missing mount must not break installation management.
        return new Map([...found].filter(([, v]) => v.profile));
    }
    return found;
}

// The hidden subtree is excluded from global discovery. Only the authenticated
// organization can see its own mounts, even before the first connection exists.
export async function teamDirectories(organizationId: string) {
    const mounted = await discoverDirectories();
    const root = process.env.DORY_APP_DATA_ROOT;
    if (!root || !path.isAbsolute(root) || path.resolve(root) === path.parse(root).root || !/^[a-zA-Z0-9_-]+$/.test(organizationId)) return mounted;
    const scoped = await discoverDirectories(path.join(root, '.teams', organizationId), undefined, true);
    for (const [handle, candidate] of scoped) mounted.set(handle, candidate);
    return mounted;
}

// Check nested entries before giving a native driver the root. Do not follow
// symlinks, named pipes or device files even when the top-level mount is valid.
async function checkTree(directory: string) {
    const stack = [directory];
    while (stack.length) {
        const current = stack.pop()!;
        if ((await realpath(current)) !== current) throw new Error('INVALID_DIRECTORY');
        for (const entry of await readdir(current, { withFileTypes: true })) {
            if (entry.isDirectory()) stack.push(path.join(current, entry.name));
            else if (!entry.isFile()) throw new Error('INVALID_DIRECTORY');
        }
    }
}

export async function resolveDirectory(handle: string, inspect: boolean, candidates?: Map<string, Candidate>) {
    const selected = (candidates ?? (await discoverDirectories())).get(handle);
    if (!selected) throw new Error('INVALID_DIRECTORY');
    if (inspect && !selected.profile) {
        try {
            await checkTree(selected.directory);
        } catch {
            throw new Error('INVALID_DIRECTORY');
        }
    }
    return selected.directory;
}

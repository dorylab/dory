import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDesktopAuthSnapshotPath, type DesktopAuthSnapshotOrganization } from './desktop-auth-snapshot';

function key(value: string) {
    return createHash('sha256').update(value).digest('hex');
}

// Install the first value atomically, even when two windows sign in together.
function claim(file: string, value: string) {
    const tmp = file + '.' + randomUUID();
    try {
        fs.writeFileSync(tmp, value, { mode: 0o600 });
        try {
            fs.linkSync(tmp, file);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        return fs.readFileSync(file, 'utf8');
    } finally {
        fs.rmSync(tmp, { force: true });
    }
}

export function getDeviceWorkspace(userId: string, name: string | null, legacy?: DesktopAuthSnapshotOrganization | null) {
    const snapshotPath = getDesktopAuthSnapshotPath();
    if (!snapshotPath) throw new Error('Desktop user data directory is unavailable.');
    const dir = path.join(path.dirname(snapshotPath), 'workspaces');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const userFile = path.join(dir, 'user-' + key(userId));
    if (fs.existsSync(userFile)) return JSON.parse(fs.readFileSync(userFile, 'utf8')) as DesktopAuthSnapshotOrganization;
    const privateId = 'desktop-' + userId;
    let workspace = { id: privateId, slug: privateId, name: name || privateId };
    if (legacy && claim(path.join(dir, 'owner-' + key(legacy.id)), userId) === userId) workspace = legacy;
    return JSON.parse(claim(userFile, JSON.stringify(workspace))) as DesktopAuthSnapshotOrganization;
}

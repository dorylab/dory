import { createHash } from 'node:crypto';
import { readFileSync, lstatSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import {
    appId,
    remoteCredentials,
    type RemoteCredentials,
    isStorageReference,
    objectLocation,
    storageCredentials,
    type DriverConfig,
    type Manifest,
    type StorageChoice,
} from '@getdory/app-protocol';

function read(file: string) {
    const stat = lstatSync(file);
    if (!isAbsolute(file) || !stat.isFile() || stat.size > 1048576 || (stat.mode & 0o077) !== 0) throw new Error('INVALID_DIRECTORY');
    return JSON.parse(readFileSync(file, 'utf8'));
}

// Public metadata and credentials live in different files. Replacing credentials
// in place takes effect on reconnect; changing the binding invalidates its grant.
function load(profileFile = process.env.DORY_APP_OBJECT_STORES_FILE) {
    const profiles = new Map<string, StorageChoice & { credentialsFile: string }>();
    if (!profileFile) return profiles;
    try {
        const source = read(profileFile);
        if (!Array.isArray(source) || source.length > 128) throw new Error();
        for (const profile of source) {
            const location = objectLocation.parse(profile.location);
            const application = appId.parse(profile.appId);
            const { label, credentialsFile } = profile;
            if (
                typeof label !== 'string' ||
                !label.trim() ||
                label.length > 100 ||
                /[\/\\\p{Cc}]/u.test(label) ||
                typeof credentialsFile !== 'string' ||
                !isAbsolute(credentialsFile)
            )
                throw new Error();
            const handle = createHash('sha256')
                .update(JSON.stringify(['object-storage', application, location, credentialsFile]))
                .digest('hex');
            profiles.set(handle, { handle, appId: application, label: (location.endpoint ? 'MinIO · ' : 'S3 · ') + label, location, credentialsFile });
        }
    } catch {
        return new Map<string, StorageChoice & { credentialsFile: string }>();
    }
    return profiles;
}
export function storageProfiles(file?: string): StorageChoice[] {
    return [...load(file).values()].map(({ handle, label, appId, location }) => ({ handle, label, appId, location }));
}
export function driverConfig(manifest: Manifest, directory: string | RemoteCredentials, file?: string): DriverConfig {
    if (typeof directory !== 'string') {
        if (manifest.type !== 'datasource' || manifest.driver.fields[0].kind !== 'remote') throw Error('DRIVER_INCOMPATIBLE');
        return { directory: '', remote: remoteCredentials.parse(directory) };
    }
    if (manifest.type === 'datasource' && manifest.driver.fields?.[0]?.kind === 'remote') throw Error('INVALID_REQUEST');
    if (!isStorageReference(directory)) return { directory };
    const profile = load(file).get(directory.slice(6));
    if (!profile || manifest.type !== 'datasource' || manifest.id !== profile.appId || !manifest.driver.methods.includes('objectStorage')) throw Error('INVALID_DIRECTORY');
    try {
        const credentials = storageCredentials.parse(read(profile.credentialsFile));
        return { directory: '', storage: { ...profile.location, ...credentials } };
    } catch {
        throw Error('INVALID_DIRECTORY');
    }
}

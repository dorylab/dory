import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { connectionTagColors } from '@dory/shared/types/connections';
import { sourceEnvironments } from '@dory/shared/types/source-scope';
import type { PluginConnection, RemoteLocation, ViewState } from '@getdory/app-protocol';

type Metadata = Pick<PluginConnection, 'environment' | 'tags'>;

function connectionMetadata(input: Metadata, previous?: Metadata): Metadata {
    const environment = input.environment === undefined ? previous?.environment : input.environment;
    const tags = input.tags === undefined ? previous?.tags : input.tags;
    if (environment != null && !sourceEnvironments.some(value => value === environment)) throw new Error('INVALID_REQUEST');
    if (tags != null && !connectionTagColors.some(value => value === tags)) throw new Error('INVALID_REQUEST');
    return { ...(environment != null && { environment }), ...(tags != null && { tags }) };
}

type RecordEntry = {
    userId: string;
    organizationId: string;
    connection: PluginConnection;
    configRef: string;
    remoteSecret?: string;
    views: Record<string, ViewState>;
};
type Store = { standaloneViews?: Record<string, ViewState>; remotes?: Record<string, string>; connections: RecordEntry[]; directories: Record<string, string> };
export function profileKey(id: string) {
    return createHash('sha256').update(id).digest('hex');
}

// Electron main is the sole writer. Neither paths nor local credentials go to cloud connection storage.
export class DesktopAppStore {
    private readonly file: string;
    constructor(
        private readonly root: string,
        private readonly userId: string,
        private readonly organizationId: string,
    ) {
        if (!userId || !organizationId) throw new Error('FORBIDDEN');
        const dir = path.join(root, 'connections', profileKey(userId));
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        this.file = path.join(dir, profileKey(organizationId) + '.json');
    }
    private read(): Store {
        if (!existsSync(this.file)) return { connections: [], directories: {} };
        const data = JSON.parse(readFileSync(this.file, 'utf8')) as Store;
        if (data.connections.some(c => c.userId !== this.userId || c.organizationId !== this.organizationId)) throw new Error('FORBIDDEN');
        return data;
    }
    private write(data: Store) {
        const tmp = this.file + '.' + randomUUID() + '.tmp';
        writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
        renameSync(tmp, this.file);
    }
    private find(data: Store, id: string) {
        const item = data.connections.find(item => item.connection.id === id);
        if (!item) throw new Error('CONNECTION_MISSING');
        return item;
    }
    list() {
        return this.read().connections.map(c => c.connection);
    }
    resolve(id: string) {
        const data = this.read();
        const item = this.find(data, id);
        const sealed = data.remotes?.[item.configRef];
        if (sealed) return { connection: item.connection, sealed };
        if (item.connection.remote && item.remoteSecret) return { connection: item.connection, directory: '', remoteSecret: item.remoteSecret };
        const directory = data.directories[item.configRef];
        if (typeof directory !== 'string' || (!path.isAbsolute(directory) && !/^store:[a-f0-9]{64}$/.test(directory))) throw new Error('INVALID_DIRECTORY');
        return { connection: item.connection, directory };
    }
    // Keep the original binding and any private credentials in the main process.
    updateMetadata(input: Pick<PluginConnection, 'id' | 'configVersion' | 'appId' | 'name' | 'environment' | 'tags'>) {
        const data = this.read();
        const item = this.find(data, input.id);
        if (item.connection.appId !== input.appId) throw new Error('FORBIDDEN');
        if (item.connection.configVersion !== input.configVersion) throw new Error('CONFLICT');
        const { environment, tags } = connectionMetadata(input, item.connection);
        item.connection = { ...item.connection, name: input.name.trim(), environment, tags, configVersion: input.configVersion + 1 };
        this.write(data);
        return item.connection;
    }
    save(
        input: Omit<PluginConnection, 'id' | 'configVersion'>,
        source: string | { sealed: string } | { location: RemoteLocation; encrypted: string },
        id?: string,
        expectedVersion?: number,
    ) {
        const data = this.read();
        if (typeof source === 'string' && ((!path.isAbsolute(source) && !/^store:[a-f0-9]{64}$/.test(source)) || source.includes('\0'))) throw new Error('INVALID_DIRECTORY');
        if (typeof source !== 'string' && (!source || ('sealed' in source ? !source.sealed || typeof source.sealed !== 'string' : !source.location || !source.encrypted)))
            throw new Error('INVALID_DIRECTORY');
        const item = id ? this.find(data, id) : undefined;
        if (item && (item.connection.appId !== input.appId || item.connection.driverId !== input.driverId)) throw new Error('FORBIDDEN');
        if (expectedVersion !== undefined && item?.connection.configVersion !== expectedVersion) throw new Error('CONFLICT');
        const { appId, appName, driverId, name } = input;
        const connection = {
            appId,
            appName,
            driverId,
            name,
            ...connectionMetadata(input, item?.connection),
            ...(typeof source !== 'string' && 'location' in source ? { remote: source.location } : {}),
            id: item?.connection.id ?? 'app_' + randomUUID(),
            configVersion: (item?.connection.configVersion ?? 0) + 1,
        };
        const configRef = item?.configRef ?? randomUUID();
        const remoteSecret = typeof source !== 'string' && 'location' in source ? source.encrypted : undefined;
        if (typeof source === 'string') data.directories[configRef] = source;
        else delete data.directories[configRef];
        if (typeof source !== 'string' && 'sealed' in source) (data.remotes ??= {})[configRef] = source.sealed;
        else if (data.remotes) delete data.remotes[configRef];
        if (item) {
            item.connection = connection;
            item.remoteSecret = remoteSecret;
            item.views = {};
        } else data.connections.push({ userId: this.userId, organizationId: this.organizationId, connection, configRef, remoteSecret, views: {} });
        this.write(data);
        return connection;
    }
    remove(id: string) {
        const data = this.read();
        const item = this.find(data, id);
        delete data.directories[item.configRef];
        if (data.remotes) delete data.remotes[item.configRef];
        data.connections = data.connections.filter(c => c !== item);
        this.write(data);
    }
    // Independent of the install tree and of user-created connections.
    standaloneDirectory(appId: string) {
        const directory = path.join(this.root, 'standalone', profileKey(this.userId), profileKey(this.organizationId), profileKey(appId));
        mkdirSync(directory, { recursive: true, mode: 0o700 });
        return directory;
    }
    standaloneState(appId: string, viewId: string, next?: ViewState) {
        const data = this.read();
        const key = JSON.stringify([appId, viewId]);
        if (next) {
            data.standaloneViews ??= {};
            data.standaloneViews[key] = next;
            this.write(data);
        }
        return data.standaloneViews?.[key] ?? {};
    }
    state(id: string, viewId: string, next?: ViewState) {
        const data = this.read();
        const { views } = this.find(data, id);
        if (next) {
            views['view:' + viewId] = next;
            this.write(data);
        }
        return views['view:' + viewId] ?? {};
    }
}

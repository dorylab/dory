// The Next server imports only this module. Native driver packages and the
// registry are owned exclusively by the local App Host.
export { dataOperation, readRerankDocuments } from '@dory/app-host/backend-data';
import { tunnel, type BackendTunnel } from '@dory/app-host/backend-wire';
import { connect, type Socket } from 'node:net';
import { deserialize, serialize } from 'node:v8';
import type {
    RemoteValues,
    AppAction,
    AppSession,
    AppSnapshot,
    CatalogEntry,
    CatalogMedia,
    DriverCall,
    LocalCandidate,
    LocalImportKind,
    PluginConnection,
} from '@getdory/app-protocol';

export type Scope = { userId: string; organizationId: string };
export type ImportActor = Scope & { loginId: string };
export type SessionFilter = Partial<Scope> & { connectionId?: string; appId?: string };
export type DriverTarget = { directory: string; remote?: never } | { remote: RemoteValues; directory?: never };
export type OpenRequest = Scope & DriverTarget & { connection: PluginConnection; fingerprint: string; sqlRead: boolean; page?: string };
export type ServerSession = AppSession & { fingerprint: string; page?: string };
export interface AppHost {
    backend?: BackendTunnel;
    list(actorId?: string): Promise<Omit<AppSnapshot, 'connections'>>;
    catalog(): Promise<CatalogEntry[]>;
    catalogMedia(): Promise<CatalogMedia[]>;
    manage(action: AppAction, appId: string, actorId: string, nativeApproved?: boolean): Promise<void>;
    startImport(kind: LocalImportKind, actor: ImportActor): Promise<string>;
    importChunk(token: string, path: string, offset: number, bytes: Uint8Array, actor: ImportActor): Promise<void>;
    prepareImport(token: string, actor: ImportActor): Promise<LocalCandidate>;
    approveImport(token: string, nativeApproved: boolean, actor: ImportActor): Promise<void>;
    cancelImport(token: string, actor: ImportActor): Promise<void>;
    setNativeTrust(enabled: boolean): Promise<void>;
    probe(actorId: string, token: string, success: boolean): Promise<void>;
    asset(appId: string, version: string, path: string, actorId?: string): Promise<{ path: string; type: string; staged: boolean } | null>;
    test(input: DriverTarget & { organizationId: string; appId: string }): Promise<void>;
    open(input: OpenRequest): Promise<AppSession>;
    session(scope: Scope, sessionId: string): Promise<ServerSession>;
    call(scope: Scope, sessionId: string, requestId: string, call: DriverCall): Promise<unknown>;
    cancel(scope: Scope, sessionId: string, requestId: string): Promise<void>;
    close(scope: Scope, sessionId: string): Promise<void>;
    revoke(filter: SessionFilter): Promise<void>;
}

// One request and one response per private Unix socket. Structured values
// (including typed arrays) stay intact until the HTTP boundary.
export function readMessage(socket: Socket): Promise<unknown> {
    const chunks: Buffer[] = [];
    let length = 0;
    return new Promise((resolve, reject) => {
        const failed = () => reject(new Error('APP_HOST_UNAVAILABLE'));
        socket.once('error', failed);
        socket.once('close', failed);
        socket.setTimeout(90000, () => socket.destroy());
        socket.on('data', (chunk: Buffer) => {
            length += chunk.length;
            // Catalog data and snapshots can be larger than one driver call.
            if (length > 16 * 1024 * 1024) socket.destroy();
            else chunks.push(chunk);
        });
        socket.once('end', () => {
            try {
                resolve(deserialize(Buffer.concat(chunks)));
            } catch {
                failed();
            }
        });
    });
}

export function connectHost(path: string, token: string): AppHost {
    function rpc<M extends Exclude<keyof AppHost, 'backend'>>(method: M) {
        return async (...args: Parameters<AppHost[M]>): Promise<Awaited<ReturnType<AppHost[M]>>> => {
            const payload = serialize({ token, method, args });
            const socket = connect({ path, allowHalfOpen: true });
            const response = readMessage(socket);
            socket.end(payload);
            const reply = (await response) as { error: string } | { result: Awaited<ReturnType<AppHost[M]>> };
            if ('error' in reply) throw new Error(reply.error);
            return reply.result;
        };
    }
    return {
        backend: tunnel(path + '.be', token),
        list: rpc('list'),
        catalog: rpc('catalog'),
        catalogMedia: rpc('catalogMedia'),
        manage: rpc('manage'),
        startImport: rpc('startImport'),
        importChunk: rpc('importChunk'),
        prepareImport: rpc('prepareImport'),
        approveImport: rpc('approveImport'),
        cancelImport: rpc('cancelImport'),
        setNativeTrust: rpc('setNativeTrust'),
        probe: rpc('probe'),
        asset: rpc('asset'),
        test: rpc('test'),
        open: rpc('open'),
        session: rpc('session'),
        call: rpc('call'),
        cancel: rpc('cancel'),
        close: rpc('close'),
        revoke: rpc('revoke'),
    };
}

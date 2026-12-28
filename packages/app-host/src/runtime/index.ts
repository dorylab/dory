import { studioChange, studioWriteCall, type StudioChange } from '@dory/drivers/studio';
import { driverConfig } from '../storage.js';
import { randomUUID } from 'node:crypto';
import {
    checkedRemoteConnection,
    remoteFieldsOf,
    type RemoteConnectionConfig,
    type RemoteCredentials,
    commonFeatures,
    featureSet,
    grantedDriverFeatures,
    manifestSchema,
    type DriverInvocationContext,
    type DriverCall,
    type Features,
    type Manifest,
} from '@getdory/app-protocol';
import { snapshotFeatures, querySnapshotSql } from './snapshot-sql.js';
export { snapshotFeatures, querySnapshotSql } from './snapshot-sql.js';

import { DriverHost, type LaunchDriver } from './host.js';
import { remoteSqlRequest } from './remote-sql.js';
export { remoteSqlRequest } from './remote-sql.js';
import { checkedCall } from './wire.js';

type Shared = { appId: string; host: DriverHost; refs: number };
type Session = { writable?: boolean; shared: Shared; lifetime: AbortController; features?: Features; requests: Map<string, AbortController> };

function config(manifest: Manifest, source: string | RemoteConnectionConfig | RemoteCredentials) {
    const fields = remoteFieldsOf(manifest);
    if (fields && typeof source !== 'string' && 'remote' in source) {
        const config = checkedRemoteConnection(manifest, source.remote, source.network);
        const endpoint = manifest.type === 'datasource' ? manifest.driver.httpEndpoint : undefined;
        return { ...config, ...(endpoint && { httpEndpoint: config.remote[endpoint] }) };
    }
    if (!fields && (typeof source === 'string' || !('remote' in source))) return driverConfig(manifest, source);
    throw Error('DRIVER_INCOMPATIBLE');
}

export class DriverRuntime {
    private readonly hosts = new Map<string, Shared>();
    private readonly sessions = new Map<string, Session>();

    constructor(
        private readonly onClosed: (sessionId: string, reason: string) => void,
        private readonly launch: LaunchDriver,
    ) {}

    private acquire(root: string, manifest: Manifest, scope: string, temporary = false) {
        const parsed = manifestSchema.safeParse(manifest);
        if (!parsed.success || parsed.data.type !== 'datasource') throw new Error('DRIVER_UNAVAILABLE');
        const { id, version, driver } = parsed.data;
        const key = temporary ? randomUUID() : JSON.stringify([scope, id, version, root]);
        const current = this.hosts.get(key);
        if (current) {
            current.refs++;
            return current;
        }
        const host = new DriverHost(root, driver, this.launch, reason => {
            this.hosts.delete(key);
            for (const [sessionId, session] of this.sessions) {
                if (session.shared.host !== host) continue;
                this.sessions.delete(sessionId);
                if (session.features) this.onClosed(sessionId, reason);
            }
        });
        const shared = { appId: id, host, refs: 1 };
        this.hosts.set(key, shared);
        return shared;
    }

    private async release(shared: Shared) {
        if (--shared.refs === 0) await shared.host.stop();
    }

    async health(root: string, manifest: Manifest): Promise<void> {
        if (manifest.type !== 'datasource') return;
        const shared = this.acquire(root, manifest, '', true);
        try {
            await shared.host.ready;
        } finally {
            await this.release(shared);
        }
    }

    async test(root: string, manifest: Manifest, source: string | RemoteConnectionConfig | RemoteCredentials, scope = ''): Promise<void> {
        const shared = this.acquire(root, manifest, scope);
        try {
            await shared.host.ready;
            await shared.host.send(randomUUID(), 'test', config(manifest, source));
        } finally {
            await this.release(shared);
        }
    }

    async open(
        root: string,
        manifest: Manifest,
        source: string | RemoteConnectionConfig | RemoteCredentials,
        sessionId: string,
        scope = '',
        sqlRead = false,
        sqlWrite = false,
    ): Promise<Features> {
        if (!sessionId || this.sessions.has(sessionId)) throw new Error('INVALID_REQUEST');
        const shared = this.acquire(root, manifest, scope);
        const session: Session = { shared, writable: sqlRead && sqlWrite, lifetime: new AbortController(), requests: new Map() };
        this.sessions.set(sessionId, session);
        try {
            const offered = await shared.host.ready;
            await shared.host.send(sessionId, 'open', config(manifest, source), session.lifetime.signal);
            const actual = featureSet.safeParse(await shared.host.send(sessionId, 'capabilities', {}, session.lifetime.signal));
            if (!actual.success) throw new Error('DRIVER_INCOMPATIBLE');
            if (this.sessions.get(sessionId) !== session) throw new Error('SESSION_CLOSED');
            session.features = snapshotFeatures(grantedDriverFeatures(commonFeatures(offered, actual.data), sqlRead, sqlWrite));
            return session.features;
        } catch (error) {
            if (this.sessions.get(sessionId) === session) {
                this.sessions.delete(sessionId);
                await this.release(shared);
            }
            throw error;
        }
    }

    // Only the trusted Work approval executor can submit this private command.
    // The write authorization travels in trusted context, never in renderer arguments.
    async approvedStudioChange(sessionId: string, requestId: string, input: StudioChange) {
        const session = this.sessions.get(sessionId);
        const change = studioChange.parse(input);
        if (!session?.writable || !session.features || session.shared.appId !== 'dory.' + change.driver + '-studio' || session.requests.has(requestId)) throw Error('FORBIDDEN');
        const result = await this.call(sessionId, requestId, studioWriteCall(change), { workWrite: true });
        if (!result || typeof result !== 'object' || !('affected' in result) || (result.affected !== 0 && result.affected !== 1)) throw Error('DRIVER_ERROR');
        return { affected: result.affected };
    }

    async call(sessionId: string, requestId: string, input: DriverCall, contextOrConsole?: DriverInvocationContext | boolean): Promise<unknown> {
        const nativeConsole = contextOrConsole === true;
        const context = typeof contextOrConsole === 'object' ? contextOrConsole : undefined;
        const session = this.sessions.get(sessionId);
        if (!session?.features) throw new Error('SESSION_CLOSED');
        if (!requestId || session.requests.has(requestId)) throw new Error('INVALID_REQUEST');
        const call = checkedCall(session.features, input, nativeConsole, context?.workWrite);
        const controller = new AbortController();
        session.requests.set(requestId, controller);
        try {
            const result =
                call.method === 'invoke' && call.params.method === 'querySnapshotSql'
                    ? await querySnapshotSql(
                          session.features,
                          call.params.args,
                          (args, signal) => session.shared.host.send(sessionId, 'invoke', { method: 'snapshotSqlPage', args }, signal),
                          controller.signal,
                      )
                    : await session.shared.host.send(
                          sessionId,
                          call.method,
                          call.method === 'executeSql' ? remoteSqlRequest(session.features, call.params) : call.params,
                          controller.signal,
                          context,
                      );
            if (this.sessions.get(sessionId) !== session) throw new Error('SESSION_CLOSED');
            return result;
        } finally {
            session.requests.delete(requestId);
        }
    }

    cancel(sessionId: string, requestId: string): void {
        this.sessions.get(sessionId)?.requests.get(requestId)?.abort();
    }

    async close(sessionId: string): Promise<void> {
        const session = this.sessions.get(sessionId);
        if (!session) return;
        this.sessions.delete(sessionId);
        session.lifetime.abort();
        for (const controller of session.requests.values()) controller.abort();
        try {
            await session.shared.host.ready;
            await session.shared.host.send(sessionId, 'close');
        } finally {
            await this.release(session.shared);
        }
    }

    async stop(appId?: string): Promise<void> {
        const targets = [...this.hosts.values()].filter(shared => !appId || shared.appId === appId);
        await Promise.all(targets.map(shared => shared.host.stop()));
    }
}

import { randomUUID } from 'node:crypto';
import { lanceInput, readLance, studioId } from '@dory/app-host/lance-agent';
import { pluginInfo, pluginRequest, runPluginCall } from '@dory/app-host/work-agent';
import type { DesktopAppStore } from '@dory/database/desktop-apps';
import type { DataSourceAppManifest, DriverCall, Manifest } from '@getdory/app-protocol';
import type { DriverRuntime } from './runtime/index.js';

type Entry = ReturnType<DesktopAppStore['resolve']>;
type AgentHost = {
    organizationId: string;
    sqlRead: boolean;
    sqlWrite: boolean;
    store: Pick<DesktopAppStore, 'list' | 'resolve'>;
    manager: { get(id: string): { manifest: Manifest; root: string } };
    drivers: Pick<DriverRuntime, 'open' | 'call' | 'cancel' | 'close'>;
    config: (entry: Entry, manifest: DataSourceAppManifest) => Parameters<DriverRuntime['open']>[2];
    reauthorize: () => Promise<void>;
};

// Keep Work leases separate from renderer sessions. Main alone resolves the
// saved target and credentials, even for a plugin with no custom workspace UI.
export async function runDesktopAgent(host: AgentHost, request: { plugin: unknown } | { lance: unknown }, signal: AbortSignal) {
    const { store, manager, drivers } = host;
    const plugin = 'plugin' in request ? pluginRequest.parse(request.plugin) : undefined;
    const lance = 'lance' in request ? lanceInput.parse(request.lance) : undefined;
    const canWrite = host.sqlRead && host.sqlWrite;
    const write = plugin?.operation === 'write';
    signal.throwIfAborted();
    if (write && !canWrite) throw Error('FORBIDDEN');
    if (plugin?.operation === 'list') {
        return store.list().flatMap(connection => {
            let manifest: Manifest;
            try {
                // get() rejects uninstalled, disabled, switching and untrusted apps.
                manifest = manager.get(connection.appId).manifest;
            } catch {
                return [];
            }
            if (manifest.type !== 'datasource' || manifest.driver.id !== connection.driverId) return [];
            return [pluginInfo(connection, manifest, canWrite)];
        });
    }
    if (lance?.operation === 'list_connections') {
        const connections = store.list().filter(c => c.appId === studioId && c.driverId === 'lancedb');
        const available = connections.length && manager.get(studioId);
        return { data: { connections: available ? connections.map(c => ({ connectionId: c.id, name: c.name })) : [] } };
    }
    const id = plugin?.connectionId ?? lance?.connectionId;
    if (!id) throw Error('FORBIDDEN');
    const entry = store.resolve(id);
    const { connection } = entry;
    const installed = manager.get(connection.appId);
    const { manifest } = installed;
    if (manifest.type !== 'datasource' || manifest.id !== connection.appId || manifest.driver.id !== connection.driverId) throw Error('FORBIDDEN');
    if (lance && (manifest.id !== studioId || manifest.driver.id !== 'lancedb' || !entry.directory)) throw Error('FORBIDDEN');
    const check = async () => {
        signal.throwIfAborted();
        await host.reauthorize();
        if (manager.get(connection.appId) !== installed || store.resolve(id).connection.configVersion !== connection.configVersion) throw Error('SESSION_CLOSED');
        signal.throwIfAborted();
    };
    const session = randomUUID();
    const invoke = async (call: DriverCall) => {
        await check();
        const requestId = randomUUID();
        const cancel = () => drivers.cancel(session, requestId);
        signal.addEventListener('abort', cancel, { once: true });
        try {
            return await drivers.call(session, requestId, call, call.method === 'executeSql' ? 'workSqlRead' : write ? { workWrite: true } : undefined);
        } finally {
            signal.removeEventListener('abort', cancel);
        }
    };
    await check();
    try {
        const config = host.config(entry, manifest);
        const features = await drivers.open(installed.root, manifest, config, session, host.organizationId, !!plugin && host.sqlRead, !!plugin && canWrite);
        const result = plugin ? await runPluginCall(plugin, connection, manifest, features, canWrite, invoke, signal) : await readLance(lance!, invoke);
        await check();
        return result;
    } finally {
        await drivers.close(session).catch(() => {});
    }
}

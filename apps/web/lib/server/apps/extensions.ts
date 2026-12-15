import { createHash, randomUUID } from 'node:crypto';
import { connectionEngine, type AppSession, type ExtensionRequest, type InstalledApp, type Manifest } from '@getdory/app-protocol';
import type { DBService } from '@dory/database';
import type { BaseConnection } from '@dory/drivers/core';
import type { OrganizationAccess } from '../authz/types';
import { allowsSource, appPermissions } from './permissions';
import { performConnectionCall } from './connection-operations';

type Context = {
    db: { apps: DBService['apps']; connections: Pick<DBService['connections'], 'getById'> };
    organizationId: string;
    userId: string;
    loginId: string;
    access: () => Promise<OrganizationAccess | null>;
    installed?: (appId: string) => Promise<InstalledApp | undefined>;
    connection: (id: string) => Promise<BaseConnection>;
    audit: <T>(id: string, appId: string, method: string, operation: () => Promise<T>) => Promise<T>;
    signal: AbortSignal;
};
type Binding = {
    owner: string;
    fingerprint: string;
    session: AppSession;
    page: string;
    expires: number;
    requests: Map<string, AbortController>;
};
const lifetime = 30 * 60 * 1000;
const sessions = new Map<string, Binding>();
function ensure(condition: unknown, code = 'FORBIDDEN'): asserts condition {
    if (!condition) throw new Error(code);
}
function close(binding: Binding) {
    sessions.delete(binding.session.sessionId);
    for (const request of binding.requests.values()) request.abort();
}
function expire() {
    for (const binding of sessions.values()) if (binding.expires <= Date.now()) close(binding);
}
setInterval(expire, 60000).unref();

async function authorize(ctx: Context, connectionId: string, appId: string, page: string, desktop?: Manifest) {
    const { userId, organizationId } = ctx;
    const access = await ctx.access();
    ensure(access?.userId === userId && access.organizationId === organizationId && appPermissions(access).canRead(connectionId));
    const app = ctx.installed ? await ctx.installed(appId) : undefined;
    const manifest = ctx.installed ? (app?.enabled ? app.manifest : undefined) : desktop;
    ensure(manifest?.id === appId && manifest.type === 'connection' && manifest.workspace.views.some(view => view.id === page), 'SESSION_CLOSED');
    const row = await ctx.db.connections.getById(organizationId, connectionId);
    ensure(row);
    const { id, type, name, configVersion } = row.connection;
    const engine = connectionEngine.safeParse(type);
    ensure(engine.success && manifest.target.drivers.includes(engine.data), 'INCOMPATIBLE');
    // All engines in connectionEngine implement schema, read and aggregate.
    // Optional operations also need an explicit grant on this connection.
    const capabilities = manifest.permissions.filter(permission => {
        switch (permission) {
            case 'views.manage':
                return manifest.permissions.includes('schema.read') && !!access.permissions.connection.update && allowsSource(access, id, 'write');
            case 'workspace.openSqlConsole':
                return manifest.permissions.includes('data.read') && !!access.permissions.sql?.read;
            case 'schema.read':
            case 'data.read':
            case 'data.aggregate':
                return true;
        }
    });
    // Checking health or visiting Explorer also updates updatedAt. Only changes
    // to the binding, identity or effective rights should invalidate the frame.
    const { host, port, httpPort, database, path, engine: storageEngine, options } = row.connection;
    const fingerprint = createHash('sha256')
        .update(
            JSON.stringify([
                name,
                host,
                port,
                httpPort,
                database,
                path,
                storageEngine,
                options,
                configVersion,
                type,
                row.identities,
                row.ssh,
                row.tls,
                capabilities,
                manifest.version,
                app?.activationId,
            ]),
        )
        .digest('hex');
    const connection = { id, driverId: type, appId, appName: manifest.name, configVersion, name };
    return { fingerprint, manifest, connection, capabilities };
}

export async function handleExtension(ctx: Context, input: ExtensionRequest, desktop?: Manifest): Promise<unknown> {
    const { userId, organizationId, loginId } = ctx;
    const owner = JSON.stringify([organizationId, userId, loginId]);
    if (input.action === 'open') {
        const { connectionId, appId, viewId } = input;
        const { fingerprint, ...data } = await authorize(ctx, connectionId, appId, viewId, desktop);
        await ctx.connection(connectionId);
        const sessionId = 'ext_' + randomUUID();
        const session: AppSession = { ...data, sessionId, origin: '/dory-app/' + appId + '/' + data.manifest.version, methods: [] };
        expire();
        const previous = [...sessions.values()].filter(b => b.owner === owner);
        if (previous.length >= 32) close(previous[0]);
        sessions.set(sessionId, { owner, session, page: viewId, fingerprint, expires: Date.now() + lifetime, requests: new Map() });
        return session;
    }
    const binding = sessions.get(input.sessionId);
    ensure(binding?.owner === owner && binding.expires > Date.now(), 'SESSION_CLOSED');
    if (input.action === 'close') return close(binding);
    const { requestId } = input;
    if (input.action === 'cancel') return binding.requests.get(requestId)?.abort();
    const { session, page } = binding;
    const { id: connectionId, appId, driverId } = session.connection;
    const controller = new AbortController();
    ensure(binding.requests.size < 32 && !binding.requests.has(requestId), 'APP_BUSY');
    binding.requests.set(requestId, controller);
    const timeout = AbortSignal.timeout(30000);
    const signal = AbortSignal.any([controller.signal, ctx.signal, timeout]);
    async function check() {
        try {
            const current = await authorize(ctx, connectionId, appId, page, session.manifest);
            ensure(binding && current.fingerprint === binding.fingerprint && sessions.get(session.sessionId) === binding, 'SESSION_CLOSED');
        } catch {
            if (binding) close(binding);
            throw new Error('SESSION_CLOSED');
        }
    }
    try {
        await check();
        binding.expires = Date.now() + lifetime;
        const result = await ctx.audit(connectionId, appId, input.call.method, () =>
            performConnectionCall(
                {
                    db: ctx.db.apps,
                    scope: { organizationId, connectionId, appId },
                    page,
                    userId,
                    driver: driverId,
                    capabilities: session.capabilities,
                    signal,
                    connection: () => ctx.connection(connectionId),
                },
                input.call,
            ),
        );
        await check();
        signal.throwIfAborted();
        return result;
    } catch (error) {
        if (error instanceof Error && error.message === 'SESSION_CLOSED') throw error;
        if (signal.aborted) throw new Error(timeout.aborted ? 'DRIVER_TIMEOUT' : 'CANCELLED');
        throw error;
    } finally {
        binding.requests.delete(requestId);
    }
}

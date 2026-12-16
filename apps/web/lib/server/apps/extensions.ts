import { createHash, randomUUID } from 'node:crypto';
import { connectionEngine, type AppSession, type ExtensionRequest, type InstalledApp, type Manifest } from '@getdory/app-protocol';
import type { DBService } from '@dory/database';
import type { BaseConnection } from '@dory/drivers/core';
import type { OrganizationAccess } from '../authz/types';
import { allowsSource, appPermissions } from './permissions';
import { acquireDevelopmentSpace, type DevelopmentGrant } from './development';
import { performConnectionCall } from './connection-operations';

export type ExtensionContext = {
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
    development?: ReturnType<typeof acquireDevelopmentSpace>;
    owner: string;
    fingerprint: string;
    session: AppSession;
    page: string;
    expires: number;
    requests: Map<string, AbortController>;
};
const lifetime = 30 * 60 * 1000;
const state = process as typeof process & { doryExtensions?: Map<string, Binding> };
const sessions = (state.doryExtensions ??= new Map<string, Binding>());
function ensure(condition: unknown, code = 'FORBIDDEN'): asserts condition {
    if (!condition) throw new Error(code);
}
function close(binding: Binding) {
    if (!sessions.delete(binding.session.sessionId)) return;
    binding.development?.release();
    for (const request of binding.requests.values()) request.abort();
}
function expire() {
    for (const binding of sessions.values()) if (binding.expires <= Date.now()) close(binding);
}
setInterval(expire, 60000).unref();

async function authorize(ctx: ExtensionContext, connectionId: string, appId: string, page: string, desktop?: Manifest, grant?: DevelopmentGrant) {
    const { userId, organizationId } = ctx;
    const access = await ctx.access();
    ensure(
        access?.userId === userId &&
            access.organizationId === organizationId &&
            (grant && !grant.config ? appPermissions(access).read : appPermissions(access).canRead(connectionId)),
    );
    const app = ctx.installed ? await ctx.installed(appId) : undefined;
    const manifest = ctx.installed ? (app?.enabled ? app.manifest : undefined) : desktop;
    ensure(manifest?.id === appId && manifest.type === 'connection' && manifest.workspace.views.some(view => view.id === page), 'SESSION_CLOSED');
    if (grant && !grant.config) {
        ensure(connectionId === 'sample_' + grant.id, 'INCOMPATIBLE');
        const capabilities = manifest.permissions.filter(
            p =>
                p !== 'workspace.openSqlConsole' &&
                (p !== 'views.manage' || (!grant.reader && manifest.permissions.includes('schema.read') && access.permissions.connection.update)),
        );
        return {
            fingerprint: JSON.stringify([grant.id, capabilities]),
            manifest,
            capabilities,
            connection: { id: connectionId, appId, appName: manifest.name, driverId: 'duckdb', name: 'Sample Events', configVersion: 1 },
        };
    }
    if (grant) ensure(access.permissions.connection.update && allowsSource(access, connectionId, 'write'));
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
                return !grant && manifest.permissions.includes('schema.read') && !!access.permissions.connection.update && allowsSource(access, id, 'write');
            case 'workspace.openSqlConsole':
                return !grant?.reader && manifest.permissions.includes('data.read') && !!access.permissions.sql?.read;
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

export async function handleExtension(ctx: ExtensionContext, input: ExtensionRequest, desktop?: Manifest, grant?: DevelopmentGrant): Promise<unknown> {
    const { userId, organizationId, loginId } = ctx;
    if (grant) ensure(!ctx.installed && desktop && input.action === 'open');
    const owner = JSON.stringify([organizationId, userId, loginId]);
    if (input.action === 'open') {
        const { connectionId, appId, viewId } = input;
        const { fingerprint, ...data } = await authorize(ctx, connectionId, appId, viewId, desktop, grant);
        const development = grant && acquireDevelopmentSpace(grant, owner, appId, connectionId);
        try {
            if (development?.sample) await development.sample;
            else await ctx.connection(connectionId);
            ctx.signal.throwIfAborted();
        } catch (error) {
            development?.release();
            throw error;
        }
        const sessionId = 'ext_' + randomUUID();
        const session: AppSession = { ...data, sessionId, origin: '/dory-app/' + appId + '/' + data.manifest.version, methods: [] };
        expire();
        const previous = [...sessions.values()].filter(b => b.owner === owner);
        if (previous.length >= 32) close(previous[0]);
        sessions.set(sessionId, { development, owner, session, page: viewId, fingerprint, expires: Date.now() + lifetime, requests: new Map() });
        return session;
    }
    const binding = sessions.get(input.sessionId);
    ensure(binding?.owner === owner && binding.expires > Date.now(), 'SESSION_CLOSED');
    if (input.action === 'close') return close(binding);
    const { requestId } = input;
    if (input.action === 'cancel') return binding.requests.get(requestId)?.abort();
    const { session, page, development } = binding;
    const { id: connectionId, appId, driverId } = session.connection;
    const controller = new AbortController();
    ensure(binding.requests.size < 32 && !binding.requests.has(requestId), 'APP_BUSY');
    binding.requests.set(requestId, controller);
    const timeout = AbortSignal.timeout(30000);
    const signal = AbortSignal.any([controller.signal, ctx.signal, timeout]);
    async function check() {
        try {
            const current = await authorize(ctx, connectionId, appId, page, session.manifest, development?.grant);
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
                    db: binding.development?.store ?? ctx.db.apps,
                    scope: { organizationId, connectionId, appId },
                    page,
                    userId,
                    driver: driverId,
                    capabilities: session.capabilities,
                    signal,
                    connection: async () => (binding.development?.sample ? (await binding.development.sample).connection : ctx.connection(connectionId)),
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

// Reuse exactly the frame's authenticated view and permission fingerprint.
export async function backendExtension(ctx: ExtensionContext, id: string, page: string, requestId: string, controller: AbortController) {
    const binding = sessions.get(id);
    ensure(
        binding && binding.owner === JSON.stringify([ctx.organizationId, ctx.userId, ctx.loginId]) && binding.page === page && !binding.development && binding.expires > Date.now(),
        'SESSION_CLOSED',
    );
    ensure(!binding.requests.has(requestId) && binding.requests.size < 32, 'APP_BUSY');
    const session = binding.session;
    const check = async () => {
        const current = await authorize(ctx, session.connection.id, session.manifest.id, page, session.manifest);
        ensure(binding === sessions.get(id) && binding.expires > Date.now() && binding.fingerprint === current.fingerprint, 'SESSION_CLOSED');
        binding.expires = Date.now() + lifetime;
    };
    binding.requests.set(requestId, controller);
    return { session, check, release: () => binding.requests.delete(requestId) };
}

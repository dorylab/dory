import { randomUUID } from 'node:crypto';
import { ActionError, hasActionScope, type ActionAccess, type ActionContext } from '@dory/actions';
import { pluginCall, pluginInfo, pluginReadInput, runPluginCall, type PluginInfo, type PluginRequest } from '@dory/app-host/work-agent';
import type { DBService } from '@dory/database';
import { getRuntimeForServer, isServerAppsEnabled } from '@dory/shared/runtime';
import { mutationPolicy, PREPARE_BATCH, validateDataTarget, workVerificationSchema, type AppSnapshot, type AppSession } from '@getdory/app-protocol';
import { z } from 'zod';
import type { WebActionServices } from '@/lib/actions/server/types';
import { resolveBackgroundAccess } from '../authz/background';
import type { OrganizationAccess } from '../authz/types';
import { desktopAgent } from './desktop-agent';
import { getAppHost } from './host';
import { appPermissions } from './permissions';
import { active, handleAppRequest, permissions, type AppContext } from './service';

type Access = ActionAccess & Pick<OrganizationAccess, 'userId' | 'organizationId'>;
const forbidden = () => new ActionError('ACTION_FORBIDDEN', 'Plugin source access denied.');
const source = z.object({
    id: z.string().startsWith('app_'),
    name: z.string(),
    appId: z.string(),
    driverId: z.string(),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    writable: z.boolean(),
    version: z.string().optional(),
    mutations: mutationPolicy.optional(),
    configVersion: z.int().optional(),
});

export async function serverPlugin(app: AppContext, input: PluginRequest, signal: AbortSignal) {
    const { host, scope } = app;
    if (input.operation === 'list') {
        const rights = await permissions(app);
        const snapshot = (await handleAppRequest(app, { action: 'list' })) as AppSnapshot;
        return snapshot.connections.flatMap(c => {
            const installed = snapshot.installed.find(item => item.enabled && item.manifest.id === c.appId);
            if (!c.available || !installed || installed.manifest.type !== 'datasource' || installed.manifest.driver.id !== c.driverId) return [];
            return [pluginInfo(c, installed.manifest, rights.canWriteSql(c.id))];
        });
    }
    const id = input.connectionId;
    const write = input.operation === 'write';
    const rights = await permissions(app);
    if (!rights.canRead(id) || (write && !rights.canWriteSql(id))) throw forbidden();
    signal.throwIfAborted();
    const session = (await handleAppRequest(app, { action: 'open', id })) as AppSession;
    const { sessionId } = session;
    try {
        signal.throwIfAborted();
        return await runPluginCall(
            input,
            session.connection,
            session.manifest,
            session,
            rights.canWriteSql(id),
            async call => {
                await active(app, await permissions(app), sessionId);
                signal.throwIfAborted();
                const requestId = randomUUID();
                const cancel = () => {
                    void host.cancel(scope, sessionId, requestId).catch(() => {});
                };
                signal.addEventListener('abort', cancel, { once: true });
                try {
                    const result = await host.call(scope, sessionId, requestId, call, call.method === 'executeSql' ? 'workSqlRead' : write);
                    await active(app, await permissions(app), sessionId);
                    signal.throwIfAborted();
                    return result;
                } finally {
                    signal.removeEventListener('abort', cancel);
                }
            },
            signal,
        );
    } finally {
        await host.close(scope, sessionId).catch(() => {});
    }
}

export async function request(db: DBService, access: Access, input: PluginRequest, abort?: AbortSignal) {
    return invokePlugin(db, access, input, 'work', abort);
}

export async function knowledgePlugins(db: DBService, access: Access, signal?: AbortSignal) {
    if (getRuntimeForServer() !== 'desktop' && (!isServerAppsEnabled() || !db.apps)) return [];
    const rights = appPermissions(access);
    const rows = source.array().parse(await invokePlugin(db, access, { operation: 'list' }, 'knowledge', signal));
    return rows.filter(row => rights.canRead(row.id));
}

// Knowledge never inherits Work's ability to query values, run custom reads, or mutate records.
export async function knowledgeMetadata(
    db: DBService,
    access: Access,
    target: Pick<PluginInfo, 'id' | 'revision'>,
    method: 'describe' | 'listDatabases' | 'listTables' | 'describeTable',
    args: { table?: string; database?: string; metadata?: boolean },
    signal?: AbortSignal,
) {
    return invokePlugin(
        db,
        access,
        {
            connectionId: target.id,
            revision: target.revision,
            ...(method === 'describe' ? { operation: 'describe' as const } : { operation: 'read' as const, call: pluginCall(method, JSON.stringify(args)) }),
        },
        'knowledge',
        signal,
    );
}

async function invokePlugin(db: DBService, access: Access, input: PluginRequest, purpose: 'work' | 'knowledge', abort?: AbortSignal) {
    const rights = appPermissions(access);
    if (!rights.read || !access.permissions[purpose]?.read) throw forbidden();
    if (input.operation !== 'list' && !rights.canRead(input.connectionId)) throw forbidden();
    if ((input.operation === 'write' || input.operation === 'verify' || input.operation === 'plan') && (!rights.canWriteSql(input.connectionId) || !access.permissions.work.write))
        throw forbidden();
    const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(abort ? [abort] : [])]);
    if (getRuntimeForServer() === 'desktop') return desktopAgent(access, 'plugin', input, signal);
    if (!isServerAppsEnabled()) throw forbidden();
    const { organizationId, userId } = access;
    return serverPlugin(
        {
            db: db.apps,
            scope: { organizationId, userId },
            host: await getAppHost(),
            admin: false,
            loginId: purpose + ':' + randomUUID(),
            resolveAccess: async (org, user) => {
                const current = await resolveBackgroundAccess(db, org, user);
                if (
                    !current?.permissions[purpose]?.read ||
                    ((input.operation === 'write' || input.operation === 'verify' || input.operation === 'plan') && !current.permissions.work.write)
                )
                    return null;
                return current;
            },
        },
        input,
        signal,
    );
}

export async function workPluginSources(db: DBService, access: Access, signal?: AbortSignal): Promise<PluginInfo[]> {
    const rights = appPermissions(access);
    if (!rights.read || !access.permissions.work?.read || (getRuntimeForServer() !== 'desktop' && (!isServerAppsEnabled() || !db.apps))) return [];
    const rows = source.array().parse(await request(db, access, { operation: 'list' }, signal));
    return rows.filter(c => rights.canRead(c.id)).map(c => ({ ...c, writable: c.writable && access.permissions.work.write && rights.canWriteSql(c.id) }));
}

export async function listWorkPlugins(db: DBService, access: Access) {
    // An offline App Host must not prevent Work from listing native sources.
    const sources = await workPluginSources(db, access).catch(() => []);
    return sources.map(({ id, name, driverId }) => ({ id, name, type: driverId, defaultDatabase: null }));
}

export function pluginWriteAllowed(id: string) {
    const allowlist = process.env.DORY_WORK_PLUGIN_WRITE_IDS ?? process.env.DORY_WORK_STUDIO_WRITE_IDS;
    return allowlist === undefined || allowlist.split(',').some(item => item.trim() === id);
}

export function checkPluginScope(ctx: ActionContext<WebActionServices>, input: z.infer<typeof pluginReadInput>, workConnections?: string[]) {
    const { actor } = ctx;
    const access = { ...ctx.access, userId: ctx.userId, organizationId: ctx.organizationId };
    const allowed = actor.metadata?.allowedConnectionIds;
    const permits = (id: string) => (!Array.isArray(allowed) || allowed.includes(id)) && (!workConnections || workConnections.includes(id)) && appPermissions(access).canRead(id);
    const id = input.connectionId;
    if (
        !hasActionScope(actor.scopes, 'connections:read') ||
        !hasActionScope(actor.scopes, 'schema:read') ||
        (input.operation === 'read' && !hasActionScope(actor.scopes, 'query:read')) ||
        (id && !permits(id))
    )
        throw forbidden();
    return { access, permits };
}

export async function executePluginRead(ctx: ActionContext<WebActionServices>, input: z.infer<typeof pluginReadInput>, workConnections?: string[], revision?: string) {
    const { db } = ctx.services;
    const id = input.connectionId;
    const { access, permits } = checkPluginScope(ctx, input, workConnections);
    try {
        if (input.operation === 'list') {
            const sources = await workPluginSources(db, access, ctx.signal);
            return {
                connections: sources
                    .filter(c => permits(c.id) && (!id || id === c.id))
                    .slice(0, 100)
                    .map(({ id, name, driverId }) => ({ connectionId: id, name, driverId })),
            };
        }
        if (!id || (input.operation === 'read' && !input.method)) throw new ActionError('ACTION_INPUT_INVALID', 'Specify connectionId and a method for reads.');
        // Preserve existing drivers that already expose a read with this name.
        if (
            input.operation === 'read' &&
            input.method === PREPARE_BATCH &&
            (await workPluginSources(db, access, ctx.signal)).some(source => source.id === id && source.mutations?.batch)
        ) {
            if (!ctx.services.workGrant) throw forbidden();
            const { pluginTask } = await import('./plugin-tasks');
            return {
                connectionId: id,
                data: await pluginTask(
                    db,
                    { organizationId: ctx.organizationId, userId: ctx.userId, connectionId: id },
                    { op: 'prepare', plan: JSON.parse(input.args ?? '{}') },
                    revision,
                ),
            };
        }
        const call = input.operation === 'read' ? pluginCall(input.method!, input.args) : undefined;
        const result = await request(db, access, { operation: input.operation, connectionId: id, call, ...(revision && { revision }) }, ctx.signal);
        const response = z.record(z.string(), z.unknown()).parse(result);
        if (input.operation === 'describe' && (!ctx.services.workGrant || !pluginWriteAllowed(id))) {
            response.write = [];
            if (response.approval && Array.isArray(response.read)) response.read = response.read.filter(entry => entry.method !== PREPARE_BATCH);
        }
        return { ...response, connectionId: id };
    } catch (error) {
        if (error instanceof ActionError) throw error;
        throw new ActionError('ACTION_INPUT_INVALID', 'Plugin unavailable or invalid operation. Describe the connection and check the method and arguments.');
    }
}

async function writeWorkPlugin(db: DBService, access: Access, connectionId: string, revision: string, method: string, args: string, signal: AbortSignal) {
    const call = pluginCall(method, args, true);
    return z.object({ affected: z.int().nonnegative() }).parse(await request(db, access, { operation: 'write', connectionId, revision, call }, signal));
}

// Bind the approval to a specific driver version and connection configuration.
// Only retain live capabilities in memory. Never persist a lease or credentials.
export async function pluginWriteTargets(db: DBService, access: Access, ids: string[]) {
    const sources = await workPluginSources(db, access);
    return sources
        .filter(c => c.writable && ids.includes(c.id) && pluginWriteAllowed(c.id))
        .map(c => ({
            connectionId: c.id,
            connection: c.name,
            database: c.appId,
            requiresApproval: c.mutations?.approval === 'always',
            revision: c.revision,
            async validate(method: string, args: string, signal: AbortSignal) {
                const call = pluginCall(method, args, true);
                const result = await request(db, access, { operation: 'describe', connectionId: c.id, revision: c.revision }, signal);
                const { write, snapshots } = z.object({ write: z.array(z.object({ method: z.string() })), snapshots: z.boolean().optional() }).parse(result);
                validateDataTarget(call, !!snapshots);
                if (!write.some(entry => entry.method === method)) throw forbidden();
            },
            async verify(method: string, args: string, signal: AbortSignal) {
                const call = pluginCall(method, args, true);
                const result = await request(db, access, { operation: 'verify', connectionId: c.id, revision: c.revision, call }, signal);
                return workVerificationSchema.parse(result).verdict;
            },
            execute: (method: string, args: string, signal: AbortSignal) => writeWorkPlugin(db, access, c.id, c.revision, method, args, signal),
        }));
}

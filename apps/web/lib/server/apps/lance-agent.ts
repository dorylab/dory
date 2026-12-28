import { randomUUID } from 'node:crypto';
import { ActionError, hasActionScope, type ActionContext } from '@dory/actions';
import { readLance, studioId, type LanceInput, type LanceRead } from '@dory/app-host/lance-agent';
import { getDesktopProtocolSchemeForServer, isServerAppsEnabled } from '@dory/shared/runtime';
import { includesSources } from '@dory/shared/types/source-scope';
import type { AppSession } from '@getdory/app-protocol';
import type { WebActionServices } from '@/lib/actions/server/types';
import { resolveBackgroundAccess } from '../authz/background';
import { getAppHost } from './host';
import { handleAppRequest, type AppContext } from './service';

type Context = ActionContext<WebActionServices>;
const forbidden = () => new ActionError('ACTION_FORBIDDEN', 'LanceDB access denied.');
function permitted(ctx: Context, id: string, workConnections?: string[]) {
    const allowed = ctx.actor.metadata?.allowedConnectionIds;
    return (!Array.isArray(allowed) || allowed.includes(id)) && (!workConnections || workConnections.includes(id)) && includesSources(ctx.access.sourceScope, [id]);
}

export function checkLanceScope(ctx: Context, input: LanceInput, workConnections?: string[]) {
    const { access, actor } = ctx;
    const { permissions } = access;
    const id = input.connectionId;
    if (
        !access.isMember ||
        access.sourceScope === undefined ||
        !permissions.workspace?.read ||
        !permissions.connection?.read ||
        !permissions.data?.read ||
        !permissions.work?.read ||
        !hasActionScope(actor.scopes, 'connections:read') ||
        !hasActionScope(actor.scopes, 'schema:read') ||
        (['search', 'compare_search', 'query'].includes(input.operation) && !hasActionScope(actor.scopes, 'query:read'))
    )
        throw forbidden();
    if (input.operation !== 'list_connections' && !id) throw new ActionError('ACTION_INPUT_INVALID', 'Specify a LanceDB connectionId.');
    if (id && !permitted(ctx, id, workConnections)) throw forbidden();
}

export async function readServerLance(app: AppContext, input: LanceInput, signal: AbortSignal): Promise<LanceRead> {
    if (input.operation === 'list_connections') {
        const sources = (await handleAppRequest(app, { action: 'preview', organizationId: app.scope.organizationId })) as { id: string; driverId: string; name: string }[];
        const grants = await app.db.list(app.scope.organizationId);
        const ids = new Set(grants.filter(c => c.appId === studioId).map(c => c.id));
        return { data: { connections: sources.filter(c => ids.has(c.id) && c.driverId === 'lancedb').map(c => ({ connectionId: c.id, name: c.name })) } };
    }
    const id = input.connectionId;
    if (!id) throw forbidden();
    const record = await app.db.get(app.scope.organizationId, id);
    if (record?.appId !== studioId || record.driverId !== 'lancedb') throw forbidden();
    signal.throwIfAborted();
    const session = (await handleAppRequest(app, { action: 'open', id, viewId: 'datasets' })) as AppSession;
    const { sessionId } = session;
    try {
        if (session.manifest.id !== studioId || session.connection.id !== id || session.connection.driverId !== 'lancedb') throw forbidden();
        return await readLance(input, async call => {
            signal.throwIfAborted();
            const requestId = randomUUID();
            const cancel = () => {
                void app.host.cancel(app.scope, sessionId, requestId).catch(() => {});
            };
            signal.addEventListener('abort', cancel, { once: true });
            try {
                const result = await handleAppRequest(app, { action: 'call', sessionId, requestId, call });
                signal.throwIfAborted();
                return result;
            } finally {
                signal.removeEventListener('abort', cancel);
            }
        });
    } finally {
        // Revocation may already have closed the session. Release the owner's
        // native lease even when the source is no longer accessible.
        await app.host.close(app.scope, sessionId).catch(() => {});
    }
}

// A forked Desktop runtime has an authenticated private IPC channel to Main.
// Standalone web processes must never load the desktop registry or its credentials.
export async function desktopAgentRequest(
    ctx: { userId: string; organizationId: string },
    input: LanceInput | import('@dory/app-host/studio-agent').StudioRequest,
    signal: AbortSignal,
): Promise<LanceRead> {
    if (!process.connected || !process.send) throw forbidden();
    const id = randomUUID();
    const channel = 'kind' in input ? 'studio' : 'lance';
    return new Promise<LanceRead>((resolve, reject) => {
        function clear() {
            signal.removeEventListener('abort', abort);
            process.off('message', message);
            process.off('disconnect', abort);
        }
        function abort() {
            clear();
            if (process.connected) process.send?.({ type: `dory:${channel}-cancel`, id }, () => {});
            reject(Error('CANCELLED'));
        }
        function message(data: unknown) {
            const response = data as { type: string; id: string; result?: LanceRead };
            if (response?.type !== `dory:${channel}-result` || response.id !== id) return;
            clear();
            if (response.result) resolve(response.result);
            else reject(forbidden());
        }
        signal.throwIfAborted();
        process.on('message', message);
        process.once('disconnect', abort);
        signal.addEventListener('abort', abort, { once: true });
        process.send?.({ type: channel === 'studio' ? 'dory:studio-request' : 'dory:lance-read', id, userId: ctx.userId, organizationId: ctx.organizationId, input }, error => {
            if (error) abort();
        });
    });
}

export async function executeLanceRead(ctx: Context, input: LanceInput, workConnections?: string[]) {
    checkLanceScope(ctx, input, workConnections);
    const { organizationId, userId } = ctx;
    const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(ctx.signal ? [ctx.signal] : [])]);
    let reply: LanceRead;
    try {
        if (ctx.runtime === 'desktop') reply = await desktopAgentRequest(ctx, input, signal);
        else {
            if (!isServerAppsEnabled()) throw forbidden();
            reply = await readServerLance(
                {
                    scope: { organizationId, userId },
                    host: await getAppHost(),
                    db: ctx.services.db.apps,
                    admin: false,
                    loginId: 'agent:' + randomUUID(),
                    resolveAccess: (org, user) => resolveBackgroundAccess(ctx.services.db, org, user),
                },
                input,
                signal,
            );
        }
    } catch (error) {
        if (signal.aborted) throw new ActionError('ACTION_EXECUTION_FAILED', 'LanceDB request cancelled or timed out.');
        if (error instanceof ActionError || (error instanceof Error && ['SESSION_CLOSED', 'FORBIDDEN'].includes(error.message))) throw forbidden();
        throw new ActionError('ACTION_INPUT_INVALID', 'LanceDB read failed. Check the connection, version, scalar columns, index and search parameters.');
    }
    signal.throwIfAborted();
    if (input.operation === 'list_connections') {
        const sources = reply.data.connections as { connectionId: string; name: string }[];
        return {
            connections: sources.filter(c => permitted(ctx, c.connectionId, workConnections) && (!input.connectionId || input.connectionId === c.connectionId)).slice(0, 100),
        };
    }
    const connectionId = input.connectionId!;
    const value: Record<string, unknown> = { connectionId, ...reply.data };
    if (reply.replay) {
        const key = randomUUID();
        try {
            await ctx.services.db.apps.backend.write(
                { organizationId, userId, connectionId, appId: studioId },
                false,
                'studio.replay.v1.' + key,
                reply.replay,
                { ttlMs: 3600000 },
                signal,
            );
            const path = '/' + encodeURIComponent(organizationId) + '/' + encodeURIComponent(connectionId) + '/apps/datasets?replay=' + key;
            if (ctx.runtime === 'desktop') {
                const url = new URL(getDesktopProtocolSchemeForServer() + '://open');
                url.searchParams.set('path', path);
                value.replayUrl = url.toString();
            } else value.replayUrl = new URL(path, ctx.services.workspaceOrigin ?? ctx.services.requestOrigin ?? 'http://localhost:3000').toString();
        } catch {
            value.replayUnavailable = true;
        }
    }
    signal.throwIfAborted();
    return value;
}

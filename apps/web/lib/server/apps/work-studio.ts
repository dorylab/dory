import { createHash, randomUUID } from 'node:crypto';
import { ActionError } from '@dory/actions';
import { isStudio, readStudio, verifyStudio, studioSource, supportsStudioWrites, type StudioRequest, type StudioSource } from '@dory/app-host/studio-agent';
import type { DBService } from '@dory/database';
import { isAppCenterEnabledForServer, isDesktopRuntime } from '@dory/shared/runtime';
import { callSchema, type DriverCall, type AppSession, type AppSnapshot } from '@getdory/app-protocol';
import { z } from 'zod';
import { resolveBackgroundAccess } from '../authz/background';
import { getAppHost } from './host';
import { desktopAgentRequest } from './lance-agent';
import { active, handleAppRequest, permissions, type AppContext } from './service';

type Owner = { organizationId: string; userId: string };
const denied = () => new ActionError('ACTION_RESOURCE_FORBIDDEN', 'Studio source unavailable or access changed.', { status: 403 });
async function context(db: DBService, scope: Owner): Promise<AppContext> {
    return {
        db: db.apps,
        scope: { userId: scope.userId, organizationId: scope.organizationId },
        host: await getAppHost(),
        admin: false,
        loginId: 'work:' + randomUUID(),
        resolveAccess: (org, user) => resolveBackgroundAccess(db, org, user),
    };
}

export async function workStudios(db: DBService, owner: Owner): Promise<StudioSource[]> {
    if (!isAppCenterEnabledForServer()) return [];
    try {
        if (isDesktopRuntime()) {
            const reply = await desktopAgentRequest(owner, { kind: 'sources' }, AbortSignal.timeout(5000));
            return z.array(studioSource).parse(reply.data.sources);
        }
        if (!db.apps) return [];
        const app = await context(db, owner);
        const { installed, connections } = (await handleAppRequest(app, { action: 'list' })) as AppSnapshot;
        return connections
            .filter(c => c.available && isStudio(c))
            .flatMap(c => {
                const m = installed.find(a => a.enabled && a.manifest.id === c.appId)?.manifest;
                return m?.type === 'datasource' && m.driver.id === c.driverId
                    ? [
                          studioSource.parse({
                              id: c.id,
                              name: c.name,
                              type: c.driverId,
                              version: m.version,
                              writable: supportsStudioWrites(m.driver.work),
                              configVersion: c.configVersion,
                          }),
                      ]
                    : [];
            });
    } catch {
        // An offline App Host must not prevent SQL-only Work. Missing targets invalidate grants.
        return [];
    }
}

export function studioWriteEnabled(id: string) {
    return process.env.DORY_WORK_STUDIO_WRITE_IDS?.split(',').some(value => value.trim() === id) === true;
}
export function studioTargetKey(source: StudioSource) {
    return createHash('sha256')
        .update(JSON.stringify(['studio', source.id, source.type, source.configVersion, source.version]))
        .digest('hex');
}

function bounded(data: Record<string, unknown>) {
    if (Buffer.byteLength(JSON.stringify(data)) > 65536) throw new ActionError('ACTION_INPUT_INVALID', 'Studio result too large. Select fewer columns or rows.');
    return data;
}

export async function runStudio(db: DBService, owner: Owner, request: Exclude<StudioRequest, { kind: 'sources' }>, parent?: AbortSignal) {
    const signal = AbortSignal.any([AbortSignal.timeout(30000), ...(parent ? [parent] : [])]);
    const { input } = request;
    if (!isAppCenterEnabledForServer() || (request.kind === 'change' && !studioWriteEnabled(input.connectionId))) throw denied();
    signal.throwIfAborted();
    if (isDesktopRuntime()) return bounded((await desktopAgentRequest(owner, request, signal)).data);
    const app = await context(db, owner);
    const session = (await handleAppRequest(app, { action: 'open', id: input.connectionId, viewId: input.driver === 'lancedb' ? 'datasets' : 'home' })) as AppSession;
    const { sessionId, connection, manifest } = session;
    try {
        if (!isStudio(connection) || connection.id !== input.connectionId || manifest.id !== connection.appId || connection.driverId !== input.driver) throw denied();
        const send = async (fn: (id: string) => Promise<unknown>) => {
            signal.throwIfAborted();
            const id = randomUUID();
            const cancel = () => void app.host.cancel(app.scope, sessionId, id).catch(() => {});
            signal.addEventListener('abort', cancel, { once: true });
            try {
                return await fn(id);
            } finally {
                signal.removeEventListener('abort', cancel);
            }
        };
        if (request.kind !== 'read') {
            const rights = await permissions(app);
            const { row } = await active(app, rights, sessionId);
            if (!rights.canWriteSql(row.id) || request.source.id !== row.id || request.source.configVersion !== row.configVersion || request.source.version !== manifest.version)
                throw denied();
            if (request.kind === 'change') return await send(id => app.host.approvedStudioChange(app.scope, sessionId, id, request.input));
        }
        const read = (call: DriverCall) => send(requestId => handleAppRequest(app, { action: 'call', sessionId, requestId, call: callSchema.parse(call) }));
        const data = request.kind === 'verify' ? await verifyStudio(request.input, read, signal) : await readStudio(request.input, read);
        signal.throwIfAborted();
        return bounded(data);
    } finally {
        await app.host.close(app.scope, sessionId).catch(() => {});
    }
}

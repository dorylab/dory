import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { z } from 'zod';
import type { OrganizationAccess } from '../authz';
import { refreshMaintenance } from '../maintenance';
import { canPublish, shareDenied } from '../share-delivery';
import { requireWorkReportStage, workReportStageEnabled } from '../work-report-rollout';
import { resolveShareTarget, shareFetch } from './device';
import { changeInput, requestId, uploadDigest, type DocumentOwner, type Owner, type uploadInput } from './snapshots';
import { json, readInput } from './transport';

const path = z.string().regex(/^\/report-share\/[A-Za-z0-9_-]{43}$/);
const receiptFields = { operationId: requestId, shareId: requestId, expiresAt: z.string().datetime(), grantRevision: z.number().int().positive() };
const receipt = z.object({ ...receiptFields, path });
const capabilities = z.object({ internal: z.boolean(), public: z.boolean(), download: z.boolean(), ask: z.boolean() });
type Target = Awaited<ReturnType<typeof resolveShareTarget>>;
const operation = (id: string) => '/api/report-sharing/operations/' + id;

class ServiceRefusal extends DatabaseError {}

async function remote(target: Target, endpoint: string, method: 'GET' | 'PATCH' | 'PUT' | 'POST', body?: unknown) {
    const response = await shareFetch(target, endpoint, { method, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new ServiceRefusal('Share service unavailable.', response.status);
    return readInput(response, endpoint === '/api/report-sharing/sent' ? 2_000_000 : 64_000);
}

async function activeTarget(owner: Owner, targetId?: string) {
    const target = await resolveShareTarget(owner);
    if (!targetId || target.id !== targetId) throw new DatabaseError('Share service changed.', 409);
    return target;
}

export async function desktopCapabilities(owner: Owner, targetId?: string, email?: string) {
    const target = await activeTarget(owner, targetId);
    return capabilities.parse(await remote(target, '/api/report-sharing/recipient', 'POST', { email }));
}

export async function uploadSnapshot(db: DBService, owner: DocumentOwner, operationId: string, targetId: string | undefined, input: z.infer<typeof uploadInput>) {
    const target = await activeTarget(owner, targetId);
    const devices = db.reportShares.devices;
    const task = await devices.beginUpload({
        ...owner,
        operationId,
        bindingId: target.id,
        revision: input.revision,
        digest: uploadDigest(input),
        title: input.snapshot.title,
        kind: input.options.kind,
        expiresAt: new Date(Date.now() + input.days * 86_400_000),
    });
    if (task.bindingId !== target.id || task.state === 'revoking' || task.state === 'revoked') throw shareDenied();
    let result: z.infer<typeof receipt>;
    try {
        result = receipt.parse(await remote(target, operation(operationId), 'PUT', input));
    } catch (error) {
        // A lost reply leaves an operation to reconcile. An explicit refusal can be
        // closed by a tombstone on the original service, even if the PUT was late.
        if (task.state === 'uploading' && error instanceof ServiceRefusal && [400, 403, 410, 413, 415, 422].includes(error.code)) {
            await devices.queueRevocation({ ...owner, operationId });
            refreshMaintenance('shareRevocations');
        }
        throw error;
    }
    if (result.operationId !== operationId) throw shareDenied();
    const confirmed = await devices.confirmUpload({ ...owner, operationId, shareId: result.shareId, expiresAt: new Date(result.expiresAt) });
    if (!confirmed) {
        refreshMaintenance('shareRevocations');
        throw new DatabaseError('Report archived.', 410);
    }
    return { ...result, path: target.origin + result.path };
}

const remoteList = z.object({
    shares: z.array(
        z.object({
            id: requestId,
            operationId: requestId,
            kind: z.enum(['member', 'link']),
            status: z.enum(['active', 'expired', 'revoked', 'restricted']),
            grantRevision: receiptFields.grantRevision.optional(),
            expiresAt: receiptFields.expiresAt,
            actions: z
                .array(z.enum(['ask', 'download']))
                .max(2)
                .optional(),
            email: z.string().max(320).nullish(),
            protected: z.boolean().optional(),
        }),
    ),
});

async function reconcileBinding(owner: Owner, bindingId: string) {
    try {
        const target = await resolveShareTarget(owner, bindingId);
        const { shares } = remoteList.parse(await remote(target, '/api/report-sharing/sent', 'GET'));
        return new Map(shares.map(share => [share.operationId, share]));
    } catch (error) {
        if (error instanceof DatabaseError && error.code === 401) return 'reconnect' as const;
        if (error instanceof DatabaseError && error.code === 403) return 'restricted' as const;
        return 'unknown' as const;
    }
}

export async function desktopList(db: DBService, access: OrganizationAccess, documentId?: string) {
    const devices = db.reportShares.devices;
    const owner = { organizationId: access.organizationId, userId: access.userId };
    const [tasks, bindings] = await Promise.all([devices.tasks({ ...owner, documentId }), devices.bindings(owner)]);
    const origins = new Map(bindings.map(b => [b.id, b.origin]));
    // One status request per original account. Never substitute the currently
    // selected service, and never treat a missing receipt as proof of revocation.
    const ids = new Set(tasks.filter(t => t.state === 'active' || t.state === 'uploading').map(t => t.bindingId));
    const lists = new Map(await Promise.all([...ids].map(async id => [id, await reconcileBinding(owner, id)] as const)));
    return Promise.all(
        tasks.map(async task => {
            const base = { id: task.operationId, kind: task.kind, title: task.title, expiresAt: task.expiresAt, origin: origins.get(task.bindingId) };
            if (task.state === 'revoked' || task.state === 'revoking')
                return { ...base, status: task.state === 'revoking' && task.error === 'RECONNECT' ? 'reconnect' : task.state, queued: task.state === 'revoking' };
            const list = lists.get(task.bindingId);
            if (!list || typeof list === 'string') return { ...base, status: list ?? 'unknown' };
            const remote = list.get(task.operationId);
            if (!remote) return { ...base, status: task.state === 'uploading' ? 'uploading' : 'unknown' };
            if (remote.kind !== task.kind || (task.shareId && remote.id !== task.shareId)) return { ...base, status: 'unknown' };
            if (remote.status !== 'active') return { ...base, status: remote.status };
            if (!canPublish(access, task.kind) || !workReportStageEnabled('P4')) return { ...base, status: 'restricted' };
            if (!remote.grantRevision || !remote.actions) return { ...base, status: 'unknown' };
            if (!task.shareId && !(await devices.confirmUpload({ ...owner, operationId: task.operationId, shareId: remote.id, expiresAt: new Date(remote.expiresAt) })))
                return { ...base, status: 'revoking' };
            return {
                ...base,
                status: 'active',
                expiresAt: remote.expiresAt,
                grantRevision: remote.grantRevision,
                actions: remote.actions,
                email: remote.email,
                protected: remote.protected,
            };
        }),
    );
}

const check = z.discriminatedUnion('status', [
    z.object({ ...receiptFields, status: z.literal('active'), actions: z.array(z.enum(['ask', 'download'])) }),
    z.object({ operationId: requestId, status: z.enum(['expired', 'revoked']) }),
]);

export async function manageDesktop(req: Request, db: DBService, access: OrganizationAccess, operationId: string, documentId?: string) {
    const devices = db.reportShares.devices;
    const owner = { organizationId: access.organizationId, userId: access.userId, operationId };
    const task = await devices.task(owner);
    if (!task || (documentId !== undefined && task.documentId !== documentId)) throw shareDenied();
    if (req.method === 'DELETE') {
        const queued = await devices.queueRevocation(owner);
        if (!queued) throw shareDenied();
        refreshMaintenance('shareRevocations');
        return json({ status: queued.state }, 202);
    }
    requireWorkReportStage('P4');
    if (!canPublish(access, task.kind) || task.state === 'revoked' || task.state === 'revoking') throw shareDenied();
    const input = changeInput.parse(await readInput(req));
    const target = await resolveShareTarget(owner, task.bindingId);
    const result = check.parse(await remote(target, operation(operationId), 'GET'));
    if (result.operationId !== operationId) throw shareDenied();
    if (result.status !== 'active') {
        await devices.queueRevocation(owner);
        refreshMaintenance('shareRevocations');
        throw new DatabaseError('Share unavailable.', 410);
    }
    if (task.shareId && task.shareId !== result.shareId) throw shareDenied();
    if (!task.shareId && !(await devices.confirmUpload({ ...owner, shareId: result.shareId, expiresAt: new Date(result.expiresAt) }))) throw shareDenied();
    if (input.action === 'rights' && input.actions.includes('download') && !access.permissions.exports.run) throw shareDenied();
    const data = await remote(target, '/api/report-sharing/sent/' + result.shareId, 'PATCH', input);
    if (input.action === 'rights') return json(z.object({ ok: z.literal(true) }).parse(data));
    return json({ path: target.origin + z.object({ path }).parse(data).path });
}

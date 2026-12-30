import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { NextRequest } from 'next/server';
import { isDesktopRuntime } from '@dory/shared/runtime';

import type { OrganizationAccess } from '../authz';
import { canPublish, requireGrant, shareDenied } from '../share-delivery';
import { workReportStageEnabled } from '../work-report-rollout';
import { changeInput, changeSnapshot, recipientInput, requestId, shareCapabilities, storeSnapshot, uploadInput } from './snapshots';
import { deviceRoute, json, readInput, sessionRoute, type Handler } from './transport';
import { desktopList, manageDesktop } from './outgoing';

export function recipientHttp(req: NextRequest) {
    return deviceRoute(req, async (db, access) => {
        const input = recipientInput.parse(await readInput(req));
        return json(await shareCapabilities(db, access, input.email));
    });
}

export function operationHttp(req: NextRequest, id: string) {
    return deviceRoute(req, async (db, access) => {
        const operationId = requestId.parse(id);
        const operation = { organizationId: access.organizationId, userId: access.userId, operationId, sourceKind: 'desktop_snapshot' as const };
        if (req.method === 'DELETE') {
            await db.reportShares.revokeOperation(operation);
            return json({ operationId, status: 'revoked' });
        }
        if (req.method === 'PUT') {
            const input = uploadInput.parse(await readInput(req, 3_000_000));
            return json(await storeSnapshot(db, access, operationId, input, null), 201);
        }
        const stored = await db.reportShares.operation(operation);
        if (!stored) throw new DatabaseError('Unknown operation.', 404);
        if (stored.state !== 'active' || !stored.shareId) return json({ operationId, status: stored.state });
        const grant = await requireGrant(db, access.organizationId, stored.shareId);
        if (grant.userId !== access.userId || grant.sourceKind !== 'desktop_snapshot') throw shareDenied();
        return json({ operationId, status: 'active', shareId: grant.id, expiresAt: grant.expiresAt, grantRevision: grant.grantRevision, actions: grant.grantConfig.actions ?? [] });
    });
}

export async function sentSnapshots(db: DBService, access: OrganizationAccess, documentId?: string, device = false) {
    const shares = await db.reportShares.sent({ organizationId: access.organizationId, userId: access.userId, documentId, sourceKind: device ? 'desktop_snapshot' : undefined });
    return shares.map(share => {
        const restricted = !share.sourceAvailable || (share.kind === 'member' && !share.email) || !canPublish(access, share.kind) || !workReportStageEnabled('P4');
        const status =
            share.revokedAt && share.revokedAt < share.expiresAt ? 'revoked' : share.expiresAt.getTime() <= Date.now() ? 'expired' : restricted ? 'restricted' : 'active';
        return {
            id: share.id,
            ...(device ? { operationId: share.operationId } : {}),
            kind: share.kind,
            title: share.title,
            expiresAt: share.expiresAt,
            status,
            ...(status === 'active' ? { email: share.email, protected: share.protected, grantRevision: share.grantRevision, actions: share.actions } : {}),
        };
    });
}

export function sentHttp(req: NextRequest, id?: string) {
    const handler: Handler = async (db, access, device) => {
        if (!id) return json({ shares: isDesktopRuntime() ? await desktopList(db, access) : await sentSnapshots(db, access, undefined, device) });
        const shareId = requestId.parse(id);
        if (isDesktopRuntime()) return manageDesktop(req, db, access, shareId);
        if (req.method === 'DELETE') {
            await db.reportShares.revokeSent({ userId: access.userId, organizationId: access.organizationId, shareId, sourceKind: device ? 'desktop_snapshot' : undefined });
            return json({ status: 'revoked' });
        }
        return json(await changeSnapshot(db, access, shareId, changeInput.parse(await readInput(req)), device));
    };
    return req.headers.has('authorization') ? deviceRoute(req, handler) : sessionRoute(req, handler);
}

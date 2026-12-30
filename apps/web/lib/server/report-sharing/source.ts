import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { isDesktopRuntime } from '@dory/shared/runtime';
import type { NextRequest } from 'next/server';
import { z } from 'zod';

import { canPublish, shareDenied } from '../share-delivery';
import { requireWorkReportStage } from '../work-report-rollout';
import { sentSnapshots } from './hosting';
import { desktopCapabilities, desktopList, uploadSnapshot } from './outgoing';
import { createInput, prepareSnapshot, previewInput, recipientInput, shareCapabilities, storeSnapshot, uploadInput } from './snapshots';
import { json, readInput, sessionRoute } from './transport';

export function previewHttp(req: NextRequest, documentId: string) {
    return sessionRoute(req, async (db, access) => {
        if (!access.permissions.report.read) throw shareDenied();
        const input = previewInput.parse(await readInput(req, 512_000));
        const { snapshot, html, digest } = await prepareSnapshot(db, { organizationId: access.organizationId, userId: access.userId, documentId }, input);
        const tables = snapshot.blocks.flatMap((block, index) => (block.kind === 'table' ? [{ index, rows: block.rows.length, columns: block.columns.length }] : []));
        return json({ html, digest, tables });
    });
}

export function snapshotHttp(req: NextRequest, documentId: string) {
    return sessionRoute(req, async (db, access) => {
        const owner = { userId: access.userId, organizationId: access.organizationId, documentId };
        const desktop = isDesktopRuntime();
        if (req.method === 'GET') {
            const shares = desktop ? await desktopList(db, access, documentId) : await sentSnapshots(db, access, documentId);
            return json({ shares });
        }
        requireWorkReportStage('P4');
        if (!access.permissions.report.read || !access.permissions.report.write) throw shareDenied();
        if (req.method === 'PATCH') {
            const { email, targetId } = recipientInput.extend({ targetId: z.string().max(256).optional() }).parse(await readInput(req));
            if (email && !canPublish(access, 'member')) throw shareDenied();
            const rights = desktop ? await desktopCapabilities(owner, targetId, email) : await shareCapabilities(db, access, email);
            return json({
                ...rights,
                internal: rights.internal && canPublish(access, 'member'),
                public: rights.public && canPublish(access, 'link'),
                download: rights.download && access.permissions.exports.run,
            });
        }
        if (req.method !== 'POST') throw new DatabaseError('Unsupported method.', 405);
        const input = createInput.parse(await readInput(req, 512_000));
        if (!canPublish(access, input.options.kind) || (input.options.actions.includes('download') && !access.permissions.exports.run)) throw shareDenied();
        if (!desktop && input.targetId) throw shareDenied();
        const { snapshot, digest } = await prepareSnapshot(db, owner, input);
        if (input.digest !== digest) throw new DatabaseError('Preview changed.', 409);
        const payload = uploadInput.parse({ snapshot, revision: input.revision, options: input.options, days: input.days });
        if (desktop) return json(await uploadSnapshot(db, owner, input.operationId, input.targetId, payload), 201);
        return json(await storeSnapshot(db, access, input.operationId, payload, documentId), 201);
    });
}

import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { DBService } from '@dory/database';
import { routing } from '@dory/i18n/routing';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ReportShareSnapshotV1 } from '@dory/shared/types/report-snapshot';
import { encrypt } from '@dory/shared/utils/crypto';
import { hashPassword } from 'better-auth/crypto';
import { z } from 'zod';

import { buildReportSnapshot, renderReportSnapshot, reportSnapshotSchema, snapshotSelectionSchema } from '@/lib/work-documents/report-snapshot';
import { canonicalValue } from '@/lib/work-documents/workspace-presentation';
import { resolveOrganizationAccess, type OrganizationAccess } from '../authz';
import { canPublish, grantPath, requireGrant, shareDenied } from '../share-delivery';
import { requireWorkReportStage } from '../work-report-rollout';

export type Owner = Pick<OrganizationAccess, 'organizationId' | 'userId'>;
export type DocumentOwner = Owner & { documentId: string };
export const requestId = z.string().uuid();
const email = z.string().trim().email().max(254);
const actions = z
    .array(z.enum(['ask', 'download']))
    .max(2)
    .refine(values => new Set(values).size === values.length);
const options = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('member'), email, actions }).strict(),
    z
        .object({
            kind: z.literal('link'),
            password: z
                .string()
                .max(128)
                .refine(value => value.trim().length >= 8)
                .optional(),
            actions: z.array(z.literal('download')).max(1),
        })
        .strict(),
]);
const revision = z.number().int().positive().max(2147483647);
const days = z.union([z.literal(1), z.literal(7), z.literal(30)]);
export const previewInput = z
    .object({
        title: z.string().trim().min(1).max(160),
        locale: z.enum(routing.locales),
        layout: z.enum(['document', 'dashboard', 'slides']),
        revision,
        selection: snapshotSelectionSchema,
    })
    .strict();
export const createInput = previewInput.extend({
    operationId: requestId,
    targetId: z.string().min(1).max(256).optional(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    options,
    days,
});
export const recipientInput = z.object({ email: email.optional() }).strict();
export const uploadInput = z.object({ revision, options, days, snapshot: reportSnapshotSchema }).strict();
export const changeInput = z.discriminatedUnion('action', [
    z.object({ action: z.literal('copy') }).strict(),
    z.object({ action: z.literal('rotate'), grantRevision: revision }).strict(),
    z.object({ action: z.literal('rights'), grantRevision: revision, actions }).strict(),
]);

type Upload = z.infer<typeof uploadInput>;
type Change = z.infer<typeof changeInput>;
type Action = 'download' | 'ask';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fallbackKey = randomBytes(32);
export function uploadDigest(input: Upload) {
    // An operation fingerprint must not double as an offline password verifier.
    return createHmac('sha256', process.env.DS_SECRET_KEY || fallbackKey)
        .update(canonicalValue(input))
        .digest('hex');
}

export async function prepareSnapshot(db: DBService, target: DocumentOwner, input: z.infer<typeof previewInput>) {
    const source = { ...target, revision: input.revision };
    const report = await db.workDocuments.getVersion(source);
    if (report.archivedAt || report.status !== 'ready' || report.content.diagnostics?.length || report.content.evidenceGroups?.some(group => group.needsReview))
        throw new DatabaseError('Report is not ready.', 409);
    let content = report.content;
    if (input.selection.batch) {
        const batch = await db.reportAutomation.latestBatch(source);
        if (!batch || batch.capturedAt.toISOString() !== input.selection.batch) throw new DatabaseError('Refresh changed.', 409);
        content = batch.content;
    }
    const snapshot: ReportShareSnapshotV1 = buildReportSnapshot(content, {
        title: input.title,
        locale: input.locale,
        layout: input.layout,
        version: report.version,
        selection: input.selection,
    });
    const html = renderReportSnapshot(snapshot);
    return { snapshot, html, digest: digest(canonicalValue({ snapshot, revision: input.revision, batch: input.selection.batch })) };
}

async function checkRecipient(organizationId: string, userId: string) {
    const recipient = await resolveOrganizationAccess(organizationId, userId);
    if (!recipient?.isMember || recipient.organizationId !== organizationId || recipient.userId !== userId || !recipient.permissions.report.read) throw shareDenied();
    return { ask: recipient.permissions.work.read && recipient.permissions.work.write, download: recipient.permissions.exports.run };
}
async function selectedMember(db: DBService, access: OrganizationAccess, address: string) {
    if (!canPublish(access, 'member')) throw shareDenied();
    const member = await db.reportShares.member(access.organizationId, address);
    if (!member) throw shareDenied();
    return { member, permissions: await checkRecipient(access.organizationId, member.userId) };
}
export async function shareCapabilities(db: DBService, access: OrganizationAccess, address?: string) {
    requireWorkReportStage('P4');
    const recipient = address ? (await selectedMember(db, access, address)).permissions : undefined;
    return {
        internal: canPublish(access, 'member'),
        public: canPublish(access, 'link'),
        download: access.permissions.exports.run && (recipient?.download ?? true),
        ask: recipient?.ask ?? false,
    };
}

function checkActions(access: OrganizationAccess, requested: Action[], recipient?: { ask: boolean; download: boolean }) {
    if (requested.includes('ask') && !recipient?.ask) throw shareDenied();
    if (requested.includes('download') && (!access.permissions.exports.run || recipient?.download === false)) throw shareDenied();
}

export async function storeSnapshot(db: DBService, access: OrganizationAccess, operationId: string, input: Upload, documentId: string | null) {
    requireWorkReportStage('P4');
    const { snapshot, options, revision, days } = input;
    if (!canPublish(access, options.kind)) throw shareDenied();
    const recipient = options.kind === 'member' ? await selectedMember(db, access, options.email) : undefined;
    checkActions(access, options.actions, recipient?.permissions);
    const html = renderReportSnapshot(snapshot);
    const token = randomBytes(32).toString('base64url');
    const { organizationId, userId } = access;
    const source = documentId === null ? { documentId, sourceKind: 'desktop_snapshot' as const } : { documentId, sourceKind: 'web_snapshot' as const };
    const { shareId } = await db.reportShares.createSnapshot({
        organizationId,
        userId,
        ...source,
        operationId,
        digest: uploadDigest(input),
        revision,
        version: snapshot.version,
        title: snapshot.title,
        layout: snapshot.layout,
        snapshot,
        html,
        kind: options.kind,
        memberId: recipient?.member.id ?? null,
        origin: null,
        tokenHash: digest(token),
        encryptedToken: await encrypt(token),
        passwordHash: options.kind === 'link' && options.password ? await hashPassword(options.password) : null,
        expiresAt: new Date(Date.now() + days * 86_400_000),
        grantConfig: { role: 'viewer', actions: options.actions, locale: snapshot.locale },
    });
    // A retry can have received the original share, including a rotated token.
    const grant = await requireGrant(db, organizationId, shareId);
    if (grant.sourceKind !== source.sourceKind || grant.userId !== userId || grant.documentId !== documentId) throw shareDenied();
    return { operationId, shareId, expiresAt: grant.expiresAt, grantRevision: grant.grantRevision, path: await grantPath(grant) };
}

export async function changeSnapshot(db: DBService, access: OrganizationAccess, shareId: string, input: Change, device = false, documentId?: string) {
    requireWorkReportStage('P4');
    const { organizationId, userId } = access;
    const grant = await requireGrant(db, organizationId, shareId);
    if (
        grant.sourceKind === 'document' ||
        grant.userId !== userId ||
        (device && grant.sourceKind !== 'desktop_snapshot') ||
        (documentId !== undefined && grant.documentId !== documentId)
    )
        throw shareDenied();
    if (input.action === 'copy') return { path: await grantPath(grant) };
    if (grant.grantRevision !== input.grantRevision) throw new DatabaseError('Share changed.', 409);
    const target = { organizationId, userId, documentId: grant.documentId, shareId, grantRevision: grant.grantRevision };
    if (input.action === 'rights') {
        const recipient = grant.kind === 'member' && grant.recipient ? await checkRecipient(organizationId, grant.recipient) : undefined;
        if (grant.kind === 'member' && !recipient) throw shareDenied();
        checkActions(access, input.actions, recipient);
        await db.reportShares.updateGrant(target, { grantConfig: { ...grant.grantConfig, actions: input.actions } });
        await db.reportShares.recordEvent({ shareId, actorId: userId, operation: 'rights' });
        return { ok: true };
    }
    const token = randomBytes(32).toString('base64url');
    await db.reportShares.updateGrant(target, { tokenHash: digest(token), encryptedToken: await encrypt(token) });
    await db.reportShares.recordEvent({ shareId, actorId: userId, operation: 'rotate' });
    return { path: '/report-share/' + token };
}

import type { DBService } from '@dory/database';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { GrantAction, ResultScope } from '@dory/shared/types/report-grant';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { decrypt } from '@dory/shared/utils/crypto';

import { reportEmbeds, resolvedReport } from '@/lib/work-documents/report-core';
import { canonicalValue } from '@/lib/work-documents/workspace-presentation';
import { publishableItems, projectPublication, type ReaderSelection, type ReaderControls } from '@/lib/work-documents/report-publication';
import { resolveOrganizationAccess, type OrganizationAccess } from './authz';
import { resolveBackgroundAccess } from './authz/background';

export type Grant = NonNullable<Awaited<ReturnType<DBService['reportShares']['findGrant']>>>;
export type RefreshSnapshot = { revision: number; content: WorkDocumentContent; capturedAt: Date };
export const shareDenied = () => new DatabaseError('Shared content unavailable.', 403);

export function canPublish(access: OrganizationAccess | null, kind: Grant['kind']) {
    const report = access?.permissions.report;
    const allowed = kind === 'member' || kind === 'organization' ? report?.shareInternal : report?.sharePublic;
    return Boolean(access?.isMember && report?.read && report.write && allowed);
}

export function effectiveActions(access: OrganizationAccess, actions: GrantAction[]) {
    const p = access.permissions;
    return actions.filter(action => {
        if (action === 'download') return p.exports.run;
        if (action === 'ask') return p.work.read && p.work.write;
        if (action === 'edit') return p.report.write;
        if (action === 'external' || action === 'embed') return !isDesktopRuntime() && canPublish(access, 'link');
        if (action === 'delegate') return canPublish(access, 'member');
        return action === 'subscribe';
    });
}

export async function readerActions(grant: Grant, userId: string, resolveAccess = resolveOrganizationAccess) {
    if (grant.kind !== 'member' && grant.kind !== 'organization') throw shareDenied();
    if (grant.kind === 'member' && grant.recipient !== userId) throw shareDenied();
    const access = await resolveAccess(grant.organizationId, userId);
    if (!access?.isMember || access.organizationId !== grant.organizationId || access.userId !== userId || !access.permissions.report?.read) throw shareDenied();
    return effectiveActions(access, grant.grantConfig.actions ?? []);
}

export function delegationAction(kind: Grant['kind']) {
    return kind === 'link' ? 'external' : kind === 'embed' ? 'embed' : 'delegate';
}

/** A delegation is one level only, with the same resources and a subset of the original actions. */
export async function checkPublisher(db: DBService, grant: Grant, resolveAccess = resolveOrganizationAccess) {
    const access = await resolveAccess(grant.organizationId, grant.userId);
    if (!canPublish(access, grant.kind) || access?.organizationId !== grant.organizationId || access.userId !== grant.userId) throw shareDenied();
    const { parentId, delegatedBy } = grant.grantConfig;
    // Recompute the author's ceiling on every read. Removing export permission must
    // stop downloads and attachments without invalidating a view-only grant.
    let actions = (grant.grantConfig.actions ?? []).filter(action => {
        if (action === 'download') return access.permissions.exports.run;
        if (action === 'external' || action === 'embed') return canPublish(access, 'link');
        if (action === 'delegate') return canPublish(access, 'member');
        return true;
    });
    if (parentId) {
        const parent = await db.reportShares.findGrant({ organizationId: grant.organizationId, shareId: parentId });
        if (
            parent?.sourceKind !== 'document' ||
            grant.sourceKind !== 'document' ||
            grant.kind === 'organization' ||
            !canPublish(access, parent.kind) ||
            parent.grantConfig.parentId ||
            !delegatedBy ||
            parent.documentId !== grant.documentId ||
            parent.revision !== grant.revision ||
            parent.layout !== grant.layout ||
            parent.userId !== grant.userId
        )
            throw shareDenied();
        const active = await readerActions(parent, delegatedBy, resolveAccess);
        // Losing the audience permission blocks the link. Optional actions can shrink independently.
        if (!active.includes(delegationAction(grant.kind))) throw shareDenied();
        actions = actions.filter(action => active.includes(action));
    }
    return { ...grant, actions, grantConfig: { ...grant.grantConfig, actions } };
}

export async function requireGrant(db: DBService, organizationId: string, shareId: string, resolveAccess = resolveOrganizationAccess) {
    const grant = await db.reportShares.findGrant({ organizationId, shareId });
    if (!grant) throw shareDenied();
    return checkPublisher(db, grant, resolveAccess);
}

/** The approved report defines display fields and layouts. A refresh can replace rows only. */
async function presentationSource(db: DBService, grant: Grant, refresh?: RefreshSnapshot) {
    const { organizationId, userId, documentId, revision } = grant;
    if (grant.sourceKind !== 'document' || !documentId) throw shareDenied();
    const saved = await db.workDocuments.getVersion({ organizationId, userId, documentId, revision });
    if (saved.archivedAt || saved.status !== 'ready') throw shareDenied();
    const batch = grant.grantConfig.follow ? (refresh ?? (await db.reportAutomation.latestBatch({ organizationId, documentId, revision }))) : null;
    if (!batch) return saved.content;
    if (batch.revision !== revision) throw shareDenied();
    const approved = structuredClone(resolvedReport(saved.content));
    const selected = publishableItems(approved, grant.layout).filter(item => grant.grantConfig.itemIds?.includes(item.placement.id));
    const refs = new Set(selected.flatMap(item => [item.visual.id, item.placement.binding?.sourceVisualId].filter((id): id is string => !!id)));
    const replacements = new Map<string, string>();
    for (const id of refs) {
        const visual = approved.visuals.find(v => v.id === id);
        const next = batch.content.visuals.find(v => v.id === id);
        const before = visual && approved.evidence.find(e => e.artifactId === visual.evidenceId);
        const after = next && batch.content.evidence.find(e => e.artifactId === next.evidenceId);
        if (
            !visual ||
            !next ||
            !before ||
            !after ||
            visual.type !== next.type ||
            !before.connectionId ||
            !before.sql ||
            before.connectionId !== after.connectionId ||
            before.sql !== after.sql ||
            before.sourceDatabaseName !== after.sourceDatabaseName ||
            before.sourceSchemaName !== after.sourceSchemaName ||
            canonicalValue(before.columns) !== canonicalValue(after.columns) ||
            (after.sourceArtifactId && after.sourceArtifactId !== before.artifactId) ||
            before.attachmentSource ||
            after.attachmentSource ||
            after.truncated ||
            !after.rows.length ||
            after.rowCount !== after.rows.length ||
            canonicalValue(visual.chartSpec) !== canonicalValue(next.chartSpec)
        )
            throw shareDenied();
        if (visual.chartData || next.chartData || visual.chartSpec) {
            // The refresh may replace values, never the approved series, spec, or evidence link.
            if (
                grant.grantConfig.scope ||
                !visual.chartSpec ||
                !visual.chartData ||
                !next.chartData ||
                (after.sourceArtifactId ?? after.artifactId) !== before.artifactId ||
                canonicalValue(visual.chartData.series) !== canonicalValue(next.chartData.series)
            )
                throw shareDenied();
            const { series } = visual.chartData;
            const data = next.chartData.data.map(row =>
                Object.fromEntries([
                    ['xLabel', row.xLabel],
                    ...series.map(({ key }) => {
                        const value = Object.hasOwn(row, key) ? row[key] : null;
                        if (value != null && ((typeof value !== 'number' && typeof value !== 'string') || !Number.isFinite(Number(value)))) throw shareDenied();
                        return [key, value];
                    }),
                ]),
            );
            visual.chartData = { ...visual.chartData, data };
        }
        if (replacements.has(before.artifactId) && replacements.get(before.artifactId) !== after.artifactId) throw shareDenied();
        replacements.set(before.artifactId, after.artifactId);
        before.rows = after.rows;
        before.rowCount = after.rowCount;
        before.truncated = after.truncated;
    }
    if (approved.format) approved.embeds = reportEmbeds(approved.visuals, approved.evidence);
    return approved;
}

type GrantViewOptions = { verifiedPassword?: boolean; refresh?: RefreshSnapshot; scope?: ResultScope; selection?: ReaderSelection };
export async function grantView(db: DBService, grant: Grant, options: GrantViewOptions = {}) {
    if (grant.passwordHash && !options.verifiedPassword) throw shareDenied();
    const cfg = grant.grantConfig;
    if (cfg.viewers && !options.scope) throw shareDenied();
    if (
        options.scope &&
        (!cfg.scope || options.scope.column !== cfg.scope.column || !options.scope.values.length || options.scope.values.some(value => !cfg.scope?.values.includes(value)))
    )
        throw shareDenied();
    let view: { html: string; controls: ReaderControls } | undefined;
    if (cfg.follow || options.scope || cfg.simulationId || cfg.allowFilter || options.selection) {
        if (!cfg.itemIds || cfg.parentId) throw shareDenied();
        const content = await presentationSource(db, grant, options.refresh);
        view = projectPublication(content, {
            layout: grant.layout,
            title: grant.title,
            version: grant.version,
            locale: cfg.locale ?? 'en',
            itemIds: cfg.itemIds ?? [],
            scope: options.scope ?? cfg.scope,
            allowFilter: cfg.allowFilter,
            simulationId: cfg.simulationId,
            scenario: cfg.scenario,
            selection: options.selection,
        });
    }
    if (view && Buffer.byteLength(view.html) > 2_000_000) throw shareDenied();
    const original = await db.reportShares.readSnapshot(grant.tokenHash, Boolean(grant.passwordHash), grant.grantRevision);
    if (original === undefined || (!view && !original)) throw shareDenied();
    return view ?? { html: original, controls: undefined };
}

export async function grantHtml(db: DBService, grant: Grant, options: GrantViewOptions = {}) {
    return (await grantView(db, grant, options)).html;
}

export async function grantPath(grant: Grant) {
    if (!grant.encryptedToken) throw new DatabaseError('Rotate this link before using it again.', 409);
    return '/report-share/' + (await decrypt(grant.encryptedToken));
}

// Scheduled deliveries have no HTTP session. Recheck all parties using the job's workspace.
export async function requireDeliveryGrant(db: DBService, organizationId: string, shareId: string) {
    const grant = await requireGrant(db, organizationId, shareId, resolveBackgroundAccess.bind(null, db));
    if (grant.sourceKind !== 'document') throw shareDenied();
    return grant;
}

export async function resolveShareDelivery(
    db: DBService,
    input: {
        organizationId: string;
        userId: string;
        shareId: string;
        recipientUserId?: string | null;
        recipientEmail?: string | null;
        includeContent?: boolean;
        includeAttachment?: boolean;
        refresh?: RefreshSnapshot;
    },
) {
    const resolveAccess = resolveBackgroundAccess.bind(null, db);
    const grant = await requireGrant(db, input.organizationId, input.shareId, resolveAccess);
    const { kind, documentId, revision, title, version, expiresAt, grantConfig } = grant;
    if (grant.sourceKind !== 'document' || kind === 'embed' || !grantConfig.actions?.includes('subscribe')) throw shareDenied();
    const configuringOwner = grant.userId === input.userId;
    if (!configuringOwner && !(await readerActions(grant, input.userId, resolveAccess)).includes('subscribe')) throw shareDenied();
    let canDownload = grantConfig.actions.includes('download');
    if (kind !== 'link') {
        const address = input.recipientEmail ? await db.reportShares.member(input.organizationId, input.recipientEmail.trim()) : null;
        if (input.recipientEmail && (!address || (input.recipientUserId && input.recipientUserId !== address.userId))) throw shareDenied();
        const reader = input.recipientUserId ?? address?.userId;
        if (!reader || (!configuringOwner && reader !== input.userId)) throw shareDenied();
        const allowed = await readerActions(grant, reader, resolveAccess);
        if (!allowed.includes('subscribe')) throw shareDenied();
        canDownload = allowed.includes('download');
    }
    if ((input.includeAttachment && !canDownload) || (grant.passwordHash && (input.includeAttachment || input.includeContent))) throw shareDenied();
    const html = input.includeContent ? await grantHtml(db, grant, { refresh: input.refresh }) : null;
    return { shareId: grant.id, documentId, title, version, revision, path: await grantPath(grant), html, canDownload, kind, expiresAt, follow: Boolean(grantConfig.follow) };
}

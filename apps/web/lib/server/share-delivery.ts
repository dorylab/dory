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

export type Grant = NonNullable<Awaited<ReturnType<DBService['reportShares']['findGrant']>>>;
export type RefreshSnapshot = { revision: number; content: WorkDocumentContent; capturedAt: Date };
export const shareDenied = () => new DatabaseError('Shared content unavailable.', 403);

export function canPublish(access: OrganizationAccess | null) {
    return Boolean(access?.isMember && access.permissions.report?.read && access.permissions.report.write && access.permissions.exports?.run);
}

export function effectiveActions(access: OrganizationAccess, actions: GrantAction[]) {
    const p = access.permissions;
    return actions.filter(action => {
        if (action === 'download') return p.exports.run;
        if (action === 'ask') return p.work.read && p.work.write;
        if (action === 'edit') return p.report.write;
        if (action === 'external' || action === 'embed') return !isDesktopRuntime() && canPublish(access);
        if (action === 'delegate') return canPublish(access);
        return action === 'subscribe';
    });
}

export async function readerActions(grant: Grant, userId: string) {
    if (grant.kind !== 'member' && grant.kind !== 'organization') throw shareDenied();
    if (grant.kind === 'member' && grant.recipient !== userId) throw shareDenied();
    const access = await resolveOrganizationAccess(grant.organizationId, userId);
    if (!access?.isMember || access.organizationId !== grant.organizationId || access.userId !== userId || !access.permissions.report?.read) throw shareDenied();
    return effectiveActions(access, grant.grantConfig.actions ?? []);
}

/** A delegation is one level only, with the same resources and a subset of the original actions. */
export async function checkPublisher(db: DBService, grant: Grant) {
    const access = await resolveOrganizationAccess(grant.organizationId, grant.userId);
    if (!canPublish(access) || access?.organizationId !== grant.organizationId || access.userId !== grant.userId) throw shareDenied();
    const { parentId, delegatedBy } = grant.grantConfig;
    if (!parentId) return;
    const parent = await db.reportShares.findGrant({ organizationId: grant.organizationId, shareId: parentId });
    if (!parent || parent.grantConfig.parentId || !delegatedBy || parent.documentId !== grant.documentId || parent.revision !== grant.revision || parent.userId !== grant.userId)
        throw shareDenied();
    const active = await readerActions(parent, delegatedBy);
    if (!active.includes(grant.kind === 'link' ? 'external' : grant.kind === 'embed' ? 'embed' : 'delegate') || grant.grantConfig.actions?.some(action => !active.includes(action)))
        throw shareDenied();
}

export async function requireGrant(db: DBService, organizationId: string, shareId: string) {
    const grant = await db.reportShares.findGrant({ organizationId, shareId });
    if (!grant) throw shareDenied();
    await checkPublisher(db, grant);
    return grant;
}

/** The approved report defines display fields and layouts. A refresh can replace rows only. */
async function presentationSource(db: DBService, grant: Grant, refresh?: RefreshSnapshot) {
    const { organizationId, userId, documentId, revision } = grant;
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
    const grant = await requireGrant(db, input.organizationId, input.shareId);
    const { kind, documentId, revision, title, version, expiresAt, grantConfig } = grant;
    if (kind === 'embed' || !grantConfig.actions?.includes('subscribe')) throw shareDenied();
    const configuringOwner = grant.userId === input.userId;
    if (!configuringOwner && !(await readerActions(grant, input.userId)).includes('subscribe')) throw shareDenied();
    let canDownload = grantConfig.actions.includes('download');
    if (kind !== 'link') {
        const address = input.recipientEmail ? await db.reportShares.member(input.organizationId, input.recipientEmail.trim()) : null;
        if (input.recipientEmail && (!address || (input.recipientUserId && input.recipientUserId !== address.userId))) throw shareDenied();
        const reader = input.recipientUserId ?? address?.userId;
        if (!reader || (!configuringOwner && reader !== input.userId)) throw shareDenied();
        const allowed = await readerActions(grant, reader);
        if (!allowed.includes('subscribe')) throw shareDenied();
        canDownload = allowed.includes('download');
    }
    if ((input.includeAttachment && !canDownload) || (grant.passwordHash && (input.includeAttachment || input.includeContent))) throw shareDenied();
    const html = input.includeContent ? await grantHtml(db, grant, { refresh: input.refresh }) : null;
    return { shareId: grant.id, documentId, title, version, revision, path: await grantPath(grant), html, canDownload, kind, expiresAt, follow: Boolean(grantConfig.follow) };
}

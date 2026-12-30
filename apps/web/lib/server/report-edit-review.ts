import { mergeReportDraftContent } from './report-agent-draft';
import { requireReportContentWrite, requireWorkReportStage } from '@/lib/server/work-report-rollout';
import type { NextRequest } from 'next/server';
import { getDBService, type DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkDocumentContent } from '@dory/shared/types/work-document';
import { z } from 'zod';

import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { getSessionFromRequest } from '@/lib/auth/session';
import { formatReportMetric } from '@/lib/work-documents/format';
import { reportLayoutItems } from '@/lib/work-documents/report-layout';
import { visiblePage } from '@/lib/work-documents/report-dashboard';
import { reportEvidenceGroupText } from '@/lib/work-documents/evidence-groups';

import { canWriteReport, resolveOrganizationAccess, type OrganizationAccess } from './authz';
import { validateAnalysisScope } from './work-documents';
import { assertProjectReport } from './work-project-context';
import { resolveWorkProject } from './work-projects';

const decision = z
    .object({
        action: z.enum(['approve', 'discard']),
        requestId: z.string().min(1),
        token: z.string().uuid(),
        reviewedEvidenceGroupIds: z.array(z.string().min(1).max(100)).max(200).optional(),
    })
    .strict();
type Review = Awaited<ReturnType<DBService['workDocuments']['pendingAgentEdits']>>[number];
type Target = { organizationId: string; userId: string; documentId: string };

function layoutImpact(content: WorkDocumentContent) {
    return (['document', 'dashboard', 'slides'] as const).flatMap(layout => {
        try {
            return reportLayoutItems(content, layout).items.flatMap(({ block, placement }) => {
                if (!block.visualId) return [];
                const page =
                    layout === 'dashboard' ? content.layouts?.dashboardPages?.find(item => item.id === (placement.pageId ?? content.layouts?.dashboardPages?.[0]?.id)) : undefined;
                const hidden = !!placement.hidden || (layout === 'dashboard' && !visiblePage(content, placement));
                const binding = placement.binding;
                const sources = [block.visualId, binding?.sourceVisualId, binding?.drill?.detailVisualId];
                return [{ layout, title: block.title, visualId: block.visualId, page: page?.label, hidden, sources, binding, scenario: placement.scenario }];
            });
        } catch {
            // Stale or incomplete MDX still needs a review and a discard path.
            return [];
        }
    });
}

function preview({ title, content }: { title: string; content: WorkDocumentContent }) {
    const usage = layoutImpact(content);
    return {
        title,
        filters: content.layouts?.dashboardFilters ?? [],
        body: content.body ?? content.markdown,
        visuals: content.visuals.map(({ chartData: _data, ...visual }) => {
            const source = content.evidence.find(item => item.artifactId === visual.evidenceId);
            const metric = visual.metric;
            const cells = metric ? [metric, ...(metric.items ?? []), ...(metric.comparison ? [metric.comparison] : [])] : [];
            const placements = usage.filter(item => item.sources.includes(visual.id)).map(({ sources: _sources, ...placement }) => placement);
            const values = cells.map(({ column, rowIndex }) => {
                const value = source?.rows[rowIndex]?.[column];
                let display: string | undefined;
                try {
                    if (metric) display = formatReportMetric(value, metric);
                } catch {
                    // A historical invalid currency code cannot suppress an otherwise reviewable edit.
                }
                return { column, rowIndex, value, display };
            });
            return { ...visual, placements, values };
        }),
        sources: content.evidence.map(({ artifactId, title, sql, connectionName, sourceDatabaseName, sourceSchemaName, rows, rowCount, capturedAt }) => ({
            artifactId,
            title,
            sql,
            connectionName,
            sourceDatabaseName,
            sourceSchemaName,
            rows: rows.slice(0, 3),
            rowCount,
            capturedAt,
        })),
        knowledge: content.knowledge,
        groups: (content.evidenceGroups ?? []).map(group => ({ ...group, text: reportEvidenceGroupText(content.body ?? content.markdown, group.id) })),
    };
}

function summarize({ current, draft, token, submittedAt, reasons, stale, workingProposal }: Review) {
    return {
        requestId: draft.requestId,
        token,
        submittedAt,
        reasons,
        version: current.version,
        stale: stale || current.revision !== draft.baseRevision,
        workingProposal,
        before: preview(current),
        after: preview(draft),
    };
}

export type PendingReportEdit = ReturnType<typeof summarize>;
export type ReportEditReviewItem = PendingReportEdit | { unavailable: true; requestId: string; token: string; submittedAt: string };

async function validateSourceAccess(db: DBService, target: Target, { current, draft }: Review) {
    const allowed = await validateAnalysisScope(db, target, draft.scope, 'report');
    if (draft.content.evidence.some(item => item.connectionId && !allowed.connectionIds.includes(item.connectionId))) throw new DatabaseError('Report source unavailable.', 403);
    if (!draft.scope.projectId) return;
    const session = draft.sourceChatId ? await db.chat.readSession({ ...target, sessionId: draft.sourceChatId }) : null;
    if (!session || session.archivedAt || session.projectId !== draft.scope.projectId) throw new DatabaseError('Project access changed.', 403);
    const { scope } = await resolveWorkProject(db, target, session.projectId, session.metadata?.projectSelection, draft.scope.projectRevision);
    await assertProjectReport(db, target, { ...scope, projectContextId: draft.scope.projectContextId }, { ...draft, chatId: current.chatId }, draft.sourceChatId);
}

function reviewTarget(access: OrganizationAccess | null, documentId: string): Target {
    if (!access?.isMember || !access.permissions.report?.read || !canWriteReport(access)) throw new DatabaseError('Report edit access required.', 403);
    return { organizationId: access.organizationId, userId: access.userId, documentId };
}

export async function listReportEditReviews(db: DBService, access: OrganizationAccess | null, documentId: string, requestId?: string) {
    const target = reviewTarget(access, documentId);
    const pending = await db.workDocuments.pendingAgentEdits({ ...target, requestId });
    const edits: ReportEditReviewItem[] = [];
    for (const edit of pending) {
        try {
            await validateSourceAccess(db, target, edit);
        } catch (error) {
            // Keep stale drafts individually discardable without returning source data or the access error.
            if (!(error instanceof z.ZodError || (error instanceof DatabaseError && [400, 403, 404, 409, 410].includes(error.code)))) throw error;
            edits.push({ unavailable: true, requestId: edit.draft.requestId, token: edit.token, submittedAt: edit.submittedAt });
            continue;
        }
        edits.push(summarize(edit));
    }
    return { edits: edits.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt)) };
}

export async function decideReportEdit(db: DBService, access: OrganizationAccess | null, documentId: string, body: unknown) {
    const target = reviewTarget(access, documentId);
    const input = decision.parse(body);
    const turn = { ...target, requestId: input.requestId };
    if (input.action === 'discard') {
        await db.workDocuments.cancelAgentEdit({ ...turn, token: input.token });
        return { revision: null };
    }
    requireWorkReportStage('P1');
    const [pending] = await db.workDocuments.pendingAgentEdits(turn);
    if (pending) {
        await validateSourceAccess(db, target, pending);
        requireReportContentWrite(pending.current.content, pending.draft.content, target.organizationId);
        if (pending.workingProposal) {
            const accepted = await db.workDocuments.acceptWorkingProposal({
                ...turn,
                token: input.token,
                reviewedEvidenceGroupIds: input.reviewedEvidenceGroupIds,
                merge: mergeReportDraftContent,
            });
            return { revision: null, draftRevision: accepted.draftRevision };
        }
    }
    const saved = await db.workDocuments.metrics.observeSave(target, () =>
        db.workDocuments.finishAgent({ ...turn, approvalToken: input.token, reviewedEvidenceGroupIds: input.reviewedEvidenceGroupIds }),
    );
    return { revision: saved.revision };
}

export async function reportEditReviewHttp(req: NextRequest, documentId: string) {
    try {
        const session = await getSessionFromRequest(req);
        const userId = session?.user?.id;
        const organizationId = resolveCurrentOrganizationId(session);
        if (!organizationId || !userId) throw new DatabaseError('Unauthorized.', 401);
        const access = await resolveOrganizationAccess(organizationId, userId);
        const db = await getDBService();
        if (req.method === 'GET') return Response.json(await listReportEditReviews(db, access, documentId, req.nextUrl.searchParams.get('requestId') ?? undefined));
        return Response.json(await decideReportEdit(db, access, documentId, await req.json()));
    } catch (error) {
        const status = error instanceof DatabaseError ? error.code : error instanceof z.ZodError || error instanceof SyntaxError ? 400 : 500;
        return Response.json({ error: error instanceof DatabaseError ? error.message : 'Unable to review this edit.' }, { status });
    }
}

import { addAnswerAction } from './add-answer';
import { requireWorkReportStage } from '@/lib/server/work-report-rollout';
import { allowedSources } from '../../source-access';
import { reportExploreAction } from './explore';
import { reportRefreshAction } from './refresh';
import { reportWorkspaceActions } from './workspace';
import { reportComponentRefreshAction, reportComponentSourcesAction, reportEvidenceCandidatesAction } from './evidence';
import type { ActionContext } from '@dory/actions';
import type { DBService } from '@dory/database';
import { randomUUID } from 'node:crypto';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { z } from 'zod';

import { emptyWorkContent, saveWorkDraft, validateAnalysisScope } from '@/lib/server/work-documents';
import { analysisScopeSchema, reportEvidenceGroupsSchema, reviewedEvidenceGroupIdsSchema, workVisualSchema } from '@/lib/work-documents/schema';

import { defineWebAction } from '../../define-web-action';
import { readReport, writeReport } from '../../policies';
import type { WebActionServices } from '../../types';

const contentInput = z.object({
    title: z.string().trim().min(1).max(160),
    body: z.string().max(200000),
    evidenceGroups: reportEvidenceGroupsSchema.optional(),
    reviewedEvidenceGroupIds: reviewedEvidenceGroupIdsSchema.optional(),
    visuals: z
        .array(workVisualSchema)
        .max(100)
        .describe('Component configurations keyed by id. evidenceId must be an actual accessible Artifact ID. Dory creates snapshots; never supply rows or snapshot IDs.'),
});
const documentOutput = z.object({ document: z.object({ id: z.string(), revision: z.number() }).passthrough() });
const owner = (ctx: { organizationId: string; userId: string }) => ({ organizationId: ctx.organizationId, userId: ctx.userId });
function bounded(document: Awaited<ReturnType<DBService['workDocuments']['get']>>) {
    return {
        ...document,
        content: { ...document.content, evidence: document.content.evidence.map(item => ({ ...item, rows: item.rows.slice(0, 10), previewOnly: item.rows.length > 10 })) },
    };
}
function assertScope(ctx: ActionContext<WebActionServices>, scope: AnalysisScope) {
    const allowed = allowedSources(ctx);
    if (Array.isArray(allowed) && (!scope.connectionIds.length || scope.connectionIds.some(id => !allowed.includes(id))))
        throw new DatabaseError('Report is outside the allowed data sources.', 403);
}
async function writableReport(ctx: ActionContext<WebActionServices>, documentId: string) {
    requireWorkReportStage('P1');
    const document = await ctx.services.db.workDocuments.get({ ...owner(ctx), documentId });
    assertScope(ctx, document.scope);
    if (ctx.services.agentTurn) {
        const turn = ctx.services.agentTurn;
        const work = await ctx.services.db.works.assertChatTurn({ ...owner(ctx), workId: turn.workId, requestId: turn.requestId });
        const metadata = work.metadata?.chatTurn as { reportReadOnly?: boolean; reportTarget?: { documentId?: string } } | undefined;
        if (metadata?.reportReadOnly || (metadata?.reportTarget?.documentId && metadata.reportTarget.documentId !== documentId))
            throw new DatabaseError('This turn cannot modify that report.', 403);
    }
    return document;
}
const reportCreate = defineWebAction({
    id: 'report.create',
    domain: 'report',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: contentInput.extend({ requestId: z.string().min(1).max(200), sourceWorkId: z.string().optional(), scope: analysisScopeSchema }),
    outputSchema: documentOutput,
    permissions: writeReport,
    scopes: ['write'],
    actors: ['user', 'agent', 'mcp', 'automation'],
    mcp: {
        name: 'dory_create_report',
        title: 'Create Report',
        description: 'Create an idempotent private report in restricted MDX. Use standalone Metric, Chart and DataTable tags with source="visual-id".',
    },
    audit: { allowInputFields: ['requestId', 'sourceWorkId'] },
    handler: async (ctx, input) => {
        requireWorkReportStage('P1');
        if (ctx.services.agentTurn) throw new DatabaseError('Use the turn-bound createWorkReport or dory_finish_work report tool in the built-in Work.', 409);
        const db = ctx.services.db;
        const target = owner(ctx);
        const scope = await validateAnalysisScope(db, target, input.scope, 'report');
        assertScope(ctx, scope);
        if (input.sourceWorkId && !ctx.access.permissions.work?.read) throw new DatabaseError('Work access denied.', 403);
        const run = input.sourceWorkId ? await db.works.getById({ ...target, workId: input.sourceWorkId }) : null;
        if (input.sourceWorkId && !run) throw new DatabaseError('Source Work unavailable.', 404);
        const document = await db.workDocuments.create({
            ...target,
            creationKey: `report:${input.requestId}`,
            title: input.title,
            chatId: typeof run?.metadata?.chatId === 'string' ? run.metadata.chatId : null,
            scope,
            content: { ...emptyWorkContent(undefined, target.organizationId), sourceWorkId: input.sourceWorkId },
        });
        assertScope(ctx, document.scope);
        if (document.revision > 1) return { document: bounded(document) };
        return {
            document: bounded(
                await saveWorkDraft(db, {
                    ...target,
                    documentId: document.id,
                    expectedRevision: document.revision,
                    source: 'agent',
                    draft: {
                        title: input.title,
                        markdown: input.body,
                        body: input.body,
                        format: 'restricted-mdx',
                        visuals: input.visuals,
                        evidenceGroups: input.evidenceGroups,
                        reviewedEvidenceGroupIds: input.reviewedEvidenceGroupIds,
                        status: 'ready',
                    },
                }),
            ),
        };
    },
});
const reportGet = defineWebAction({
    id: 'report.get',
    domain: 'report',
    kind: 'query',
    risk: 'read',
    inputSchema: z.object({ documentId: z.string().min(1), publicationId: z.string().optional(), revision: z.number().int().positive().optional() }),
    outputSchema: documentOutput,
    permissions: readReport,
    scopes: ['query:read'],
    actors: ['user', 'agent', 'mcp', 'automation'],
    mcp: {
        name: 'dory_get_report',
        title: 'Read Report',
        description: 'Read a private report, diagnostics, revision and bounded evidence preview. Select a saved revision to read a historical version.',
    },
    handler: async (ctx, input) => {
        const target = { ...owner(ctx), documentId: input.documentId };
        if (input.publicationId) throw new DatabaseError('REPORT_VERSION_REMOVED', 410);
        const document = input.revision ? await ctx.services.db.workDocuments.getVersion({ ...target, revision: input.revision }) : await ctx.services.db.workDocuments.get(target);
        assertScope(ctx, document.scope);
        return { document: bounded(document) };
    },
});
const reportUpdate = defineWebAction({
    id: 'report.update',
    domain: 'report',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    inputSchema: contentInput.extend({ documentId: z.string().min(1), expectedRevision: z.number().int().positive() }),
    outputSchema: documentOutput,
    permissions: writeReport,
    scopes: ['write'],
    actors: ['user', 'agent', 'mcp', 'automation'],
    mcp: {
        name: 'dory_update_report',
        title: 'Update Report',
        description:
            'Propose MDX and component changes at expectedRevision. Read again on conflict. If document.pendingReview is true the original is unchanged until a person approves in Report.',
    },
    audit: { allowInputFields: ['documentId', 'expectedRevision'] },
    handler: async (ctx, input) => {
        await writableReport(ctx, input.documentId);
        if (ctx.services.agentTurn) throw new DatabaseError('Use the turn-bound updateWorkReport or dory_finish_work report tool in the built-in Work.', 409);
        if (ctx.actor.type !== 'user' && input.reviewedEvidenceGroupIds?.length) throw new DatabaseError('Only a person can mark evidence as reviewed.', 403);
        const external = ctx.actor.type !== 'user';
        const requestId = external ? 'external:' + randomUUID() : undefined;
        const result = await saveWorkDraft(ctx.services.db, {
            ...owner(ctx),
            documentId: input.documentId,
            expectedRevision: input.expectedRevision,
            source: external ? 'agent' : 'user',
            requestId,
            draft: {
                title: input.title,
                markdown: input.body,
                body: input.body,
                format: 'restricted-mdx',
                visuals: input.visuals,
                evidenceGroups: input.evidenceGroups,
                reviewedEvidenceGroupIds: input.reviewedEvidenceGroupIds,
                status: 'ready',
            },
        });
        const saved = requestId ? await ctx.services.db.workDocuments.finishAgent({ ...owner(ctx), documentId: input.documentId, requestId }) : result;
        return { document: bounded(saved) };
    },
});
export const reportActions = [
    reportCreate,
    reportGet,
    reportUpdate,
    addAnswerAction,
    reportExploreAction,
    reportRefreshAction,
    reportComponentRefreshAction,
    reportComponentSourcesAction,
    reportEvidenceCandidatesAction,
    ...reportWorkspaceActions,
];

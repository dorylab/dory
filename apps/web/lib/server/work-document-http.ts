import { isPluginConnection } from '@getdory/app-protocol';
import type { NextRequest } from 'next/server';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { refreshMaintenance } from './maintenance';
import { getDBService } from '@dory/database';
import { reportWorkspaceRunId } from '@dory/shared/types/report-updates';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { z } from 'zod';

import { resolveAgentWorkspaceTarget } from '@/lib/agent-runs/workspace-url';
import { resolveCurrentOrganizationId } from '@/lib/auth/current-organization';
import { getSessionFromRequest } from '@/lib/auth/session';
import { canReadWork, resolveOrganizationAccess } from '@/lib/server/authz';
import { parseWorkRevision } from '@/lib/work-documents/revision';
import { getApiLocale } from '@/app/api/utils/i18n';
import { workDraftSchema } from '@/lib/work-documents/schema';

import { getRunReportStatus, startRunReport } from './run-report-generation';
import { deployedWorkProvider, listWorkModels } from './work-model-selection';
import { listAgentWorks } from './agent-works';
import { assertDocumentWrite, saveWorkDraft } from './work-documents';
import { listWorkSources } from './work-sources';
import { unifiedReportWritesEnabled } from './work-report-rollout';

export async function documentHttp(req: NextRequest, documentId?: string) {
    try {
        const session = await getSessionFromRequest(req);
        const userId = session?.user?.id;
        const organizationId = resolveCurrentOrganizationId(session);
        if (!userId || !organizationId) throw new DatabaseError('Unauthorized.', 401);
        const owner = { userId, organizationId };
        const access = await resolveOrganizationAccess(organizationId, userId);
        if (!access?.isMember || !access.permissions.report?.read) throw new DatabaseError('Forbidden.', 403);
        const db = await getDBService();
        const search = new URL(req.url).searchParams;
        if (search.has('export') && !access.permissions.exports.run) throw new DatabaseError('Export access denied.', 403);
        if (req.method === 'GET') {
            const runId = search.get('runId');
            if (!documentId && runId) {
                if (!access.permissions.work?.read && !access.permissions.runHistory?.read) throw new DatabaseError('Run access denied.', 403);
                return Response.json(await getRunReportStatus(db, { ...owner, workId: runId }));
            }
            if (documentId) {
                const target = { ...owner, documentId };
                const revision = parseWorkRevision(search.get('revision'));
                if (search.has('publication')) throw new DatabaseError('REPORT_VERSION_REMOVED', 410);
                const [document, versions] = await Promise.all([
                    revision === undefined ? db.workDocuments.get(target) : db.workDocuments.getVersion({ ...target, revision }),
                    db.workDocuments.versions(target),
                ]);
                if (!versions.length) throw new DatabaseError('Report generation has not completed.', 409);
                workDraftSchema.parse({ title: document.title, markdown: document.content.markdown, visuals: document.content.visuals, status: document.status });
                // Older reports may carry their originating run only on their evidence.
                const evidenceRuns = new Set(document.content.evidence.map(item => item.runId).filter(Boolean));
                const workId = document.content.sourceWorkId ?? (evidenceRuns.size === 1 ? [...evidenceRuns][0] : null);
                const snapshot = workId && canReadWork(access) ? await db.works.getSnapshot({ ...owner, workId }) : null;
                const targetWorkspace = snapshot && resolveAgentWorkspaceTarget(snapshot);
                const fallbackConnection = document.scope.connectionIds.find(id => !isPluginConnection(id));
                const workspace =
                    snapshot && targetWorkspace?.connectionId && !isPluginConnection(targetWorkspace.connectionId)
                        ? { workId: snapshot.work.workId, ...targetWorkspace }
                        : fallbackConnection
                          ? { workId: snapshot?.work.workId ?? reportWorkspaceRunId(documentId), connectionId: fallbackConnection }
                          : null;
                if (!revision && !search.has('export') && req.headers.get('x-dory-report-view') === 'standalone') {
                    await db.workDocuments.metrics.record('opened', target);
                }
                return Response.json({
                    document,
                    versions,
                    workspace,
                    editorOwnerId: userId,
                    unifiedWrites: unifiedReportWritesEnabled(organizationId, !document.content.layouts?.unified),
                });
            }
            return Response.json({
                documents: await db.workDocuments.list({
                    ...owner,
                    query: search.get('q') ?? undefined,
                    connectionId: search.get('connectionId') ?? undefined,
                    chatId: search.get('chatId') ?? undefined,
                    archived: search.get('archived') === 'true',
                    archiveState: z
                        .enum(['active', 'archived', 'all'])
                        .optional()
                        .parse(search.get('archiveState') ?? undefined),
                }),
            });
        }
        if (!documentId && req.method === 'POST') {
            await assertDocumentWrite(owner);
            if (!access.permissions.work?.write) throw new DatabaseError('Work access denied.', 403);
            const input = z.object({ runId: z.string().min(1) }).parse(await req.json());
            const generation = await startRunReport(db, { ...owner, workId: input.runId }, req);
            return Response.json(generation, { status: generation.status === 'running' ? 202 : 200 });
        }
        if (!documentId) throw new DatabaseError('Missing document ID.', 400);
        const input = z
            .discriminatedUnion('action', [
                z.object({ action: z.literal('save'), expectedRevision: z.number().int().positive(), draft: workDraftSchema }),
                z.object({ action: z.literal('restore'), expectedRevision: z.number().int().positive(), revision: z.number().int().positive() }),
                z.object({ action: z.literal('archive'), archived: z.boolean() }),
                z.object({ action: z.literal('rename'), title: z.string().trim().min(1).max(160), expectedRevision: z.number().int().positive() }),
            ])
            .parse(await req.json());
        await assertDocumentWrite(owner, input.action === 'archive' ? 'archive' : 'write');
        const target = { ...owner, documentId };
        const document =
            input.action === 'save'
                ? await db.workDocuments.metrics.observeSave(target, () => saveWorkDraft(db, { ...target, ...input, source: 'user' }))
                : input.action === 'restore'
                  ? await db.workDocuments.restore({ ...target, ...input })
                  : input.action === 'rename'
                    ? await db.workDocuments.rename({ ...target, ...input })
                    : await db.workDocuments.archive({ ...target, archived: input.archived });
        if (input.action === 'archive' && input.archived && isDesktopRuntime()) {
            refreshMaintenance('shareRevocations');
            const pendingRevocation = (await db.reportShares.devices.tasks(target)).some(task => task.state === 'revoking');
            return Response.json({ document, pendingRevocation });
        }
        return Response.json({ document });
    } catch (error) {
        return Response.json(
            { error: error instanceof z.ZodError ? error.issues.map(issue => issue.message).join('; ') : error instanceof Error ? error.message : 'Request failed.' },
            { status: error instanceof z.ZodError ? 400 : error instanceof DatabaseError ? error.code : 500 },
        );
    }
}

export async function dataAgentHttp(req: NextRequest) {
    try {
        const session = await getSessionFromRequest(req);
        const userId = session?.user?.id;
        const organizationId = resolveCurrentOrganizationId(session);
        if (!userId || !organizationId) throw new DatabaseError('Unauthorized.', 401);
        const access = await resolveOrganizationAccess(organizationId, userId);
        if (!canReadWork(access)) throw new DatabaseError('Forbidden.', 403);
        const db = await getDBService();
        const view = new URL(req.url).searchParams.get('view');
        if (view === 'deployed-work-models') return Response.json({ provider: await deployedWorkProvider(db, organizationId) });
        if (view === 'ai-models') {
            return Response.json(await listWorkModels(db, organizationId, userId));
        }
        const [connections, models, sessions, locale, projects] = await Promise.all([
            listWorkSources(db, access),
            access?.permissions.knowledge?.read && access.permissions.connection.read ? db.knowledge.listModels({ organizationId, forAnalysis: true }) : [],
            db.chat.listSessions({ organizationId, userId, type: 'global', includeArchived: false }),
            getApiLocale(),
            db.workProjects.list({ organizationId, userId }),
        ]);
        return Response.json({
            projects,
            works: await listAgentWorks(db, { organizationId, userId }, sessions, locale),
            connections,
            models: models
                .filter(model => !access?.sourceScope || (model.dataSources.length > 0 && model.dataSources.every(s => access.sourceScope!.read.includes(s.connectionId))))
                .map(model => ({ id: model.id, name: model.name, connectionIds: model.dataSources.map(source => source.connectionId) })),
            sessions: sessions.map(item => ({
                id: item.id,
                title: item.title,
                type: item.type,
                connectionId: item.connectionId,
                activeDatabase: item.activeDatabase,
                workModelConfigId: item.settings?.workModelConfigId ?? null,
                workModelId: item.settings?.workModelId ?? null,
                workReasoningEffort: item.settings?.workReasoningEffort ?? null,
                projectId: item.projectId ?? null,
                projectSelection: item.metadata?.projectSelection ?? null,
                projectRevision: item.metadata?.projectRevision ?? null,
                scope: item.metadata?.analysisScope ?? null,
                createdAt: item.createdAt,
                updatedAt: item.updatedAt,
                lastMessageAt: item.lastMessageAt,
            })),
        });
    } catch (error) {
        return Response.json({ error: error instanceof Error ? error.message : 'Request failed.' }, { status: error instanceof DatabaseError ? error.code : 500 });
    }
}

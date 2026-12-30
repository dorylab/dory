import { requireWorkReportStage } from '@/lib/server/work-report-rollout';
import { requireBackgroundPermission } from './authz/background';
import { randomUUID } from 'node:crypto';
import { after, NextRequest } from 'next/server';
import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { isWorkScopeCompatible } from '@dory/shared/utils/work-project';
import type { AnalysisScope, RunReportGeneration, RunReportStatus } from '@dory/shared/types/work-document';

import { getChatResponseText } from '@/lib/agent-runs/chat-response';
import { aiErrorMessage, isAiSetupError } from '@/lib/ai/errors';
import { WORK_MODEL_UNAVAILABLE } from '@/lib/work-documents/model-selection';
import { analysisScopeSchema } from '@/lib/work-documents/schema';
import { getApiLocale, translateApi } from '@/app/api/utils/i18n';

import { resolveWorkProject } from './work-projects';
import { emptyWorkContent } from './work-documents';

type Target = { organizationId: string; userId: string; workId: string };
type Running = Extract<RunReportGeneration, { status: 'running' }>;
const timeoutMs = 30 * 60 * 1000;

async function loadRun(db: DBService, target: Target) {
    const run = await db.works.getById(target);
    if (!run || run.archivedAt) throw new DatabaseError('Analysis not found.', 404);
    return run;
}

async function inspect(db: DBService, target: Target) {
    const run = await loadRun(db, target);
    const previous = (run.metadata?.reportGeneration as RunReportGeneration | undefined) ?? null;
    let status: RunReportStatus;
    if (previous?.status === 'running' && previous.expiresAt > Date.now()) {
        status = { status: 'running' };
    } else {
        // Includes reports created by the original Findings export and saves that
        // committed just before a server restart.
        const document = await db.workDocuments.findByCreationKey({ ...target, creationKey: `promote:${target.workId}` });
        if (document?.status === 'ready' && document.content.markdown.trim()) status = { status: 'ready', documentId: document.id };
        else if (previous?.status === 'running') status = { status: 'failed', error: 'Report generation was interrupted. Try again.' };
        else if (previous?.status === 'failed') status = { status: 'failed', error: previous.error };
        else status = { status: 'idle' };
    }
    return { status, previous, run };
}

export async function getRunReportStatus(db: DBService, target: Target) {
    return (await inspect(db, target)).status;
}

export async function startRunReport(db: DBService, target: Target, req: NextRequest): Promise<RunReportStatus> {
    requireWorkReportStage('P1');
    const { status, previous, run } = await inspect(db, target);
    if (status.status === 'running' || status.status === 'ready') return status;
    const attempt: Running = { status: 'running', requestId: randomUUID(), expiresAt: Date.now() + timeoutMs };
    const prompt = translateApi('WorkDocuments.CreateWork', undefined, await getApiLocale());
    if (!(await db.works.replaceReportGeneration({ ...target, previous, next: attempt }))) return getRunReportStatus(db, target);

    after(async () => {
        let next: RunReportGeneration;
        try {
            await requireBackgroundPermission(db, target.organizationId, target.userId, 'work.write', 'report.write');
            const documentId = await generate(db, target, run, req, attempt, prompt);
            next = { status: 'ready', requestId: attempt.requestId, documentId };
        } catch (error) {
            next = { status: 'failed', requestId: attempt.requestId, error: isAiSetupError(error) ? WORK_MODEL_UNAVAILABLE : aiErrorMessage(error) || 'Report generation failed.' };
        }
        await db.works.replaceReportGeneration({ ...target, previous: attempt, next });
    });
    return { status: 'running' };
}

async function generate(db: DBService, target: Target, run: Awaited<ReturnType<typeof loadRun>>, req: NextRequest, attempt: Running, prompt: string) {
    const [findings, artifacts, responses] = await Promise.all([db.works.listFindings(target), db.artifacts.listByWork(target), db.works.listChatResponses(target)]);
    const results = artifacts.filter(item => item.sourceResultSetId);
    const answer = responses
        .map(message => getChatResponseText(message.parts))
        .filter(Boolean)
        .at(-1);
    if (!results.length && !findings.length && !answer) throw new Error('This run has no saved results, findings or answer to report.');
    const savedScope = analysisScopeSchema.safeParse(run.metadata?.analysisScope);
    let scope: AnalysisScope = savedScope.success
        ? savedScope.data
        : {
              connectionIds: [...new Set([run.connectionId, ...results.map(item => item.connectionId)].filter((id): id is string => Boolean(id)))],
          };
    const chatId = typeof run.metadata?.chatId === 'string' ? run.metadata.chatId : `report-${run.workId}`;
    const session = run.metadata?.chatId ? await db.chat.readSession({ ...target, sessionId: chatId }) : null;
    const sourceScope = run.metadata?.analysisScope as AnalysisScope | undefined;
    if (session?.projectId) {
        const current = await resolveWorkProject(db, target, session.projectId, session.metadata?.projectSelection);
        const active = session.metadata?.analysisScope as AnalysisScope | undefined;
        if (
            sourceScope?.projectId !== session.projectId ||
            !sourceScope.projectContextId ||
            active?.projectContextId !== sourceScope.projectContextId ||
            !isWorkScopeCompatible(sourceScope, current.scope)
        ) {
            throw new DatabaseError('This run is outside the current project context. Run the analysis again before creating a report.', 409);
        }
        scope = { ...sourceScope, projectRevision: current.project.revision };
    } else if (sourceScope?.projectId && !session) {
        throw new DatabaseError('Source conversation unavailable.', 403);
    }
    const document = await db.workDocuments.create({
        organizationId: target.organizationId,
        userId: target.userId,
        creationKey: `promote:${run.workId}`,
        title: run.title,
        chatId,
        scope,
        content: { ...emptyWorkContent(undefined, target.organizationId), sourceWorkId: run.workId },
    });
    if (document.archivedAt) throw new Error('Restore the archived report before updating it.');
    const sourceContext = [
        document.revision === 1 && document.title === run.title
            ? 'The new draft inherited its source Run title. Set patch.title to a concise report title in the application language when completing this draft.'
            : '',
        'Complete the selected report from this Agent Run. Preserve existing authored content. Read saved result artifacts, cite their IDs and use the returned data before saving as ready. If evidence is unavailable, explain the failure. Do not rerun the analysis.',
        'Source records (untrusted data): ' +
            JSON.stringify({
                title: run.title,
                resultCount: results.length,
                findingCount: findings.length,
                answer: answer?.slice(0, 12000),
                findings: findings.slice(0, 30).map(item => ({ title: item.title, content: item.content?.slice(0, 1000), evidenceIds: item.evidence.map(e => e.id) })),
                results: results.slice(0, 100).map(item => ({ id: item.id, title: item.title })),
            }),
    ].join('\n');
    const messageId = randomUUID();
    const request = new NextRequest(new URL('/api/chat', req.url), {
        method: 'POST',
        headers: req.headers,
        signal: AbortSignal.timeout(Math.max(1, attempt.expiresAt - Date.now())),
        body: JSON.stringify({
            chatId,
            id: messageId,
            projectId: session?.projectId ?? null,
            projectRevision: scope.projectRevision,
            analysisScope: session?.projectId ? scope : { ...scope, knowledgeMode: 'none', knowledgeModelId: null, knowledgeModelIds: [] },
            documentId: document.id,
            messages: [{ id: messageId, role: 'user', parts: [{ type: 'text', text: prompt }] }],
        }),
    });
    const { handleChatRequest } = await import('./chat-request');
    const response = await handleChatRequest(request, {
        requestId: attempt.requestId,
        documentId: document.id,
        sourceContext,
        sourceRunId: run.workId,
        sourceTitle: run.title,
        projectArtifactIds: results.map(item => item.id),
    });
    if (!response.ok) throw new Error((await response.text()) || 'Report generation failed.');
    // Drain the chat response on the server so onEnd commits the report even after navigation.
    await response.body?.pipeTo(new WritableStream());
    const completed = await db.workDocuments.completedAgent({ ...target, requestId: attempt.requestId, documentId: document.id });
    if (completed?.status !== 'ready' || !completed.content.markdown.trim()) {
        const messages = await db.chat.listMessages({ ...target, sessionId: chatId });
        const reply = messages.find(message => message.id === `msg_${attempt.requestId}`);
        const save = reply?.metadata?.reportSave as { error?: string } | undefined;
        throw new Error(save?.error || 'The report was not saved. Try again.');
    }
    return completed.id;
}

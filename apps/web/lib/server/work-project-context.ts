import type { DBService } from '@dory/database';
import type { ChatMessageRecord } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { AnalysisScope, WorkDocumentContent } from '@dory/shared/types/work-document';
import { getAnalysisKnowledgeModelIds, isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { isWorkScopeCompatible } from '@dory/shared/utils/work-project';

import { parseAgentAssetRef } from './agent-assets';
import type { OrganizationAccess } from './authz';

type Owner = { organizationId: string; userId: string };

/** Each context has its own run so a reset also isolates checkpoints, findings, tools and evidence. */
export function projectHistory(history: ChatMessageRecord[], scope: AnalysisScope, requestId: string) {
    const previous = history
        .slice()
        .reverse()
        .find(item => item.role === 'user')?.metadata?.projectScope as AnalysisScope | undefined;
    const reuse = previous?.projectContextId && previous.projectId === scope.projectId && isWorkScopeCompatible(previous, scope);
    const contextId = reuse ? previous.projectContextId! : requestId;
    const start = reuse ? history.findIndex(item => item.role === 'user' && item.metadata?.projectContextId === contextId) : -1;
    const messages = start < 0 ? [] : history.slice(start).filter(item => item.metadata?.projectContextId === contextId);
    return { contextId, messages, reset: history.length > 0 && !messages.length };
}

// A quoted Work can be moved or archived after it was referenced. Do not replay its cached
// snapshot, or an answer derived from it, into a project it no longer belongs to.
export async function loadProjectHistory(
    db: DBService,
    owner: Owner,
    scope: AnalysisScope,
    requestId: string,
    chatId: string | undefined,
    access: Pick<OrganizationAccess, 'permissions'>,
) {
    const history = chatId ? await db.chat.listMessages({ ...owner, sessionId: chatId }) : [];
    const context = projectHistory(history, scope, requestId);
    const reset = { contextId: requestId, messages: [], reset: true };
    const referencedSessions = new Set<string>();
    for (const message of context.messages) {
        if (message.role !== 'user') continue;
        const saved = message.metadata?.projectScope as AnalysisScope | undefined;
        if ((saved?.projectArtifactIds?.length && !access.permissions.artifact?.read) || (saved?.projectReportIds?.length && !access.permissions.report?.read)) return reset;
        const ids = message.metadata?.projectReferenceSessions;
        if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string' && id !== chatId) referencedSessions.add(id);
    }
    for (const sessionId of referencedSessions) {
        const session = await db.chat.readSession({ ...owner, sessionId });
        if (!session || session.archivedAt || session.projectId !== scope.projectId) return reset;
    }
    return context;
}

export function promptScope({ connectionMode, connectionIds, databasesByConnection, knowledgeMode, knowledgeModelIds, knowledgeModelId }: AnalysisScope) {
    return { connectionMode, connectionIds, databasesByConnection, knowledgeMode, knowledgeModelIds, knowledgeModelId };
}

export function projectKnowledgeAllowed(scope: AnalysisScope, ref: string) {
    if (!scope.projectId) return true;
    try {
        const source = parseAgentAssetRef(ref);
        return source.kind !== 'artifact' && getAnalysisKnowledgeModelIds(scope).includes(source.knowledgeModelId);
    } catch {
        return false;
    }
}

export async function assertProjectSession(db: DBService, owner: Owner, scope: AnalysisScope, sessionId: unknown) {
    if (!scope.projectId) return;
    const session = typeof sessionId === 'string' && sessionId ? await db.chat.readSession({ ...owner, sessionId }) : null;
    if (!session || session.projectId !== scope.projectId || session.archivedAt) throw new DatabaseError('Resource is outside this project.', 403);
    return session.id;
}

export async function assertProjectReport(
    db: DBService,
    owner: Owner,
    scope: AnalysisScope,
    document: { chatId: string | null; scope: AnalysisScope; content: WorkDocumentContent },
    chatId: string | null,
) {
    if (!scope.projectId) return;
    await assertProjectSession(db, owner, scope, document.chatId);
    if (
        !isWorkScopeCompatible(document.scope, scope) ||
        document.content.knowledge.some(item => !projectKnowledgeAllowed(scope, item.ref)) ||
        document.content.evidence.some(item =>
            item.attachmentSource
                ? document.chatId !== chatId || document.scope.projectContextId !== scope.projectContextId
                : !item.connectionId || !scope.connectionIds.includes(item.connectionId) || !isAnalysisDatabaseAllowed(scope, item.connectionId, item.sourceDatabaseName),
        )
    ) {
        throw new DatabaseError('Report uses resources outside the current project selection.', 403);
    }
}

export async function assertProjectArtifact(db: DBService, owner: Owner, scope: AnalysisScope, artifact: Awaited<ReturnType<DBService['artifacts']['get']>>) {
    if (!scope.projectId) return;
    const workId = artifact.workId ?? artifact.agentRunId;
    const work = workId ? await db.works.getById({ ...owner, workId }) : null;
    if (
        !work ||
        work.archivedAt ||
        work.metadata?.source !== 'internal_chat' ||
        !artifact.resultSet ||
        artifact.resultSet.attachmentSource ||
        !artifact.connectionId ||
        !scope.connectionIds.includes(artifact.connectionId) ||
        !isAnalysisDatabaseAllowed(scope, artifact.connectionId, artifact.resultSet.sourceDatabaseName)
    ) {
        throw new DatabaseError('Result is outside the current project selection.', 403);
    }
    return assertProjectSession(db, owner, scope, work.metadata.chatId);
}

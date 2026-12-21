import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ReportResultPointer } from '@dory/shared/types/report-updates';
import type { WorkDocumentView } from '@dory/shared/types/work-document';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';

export async function verifiedResult(
    db: DBService,
    owner: { organizationId: string; userId: string },
    canReadConnection: boolean,
    document: Pick<WorkDocumentView, 'id' | 'scope' | 'content'>,
    workId: string,
    result: ReportResultPointer,
) {
    const artifact = await db.artifacts.get({ ...owner, artifactId: 'artifact_' + result.resultSetId });
    const origin = artifact.workspaceTarget,
        set = artifact.resultSet;
    if (
        !set ||
        set.id !== result.resultSetId ||
        !origin ||
        origin.connectionId !== result.connectionId ||
        origin.tabId !== result.tabId ||
        origin.sessionId !== result.sessionId ||
        origin.setIndex !== result.setIndex ||
        (origin.mode === 'agent' ? origin.workId !== workId : artifact.createdByActorId !== owner.userId && !document.content.evidence.some(e => e.artifactId === artifact.id))
    )
        throw new DatabaseError('The result does not belong to this workspace.', 403);
    if (
        origin.mode === 'sql' &&
        !document.content.evidence.some(e => e.artifactId === artifact.id) &&
        !(await db.tabState.loadTabState(result.tabId, owner.userId, origin.connectionId, workId))
    )
        throw new DatabaseError('The result tab belongs to another workspace.', 403);
    if (
        !canReadConnection ||
        !document.scope.connectionIds.includes(origin.connectionId) ||
        !isAnalysisDatabaseAllowed(document.scope, origin.connectionId, set.sourceDatabaseName) ||
        !(await db.connections.getById(owner.organizationId, origin.connectionId))
    )
        throw new DatabaseError('The result source is outside the report scope.', 403);
    if (
        set.status !== 'success' ||
        set.limited ||
        set.dataAvailability !== 'full' ||
        (set.sql ?? '').trim() !== result.sql.trim() ||
        (set.sourceDatabaseName ?? null) !== result.database
    )
        throw new DatabaseError('The result is unavailable or no longer matches the query.', 409);
    const session = await db.resultSets.getQuerySession({ ...owner, sessionId: origin.sessionId });
    if (session?.status !== 'success') throw new DatabaseError('The execution did not complete successfully.', 409);
    return { artifact, origin, set };
}

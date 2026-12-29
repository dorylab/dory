import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { SqlHandoffEvidence } from '@dory/shared/types/sql-handoff';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import { getAnalysisKnowledgeModelIds, isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { z } from 'zod';
import { isPluginConnection } from '@getdory/app-protocol';
import { analysisScopeSchema } from '@/lib/work-documents/schema';
import type { OrganizationAccess } from './authz/types';

type Owner = { organizationId: string; userId: string };
type Handoff = Owner & { chatId: string; projectId: string | null; evidence: SqlHandoffEvidence };
export const taskContext = z.object({
    scope: analysisScopeSchema,
    workModelConfigId: z.string().nullish(),
    workModelId: z.string().nullish(),
    locale: z.string(),
    provider: z.string().nullish(),
    model: z.string().nullish(),
});

function denied(): never {
    throw new DatabaseError('SQL handoff unavailable in the current scope.', 403);
}

export function assertHandoffScope(scope: AnalysisScope, evidence: SqlHandoffEvidence) {
    if (scope.knowledgeMode === 'none' || scope.connectionMode === 'none' || !evidence.items.length) denied();
    for (const { result } of evidence.items) {
        if (!scope.connectionIds.includes(result.connectionId) || !isAnalysisDatabaseAllowed(scope, result.connectionId, result.database)) denied();
    }
}

// Check the immutable scope at submission AND today's permissions and selection.
// A project or session move cannot turn a private suggestion into a workspace-wide one.
export async function proposalAccess(
    db: DBService,
    owner: Owner,
    access: Pick<OrganizationAccess, 'organizationId' | 'userId' | 'isMember' | 'sourceScope' | 'permissions'> | null | undefined,
    handoff: Handoff,
    context: Record<string, unknown>,
    allowed?: string[] | null,
) {
    const { organizationId, userId } = owner;
    if (
        !access?.isMember ||
        access.organizationId !== organizationId ||
        access.userId !== userId ||
        userId !== handoff.userId ||
        organizationId !== handoff.organizationId ||
        !access.permissions.work?.read ||
        !access.permissions.knowledge?.read ||
        !access.permissions.connection?.read ||
        !access.permissions.data?.read ||
        (handoff.evidence.source === 'report' && !access.permissions.report?.read)
    )
        denied();
    const session = await db.chat.readSession({ ...owner, sessionId: handoff.chatId });
    if (!session || session.archivedAt || session.type !== 'global' || (session.projectId ?? null) !== handoff.projectId) denied();
    const scopes: AnalysisScope[] = [taskContext.parse(context).scope, analysisScopeSchema.parse(session.metadata?.analysisScope)];
    if (handoff.projectId) {
        const project = await db.workProjects.get({ ...owner, projectId: handoff.projectId });
        scopes.push({
            connectionIds: project.connectionIds,
            databasesByConnection: project.databasesByConnection,
            knowledgeMode: 'manual',
            knowledgeModelIds: project.knowledgeModelIds,
        });
    }
    for (const scope of scopes) assertHandoffScope(scope, handoff.evidence);
    const permitted = (id: string) => (!access.sourceScope || access.sourceScope.read.includes(id)) && (!allowed || allowed.includes(id));
    const ids = new Set(handoff.evidence.items.map(({ result }) => result.connectionId));
    const available = new Set((await db.connections.list(organizationId)).map(row => row.connection.id));
    if ([...ids].some(isPluginConnection)) {
        const { knowledgePlugins } = await import('./apps/work-agent');
        for (const source of await knowledgePlugins(db, access)) available.add(source.id);
    }
    for (const id of ids) if (!permitted(id) || !available.has(id)) denied();
    const targets = await Promise.all(
        [...ids].map(async connectionId => {
            const models = await db.knowledge.listModels({ organizationId, connectionId });
            return [
                connectionId,
                models.filter(
                    m =>
                        m.dataSources.some(ds => ds.connectionId === connectionId) &&
                        m.dataSources.every(ds => permitted(ds.connectionId)) &&
                        scopes.every(s => s.knowledgeMode !== 'manual' || getAnalysisKnowledgeModelIds(s).includes(m.id)),
                ),
            ] as const;
        }),
    );
    return new Map(targets);
}

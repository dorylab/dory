import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { AnalysisScope } from '@dory/shared/types/work-document';
import type { WorkProject } from '@dory/shared/types/work-project';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { isWorkScopeCompatible, resolveProjectSelection } from '@dory/shared/utils/work-project';
import { isPluginConnection } from '@getdory/app-protocol';
import { z } from 'zod';

import { withOrganizationPermission } from '@/app/api/utils/with-organization-handler';
import { type DoryToolOperationContext, listDatabasesOperation } from '@/lib/ai/tools/dory-tool-operations';
import type { ReferenceOption } from '@/lib/chat-context/mentions';
import { analysisScopeSchema } from '@/lib/work-documents/schema';

import { canReadWork, type OrganizationAccess } from './authz';
import { validateAnalysisScope } from './work-documents';

type Owner = { organizationId: string; userId: string };
const resourceId = z.string().trim().min(1).max(512);
export const workProjectFields = z.object({
    name: z.string().trim().min(1).max(120),
    instructions: z.string().trim().max(8000),
    connectionIds: z.array(resourceId).max(12),
    databasesByConnection: z.record(
        resourceId.refine(id => !isPluginConnection(id), 'Plugin data sources can only be selected as a whole connection.'),
        z.array(z.string().min(1)).min(1),
    ),
    knowledgeModelIds: z.array(resourceId),
});

export const projectDraft = workProjectFields
    .extend({
        instructions: workProjectFields.shape.instructions.default(''),
        databasesByConnection: workProjectFields.shape.databasesByConnection.default({}),
    })
    .transform(draft => ({
        ...draft,
        connectionIds: [...new Set(draft.connectionIds)],
        knowledgeModelIds: [...new Set(draft.knowledgeModelIds)],
        databasesByConnection: Object.fromEntries(Object.entries(draft.databasesByConnection).map(([id, names]) => [id, [...new Set(names)]])),
    }));

async function validateProjectResources(db: DBService, owner: Owner, resolved: AnalysisScope) {
    const scope = await validateAnalysisScope(db, owner, resolved, 'project');
    await validateProjectDatabases(owner, scope);
    return scope;
}

export async function validateProjectDatabases(owner: DoryToolOperationContext, scope: AnalysisScope) {
    await Promise.all(
        Object.entries(scope.databasesByConnection ?? {}).map(async ([connectionId, databasesForConnection]) => {
            const selected = typeof databasesForConnection === 'string' ? [databasesForConnection] : databasesForConnection;
            const { databases } = await listDatabasesOperation(owner, { connectionId }).catch(() => {
                throw new DatabaseError('Cannot check the selected databases. Check the connection or exclude this data source.', 409);
            });
            if (selected.some(name => !databases.some(item => item.value === name))) {
                throw new DatabaseError('A selected database is unavailable. Update the selection before continuing.', 409);
            }
        }),
    );
}

export async function resolveWorkProject(db: DBService, owner: Owner, projectId: string, raw: unknown, revision?: number) {
    const project = await db.workProjects.get({ ...owner, projectId });
    if (revision !== undefined && project.revision !== revision) throw new DatabaseError('The project changed. Refresh Work and review the project resources.', 409);
    const selection = analysisScopeSchema.parse(raw ?? { connectionIds: [] });
    const scope = await validateProjectResources(db, owner, resolveProjectSelection(project, selection));
    scope.projectId = project.id;
    scope.projectRevision = project.revision;
    return { project, scope, selection };
}

async function projectReferences(db: DBService, owner: Owner, project: WorkProject, access: OrganizationAccess, raw: unknown) {
    const {
        scope: selection,
        chatId,
        query,
    } = z
        .object({
            scope: analysisScopeSchema,
            chatId: z.string().nullish(),
            query: z.string().trim().max(512).default(''),
        })
        .parse(raw);
    const scope = await validateAnalysisScope(db, owner, resolveProjectSelection(project, selection), 'project');
    scope.projectId = project.id;
    const sources = await db.chat.listWorkSources(owner, { projectId: project.id });
    const matches = (title: string) => title.toLocaleLowerCase().includes(query.toLocaleLowerCase());
    const options: ReferenceOption[] = [];
    if (access.permissions.report?.read) {
        for (const report of sources.reports) {
            if (report.status !== 'ready' || !matches(report.title) || !isWorkScopeCompatible(report.scope, scope)) continue;
            if (report.hasAttachment && report.chatId !== chatId) continue;
            options.push({
                reference: { kind: 'report', id: report.id, title: report.title, revision: report.revision },
                detail: 'Report · v' + report.revision,
                current: report.chatId === chatId,
                timestamp: report.updatedAt.toISOString(),
            });
        }
    }
    if (access.permissions.artifact?.read) {
        const runs = new Map(sources.runs.filter(run => run.metadata?.source === 'internal_chat').map(run => [run.id, run.metadata?.chatId]));
        for (const item of sources.artifacts) {
            const sourceChat = runs.get(item.workId ?? item.agentRunId ?? '');
            if (typeof sourceChat !== 'string' || !matches(item.title)) continue;
            if (item.type !== 'result_set' || item.status !== 'ready' || item.resultStatus !== 'success' || item.dataAvailability === 'none') continue;
            if ((item.expiresAt && item.expiresAt.getTime() <= Date.now()) || (item.resultExpiresAt && item.resultExpiresAt.getTime() <= Date.now())) continue;
            if (
                item.fromAttachment ||
                !item.connectionId ||
                !scope.connectionIds.includes(item.connectionId) ||
                !isAnalysisDatabaseAllowed(scope, item.connectionId, item.database)
            )
                continue;
            options.push({
                reference: { kind: 'artifact', id: item.id, title: item.title },
                detail: 'Result Set' + (item.rowCount == null ? '' : ' · ' + item.rowCount.toLocaleString() + ' rows'),
                current: sourceChat === chatId,
                timestamp: item.updatedAt.toISOString(),
                artifactType: 'result_set',
            });
        }
    }
    return options.sort((a, b) => Number(b.current) - Number(a.current) || (b.timestamp ?? '').localeCompare(a.timestamp ?? '')).slice(0, 100);
}

export function workProjectHttp(projectId?: string) {
    return withOrganizationPermission('work.read', async ({ req, db, userId, organizationId, access }) => {
        const owner = { organizationId, userId };
        try {
            if (!access || !canReadWork(access)) throw new DatabaseError('Work access denied.', 403);
            if (projectId && (req.method === 'GET' || req.method === 'POST')) {
                const project = await db.workProjects.get({ ...owner, projectId });
                if (req.method === 'GET') return Response.json({ project });
                return Response.json({ options: await projectReferences(db, owner, project, access, await req.json()) });
            }
            if (!access.permissions.work?.write) throw new DatabaseError('Work edit access required.', 403);
            if (projectId && req.method === 'DELETE') {
                await db.workProjects.delete({ ...owner, projectId });
                return Response.json({ ok: true });
            }
            const payload: unknown = await req.json();
            const draft = projectDraft.parse(payload);
            if (Object.keys(draft.databasesByConnection).some(id => !draft.connectionIds.includes(id))) throw new DatabaseError('Select the data source for each database.', 400);
            await validateProjectResources(db, owner, resolveProjectSelection(draft));
            const project = projectId
                ? await db.workProjects.update({ ...owner, ...draft, projectId, revision: z.object({ revision: z.number().int().positive() }).parse(payload).revision })
                : await db.workProjects.create({ ...owner, ...draft });
            return Response.json({ project }, { status: projectId ? 200 : 201 });
        } catch (error) {
            if (error instanceof DatabaseError) return Response.json({ error: error.message }, { status: error.code });
            if (error instanceof SyntaxError || error instanceof z.ZodError) return Response.json({ error: 'Invalid project or resource selection.' }, { status: 400 });
            throw error;
        }
    });
}

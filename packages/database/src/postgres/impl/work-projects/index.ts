import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkProject, WorkProjectDraft } from '@dory/shared/types/work-project';
import { and, desc, eq, getTableColumns, inArray, isNull, or, sql } from 'drizzle-orm';

import { chatMessages, chatSessions } from '../../schemas/chat';
import { workProjectConnections, workProjectKnowledgeModels, workProjects } from '../../schemas/work-projects';
import { works } from '../../schemas/works';
import { historyOwner } from '../organization/history-access';

type Owner = { organizationId: string; userId: string };
type Target = Owner & { projectId: string };
type Transaction = Parameters<Parameters<PostgresDBClient['transaction']>[0]>[0];

function owned(owner: Owner) {
    return and(eq(workProjects.organizationId, owner.organizationId), eq(workProjects.userId, owner.userId));
}

function target(input: Target) {
    return and(owned(input), eq(workProjects.id, input.projectId));
}

const notFound = () => new DatabaseError('Project not found.', 404);

export async function lockWorkProject(tx: Transaction, input: Target, mode: 'share' | 'update' = 'share') {
    const [project] = await tx.select({ revision: workProjects.revision }).from(workProjects).where(target(input)).for(mode);
    if (!project) throw notFound();
    return project;
}

// Read both ordered selections in the same statement as the revision. Joining
// the two link tables together would multiply every connection by every model.
async function readProjects(db: Pick<PostgresDBClient, 'select'>, owner: Owner, projectId?: string): Promise<WorkProject[]> {
    const rows = await db
        .select({
            ...getTableColumns(workProjects),
            connections: sql<{ id: string; databases: string[] | null }[] | null>`(
                SELECT jsonb_agg(jsonb_build_object('id', connection_id, 'databases', databases) ORDER BY position)
                FROM ${workProjectConnections} WHERE project_id = ${workProjects.id}
            )`,
            knowledgeModelIds: sql<string[] | null>`(
                SELECT jsonb_agg(knowledge_model_id ORDER BY position)
                FROM ${workProjectKnowledgeModels} WHERE project_id = ${workProjects.id}
            )`,
        })
        .from(workProjects)
        .where(and(owned(owner), projectId === undefined ? undefined : eq(workProjects.id, projectId)))
        .orderBy(desc(workProjects.updatedAt), workProjects.id);

    return rows.map(({ id, name, instructions, revision, pinnedAt, createdAt, updatedAt, connections, knowledgeModelIds }) => ({
        id,
        name,
        instructions,
        revision,
        pinnedAt: pinnedAt?.toISOString() ?? null,
        createdAt: createdAt.toISOString(),
        updatedAt: updatedAt.toISOString(),
        connectionIds: (connections ?? []).map(item => item.id),
        databasesByConnection: Object.fromEntries((connections ?? []).flatMap(item => (item.databases === null ? [] : [[item.id, item.databases]]))),
        knowledgeModelIds: knowledgeModelIds ?? [],
    }));
}

async function saveResources(tx: Transaction, projectId: string, input: Owner & WorkProjectDraft) {
    if (input.connectionIds.length) {
        await tx.insert(workProjectConnections).values(
            [...new Set(input.connectionIds)].map((connectionId, position) => ({
                projectId,
                connectionId,
                databases: Object.hasOwn(input.databasesByConnection, connectionId) ? input.databasesByConnection[connectionId] : null,
                position,
            })),
        );
    }
    if (input.knowledgeModelIds.length) {
        await tx.insert(workProjectKnowledgeModels).values([...new Set(input.knowledgeModelIds)].map((knowledgeModelId, position) => ({ projectId, knowledgeModelId, position })));
    }
    const [project] = await readProjects(tx, input, projectId);
    return project;
}

// The history triggers retain previous origins even after analysisScope is cleared.
export const clearedProjectMetadata = sql`CASE WHEN jsonb_typeof(${chatSessions.metadata}) = 'object'
    THEN ${chatSessions.metadata} - 'projectSelection' - 'projectRevision' - 'analysisScope'
    ELSE ${chatSessions.metadata} END`;

async function assertIdle(tx: Transaction, owner: Owner, sessionIds: string[]) {
    if (!sessionIds.length) return;
    // Include older chat runs linked only by message metadata.
    const linked = tx
        .select({ id: sql<string>`${chatMessages.metadata}->>'agentRunId'` })
        .from(chatMessages)
        .where(and(eq(chatMessages.organizationId, owner.organizationId), inArray(chatMessages.sessionId, sessionIds)));
    const [running] = await tx
        .select({ id: works.workId })
        .from(works)
        .where(
            and(
                eq(works.organizationId, owner.organizationId),
                eq(works.userId, owner.userId),
                isNull(works.archivedAt),
                eq(works.status, 'active'),
                or(
                    inArray(
                        works.externalSessionId,
                        sessionIds.map(id => `chat:${id}`),
                    ),
                    inArray(sql<string>`${works.metadata}->>'chatId'`, sessionIds),
                    inArray(works.workId, linked),
                ),
            ),
        )
        .limit(1);
    if (running) throw new DatabaseError('Wait for the running Work to finish.', 409);
}

export class PostgresWorkProjectsRepository {
    constructor(private readonly db: PostgresDBClient) {}

    list(owner: Owner): Promise<WorkProject[]> {
        return readProjects(this.db, owner);
    }

    async get(input: Target): Promise<WorkProject> {
        const [project] = await readProjects(this.db, input, input.projectId);
        if (!project) throw notFound();
        return project;
    }

    async setPinned(input: Target & { pinned: boolean }): Promise<void> {
        const [row] = await this.db
            .update(workProjects)
            .set({ pinnedAt: input.pinned ? sql`coalesce(${workProjects.pinnedAt}, now())` : null })
            .where(target(input))
            .returning({ id: workProjects.id });
        if (!row) throw notFound();
    }

    create(input: Owner & WorkProjectDraft): Promise<WorkProject> {
        return this.db.transaction(async tx => {
            const [row] = await tx
                .insert(workProjects)
                .values({ organizationId: input.organizationId, userId: input.userId, name: input.name.trim(), instructions: input.instructions })
                .returning({ id: workProjects.id });
            return saveResources(tx, row.id, input);
        });
    }

    update(input: Target & WorkProjectDraft & { revision: number }): Promise<WorkProject> {
        return this.db.transaction(async tx => {
            const [updated] = await tx
                .update(workProjects)
                .set({ name: input.name.trim(), instructions: input.instructions, updatedAt: new Date(), revision: input.revision + 1 })
                .where(and(target(input), eq(workProjects.revision, input.revision)))
                .returning({ id: workProjects.id });
            if (!updated) {
                const [existing] = await tx.select({ id: workProjects.id }).from(workProjects).where(target(input));
                if (!existing) throw notFound();
                throw new DatabaseError('Project settings changed. Reload and try again.', 409);
            }
            await tx.delete(workProjectConnections).where(eq(workProjectConnections.projectId, input.projectId));
            await tx.delete(workProjectKnowledgeModels).where(eq(workProjectKnowledgeModels.projectId, input.projectId));
            return saveResources(tx, updated.id, input);
        });
    }

    async move(input: Owner & { sessionId: string; projectId: string | null }): Promise<void> {
        await this.db.transaction(async tx => {
            if (input.projectId !== null) await lockWorkProject(tx, { ...input, projectId: input.projectId });
            const visible = and(
                eq(chatSessions.id, input.sessionId),
                eq(chatSessions.organizationId, input.organizationId),
                historyOwner(chatSessions, input.userId),
                eq(chatSessions.type, 'global'),
                isNull(chatSessions.archivedAt),
            );
            const [session] = await tx.select({ projectId: chatSessions.projectId }).from(chatSessions).where(visible).for('update');
            if (!session) throw new DatabaseError('Work session not found.', 404);
            if (session.projectId === input.projectId) return;
            await assertIdle(tx, input, [input.sessionId]);
            await tx.update(chatSessions).set({ projectId: input.projectId, metadata: clearedProjectMetadata, updatedAt: chatSessions.updatedAt }).where(visible);
        });
    }

    async delete(input: Target & { revision?: number }): Promise<void> {
        await this.db.transaction(async tx => {
            const current = await lockWorkProject(tx, input, 'update');
            if (input.revision !== undefined && current.revision !== input.revision) throw new DatabaseError('Project settings changed. Reload and try again.', 409);
            // Detach archived and currently hidden conversations too, without returning any content.
            const attached = and(eq(chatSessions.organizationId, input.organizationId), eq(chatSessions.userId, input.userId), eq(chatSessions.projectId, input.projectId));
            const sessions = await tx.select({ id: chatSessions.id }).from(chatSessions).where(attached).for('update');
            await assertIdle(
                tx,
                input,
                sessions.map(session => session.id),
            );
            if (sessions.length) await tx.update(chatSessions).set({ projectId: null, metadata: clearedProjectMetadata, updatedAt: chatSessions.updatedAt }).where(attached);
            await tx.delete(workProjects).where(target(input));
        });
    }
}

import { isPluginConnection } from '@getdory/app-protocol';
import { and, eq, isNull } from 'drizzle-orm';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';

import { connections } from '../../schemas/connections';
import { knowledgeAppSources, knowledgeModelSources as links, knowledgeSources as sources } from '../../schemas/knowledge';
import { knowledgeSourceVersions as versions, type KnowledgeSqlExample, type KnowledgeVersionOrigin } from '../../schemas/knowledge-writeback';
import type { QueryDatabase } from '../sql-console/save-queries';
import { validateKnowledgeSource } from './validation';

type Tx = Pick<QueryDatabase, 'select' | 'insert' | 'update'>;
type LocalSource = typeof sources.$inferSelect;
type RevisionMeta = {
    origin: KnowledgeVersionOrigin;
    createdBy?: string | null;
    reason?: string | null;
    requestId?: string;
    fingerprint?: string;
    proposalId?: string;
    restoredFrom?: number;
    sqlExample?: KnowledgeSqlExample | null;
};
export type DocumentScope = { organizationId: string; knowledgeModelId: string; sourceId: string };

export async function assertSourceLink(tx: Tx, scope: { organizationId: string; knowledgeModelId: string }, connectionId?: string | null) {
    if (!connectionId) return;
    const table = isPluginConnection(connectionId) ? knowledgeAppSources : connections;
    const [link] = await tx
        .select({ id: links.connectionId })
        .from(links)
        .innerJoin(table, eq(table.id, links.connectionId))
        .where(
            and(
                eq(links.knowledgeModelId, scope.knowledgeModelId),
                eq(links.connectionId, connectionId),
                eq(table.organizationId, scope.organizationId),
                table === connections ? isNull(connections.deletedAt) : undefined,
            ),
        )
        .for('share');
    if (!link) throw new DatabaseError('This data source is not available in the selected knowledge base.', 409);
}

async function snapshot(tx: Tx, row: LocalSource, revision: number, meta: RevisionMeta) {
    const { id: sourceId, organizationId, knowledgeModelId, fileName, contentText, connectionId } = row;
    const [version] = await tx
        .insert(versions)
        .values({
            sourceId,
            organizationId,
            knowledgeModelId,
            fileName,
            contentText,
            connectionId,
            revision,
            ...meta,
        })
        .returning();
    return version!;
}

// Caller owns the model lock and checks the local destination. Only this writer
// creates mutable documents. Connector synchronization bypasses it by design.
export async function createSourceVersion(tx: Tx, source: typeof sources.$inferInsert, meta: RevisionMeta) {
    await assertSourceLink(tx, source, source.connectionId);
    const [row] = await tx
        .insert(sources)
        .values({ ...source, currentRevision: 1 })
        .returning();
    return snapshot(tx, row!, 1, meta);
}

export async function amendSourceVersion(
    tx: Tx,
    scope: DocumentScope,
    change: {
        fileName?: string;
        contentText?: string;
        connectionId?: string | null;
        folderId?: string | null;
        expectedRevision?: number;
    },
    meta: RevisionMeta,
    objectTarget?: LocalSource['objectTarget'],
) {
    const [before] = await tx
        .select()
        .from(sources)
        .where(and(eq(sources.id, scope.sourceId), eq(sources.knowledgeModelId, scope.knowledgeModelId), eq(sources.organizationId, scope.organizationId)))
        .for('update');
    if (!before || before.format !== 'markdown') throw new DatabaseError('Local Markdown document not found.', 404);
    const revision = before.currentRevision ?? 1;
    if (change.expectedRevision !== undefined && change.expectedRevision !== revision) throw new DatabaseError('Knowledge document changed. Review the latest version.', 409);
    const connectionId = change.connectionId === undefined ? before.connectionId : change.connectionId;
    if (before.connectionId !== connectionId) await assertSourceLink(tx, scope, before.connectionId);
    await assertSourceLink(tx, scope, connectionId);
    const value = validateKnowledgeSource(change.fileName ?? before.fileName, change.contentText ?? before.contentText);
    if (value.format !== 'markdown') throw new DatabaseError('Choose a Markdown document.', 400);
    // Rows from an older client can appear after migration. Preserve the last
    // known content before the first edit rather than inventing earlier history.
    if (before.currentRevision === null) await snapshot(tx, before, revision, { origin: 'baseline' });
    if (meta.origin === 'renamed') {
        const [previous] = await tx
            .select({ example: versions.sqlExample })
            .from(versions)
            .where(and(eq(versions.sourceId, before.id), eq(versions.revision, revision)));
        meta = { ...meta, sqlExample: previous?.example ?? null };
    }
    const [updated] = await tx
        .update(sources)
        .set({ ...value, connectionId, folderId: change.folderId, objectTarget, currentRevision: revision + 1 })
        .where(eq(sources.id, before.id))
        .returning();
    return snapshot(tx, updated!, revision + 1, meta);
}

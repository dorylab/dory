import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { and, desc, eq, getTableColumns, isNull, ne, or, sql } from 'drizzle-orm';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { Candidate } from '@dory/shared/types/knowledge-candidate';

import { chatSessions } from '../../schemas/chat';
import { knowledgeModels, knowledgeSources as sources } from '../../schemas/knowledge';
import { knowledgeProposals as proposals, knowledgeSourceVersions as versions, sqlHandoffs as handoffs, type KnowledgeSqlExample } from '../../schemas/knowledge-writeback';
import { workProjectConnections, workProjectKnowledgeModels } from '../../schemas/work-projects';
import { snapshotContext, type QueryDatabase } from '../sql-console/save-queries';
import { lockWorkProject } from '../work-projects';
import { assertDestination, localDocument, lockDirectory } from './directory';
import { SqlHandoffStore, type Owner, visibleChat } from './handoffs';
import { createSourceVersion, amendSourceVersion, type DocumentScope } from './source-versions';
import { validateKnowledgeSource } from './validation';
import { candidateTargets, confirmCandidateDocument, type MergeWrite } from './candidate-documents';

type Request = Owner & { requestId: string; knowledgeModelId: string };
type Confirm = Request & {
    id: string;
    sourceId?: string | null;
    expectedRevision?: number | null;
    fileName: string;
    connectionId: string;
    contentText: string;
    folderId?: string | null;
    reason?: string | null;
    sqlExample?: KnowledgeSqlExample | null;
};
type Restore = Request & DocumentScope & { revision: number; expectedRevision: number };
type Reader = Pick<QueryDatabase, 'select'>;

const scoped = (input: DocumentScope) =>
    and(eq(versions.organizationId, input.organizationId), eq(versions.knowledgeModelId, input.knowledgeModelId), eq(versions.sourceId, input.sourceId));
const { fingerprint: _hash, requestId: _request, ...details } = getTableColumns(versions);
const { contentText: _content, sqlExample: _example, ...summary } = details;

async function readVersion(db: Reader, input: DocumentScope & { revision: number }) {
    const [row] = await db
        .select(details)
        .from(versions)
        .where(and(scoped(input), eq(versions.revision, input.revision)));
    if (!row) throw new DatabaseError('Knowledge version unavailable.', 404);
    return row;
}

// Only a matching request by the same principal can recover a committed version.
// Scope and proposal fields are included so a replay cannot redirect a write.
function requestFingerprint(input: Confirm | Restore) {
    const body =
        'id' in input
            ? [
                  'confirm',
                  input.id,
                  input.knowledgeModelId,
                  input.sourceId,
                  input.expectedRevision,
                  input.fileName,
                  input.connectionId,
                  input.contentText,
                  input.folderId,
                  input.reason,
                  input.sqlExample?.sql,
                  input.sqlExample?.connectionId,
                  input.sqlExample?.database,
                  input.sqlExample?.dialect,
                  input.sqlExample?.snapshotSources?.map(s => [s.table, s.version]),
              ]
            : ['restore', input.knowledgeModelId, input.sourceId, input.revision, input.expectedRevision];
    return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}
async function replay(db: Reader, input: Request, fingerprint: string) {
    const [row] = await db
        .select()
        .from(versions)
        .where(and(eq(versions.organizationId, input.organizationId), eq(versions.createdBy, input.userId), eq(versions.requestId, input.requestId)));
    if (row && row.fingerprint !== fingerprint) throw new DatabaseError('Request already used for a different change.', 409);
    return row;
}

export class KnowledgeWritebackStore extends SqlHandoffStore {
    candidateTargets(owner: Owner, candidate: Candidate, models: { id: string; name: string }[]) {
        return candidateTargets(this.db, owner, candidate, models);
    }

    confirmCandidateDocument(input: MergeWrite) {
        return confirmCandidateDocument(this.db, input);
    }

    async listVersions(input: DocumentScope) {
        return this.db
            .select({ ...summary, hasSql: sql<boolean>`${versions.sqlExample} IS NOT NULL` })
            .from(versions)
            .where(scoped(input))
            .orderBy(desc(versions.revision));
    }

    getVersion(input: DocumentScope & { revision: number }) {
        return readVersion(this.db, input);
    }

    async confirm(input: Confirm) {
        const fingerprint = requestFingerprint(input);
        const { organizationId, knowledgeModelId, userId: createdBy, connectionId, requestId, sourceId } = input;
        if (!connectionId || !requestId || !input.contentText.trim()) throw new DatabaseError('Incomplete knowledge confirmation.', 400);
        const value = validateKnowledgeSource(input.fileName, input.contentText);
        if (value.format !== 'markdown') throw new DatabaseError('Choose a Markdown document.', 400);
        return this.db.transaction(async tx => {
            const [entry] = await tx
                .select({ proposal: proposals, handoff: handoffs })
                .from(proposals)
                .innerJoin(handoffs, eq(proposals.handoffId, handoffs.id))
                .innerJoin(chatSessions, visibleChat(createdBy))
                .where(and(eq(proposals.id, input.id), eq(handoffs.organizationId, organizationId), eq(handoffs.userId, createdBy)))
                .for('update', { of: proposals });
            if (!entry) throw new DatabaseError('Proposal unavailable.', 404);
            const { proposal, handoff } = entry;
            const item = handoff.evidence.items[proposal.payload.itemIndex];
            const result = item?.result;
            if (!result || result.connectionId !== connectionId) throw new DatabaseError('Proposal source changed.', 409);
            if (handoff.projectId) {
                const projectId = handoff.projectId;
                await lockWorkProject(tx, { organizationId, userId: createdBy, projectId });
                const [project] = await tx
                    .select({ databases: workProjectConnections.databases })
                    .from(workProjectConnections)
                    .innerJoin(workProjectKnowledgeModels, eq(workProjectKnowledgeModels.projectId, workProjectConnections.projectId))
                    .where(
                        and(
                            eq(workProjectConnections.projectId, projectId),
                            eq(workProjectConnections.connectionId, connectionId),
                            eq(workProjectKnowledgeModels.knowledgeModelId, knowledgeModelId),
                        ),
                    );
                if (!project || (project.databases && (!result.database || !project.databases.includes(result.database)))) throw new DatabaseError('Project scope changed.', 403);
            }
            // Project operations lock the project before its sessions. Follow
            // that order, then recheck that a move or archive did not race us.
            const [session] = await tx
                .select({ id: chatSessions.id })
                .from(chatSessions)
                .where(
                    and(
                        eq(chatSessions.id, handoff.chatId),
                        eq(chatSessions.organizationId, organizationId),
                        eq(chatSessions.userId, createdBy),
                        isNull(chatSessions.archivedAt),
                        handoff.projectId ? eq(chatSessions.projectId, handoff.projectId) : isNull(chatSessions.projectId),
                    ),
                )
                .for('share');
            if (!session) throw new DatabaseError('Chat scope changed.', 409);
            await lockDirectory(tx, input);
            const previous = await replay(tx, input, fingerprint);
            if (previous) return previous;
            if (proposal.status !== 'pending') throw new DatabaseError('Proposal already handled.', 409);
            let sqlExample: KnowledgeSqlExample | null = null;
            if (input.sqlExample) {
                const example = input.sqlExample;
                if (example.sql !== result.sql || example.connectionId !== connectionId || (example.database ?? null) !== result.database)
                    throw new DatabaseError('SQL example does not match the reviewed execution.', 409);
                const context = snapshotContext(connectionId, { snapshotSources: item.snapshotSources });
                if (!isDeepStrictEqual(example.snapshotSources, context?.snapshotSources)) throw new DatabaseError('Snapshot versions do not match the reviewed execution.', 409);
                sqlExample = { sql: result.sql, connectionId, database: result.database, dialect: example.dialect ?? null, ...context };
            }
            // Preview results are bounded and may have gone stale. Recheck all
            // matching documents under the same model lock as the insertion.
            const [duplicate] = await tx
                .select({ id: sources.id })
                .from(sources)
                .where(
                    and(
                        eq(sources.organizationId, organizationId),
                        eq(sources.knowledgeModelId, knowledgeModelId),
                        sourceId ? ne(sources.id, sourceId) : undefined,
                        isNull(sources.systemRole),
                        isNull(sources.objectTarget),
                        or(isNull(sources.connectionId), eq(sources.connectionId, connectionId)),
                        sql`trim(regexp_replace(${sources.contentText}, '[[:space:]]+', ' ', 'g'))=${value.contentText.trim().replace(/\s+/g, ' ')}`,
                    ),
                )
                .limit(1);
            if (duplicate) throw new DatabaseError('This definition already exists. Review the existing document.', 409);
            const meta = { origin: 'proposal' as const, proposalId: proposal.id, createdBy, requestId, fingerprint, reason: input.reason, sqlExample };
            let version;
            if (sourceId) {
                const target = await localDocument(tx, knowledgeModelId, sourceId);
                if (target.systemRole || target.format !== 'markdown' || target.connectionId !== connectionId)
                    throw new DatabaseError('This document cannot receive a proposal.', 403);
                if (!input.expectedRevision || target.fileName !== value.fileName) throw new DatabaseError('Review the latest document version.', 409);
                version = await amendSourceVersion(
                    tx,
                    { organizationId, knowledgeModelId, sourceId },
                    { expectedRevision: input.expectedRevision, contentText: value.contentText, connectionId },
                    meta,
                );
            } else {
                if (input.expectedRevision != null) throw new DatabaseError('Missing proposal target.', 409);
                await assertDestination(tx, knowledgeModelId, input.folderId ?? null, value.fileName);
                version = await createSourceVersion(tx, { organizationId, knowledgeModelId, connectionId, folderId: input.folderId, createdBy, ...value }, meta);
            }
            await tx.update(proposals).set({ status: 'saved', knowledgeModelId, sourceId: version.sourceId, sourceVersion: version.revision }).where(eq(proposals.id, proposal.id));
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, knowledgeModelId));
            return version;
        });
    }

    async restoreVersion(input: Restore) {
        const fingerprint = requestFingerprint(input);
        if (!input.requestId) throw new DatabaseError('Missing restoration request.', 400);
        return this.db.transaction(async tx => {
            await lockDirectory(tx, input);
            const previous = await replay(tx, input, fingerprint);
            if (previous) return previous;
            const target = await localDocument(tx, input.knowledgeModelId, input.sourceId);
            const source = await readVersion(tx, input);
            if (target.systemRole && (source.connectionId || source.fileName !== 'RULES.md')) throw new DatabaseError('Invalid knowledge rules.', 400);
            await assertDestination(tx, input.knowledgeModelId, target.folderId, source.fileName, input.sourceId);
            const restored = await amendSourceVersion(
                tx,
                input,
                {
                    expectedRevision: input.expectedRevision,
                    contentText: source.contentText,
                    fileName: source.fileName,
                    connectionId: source.connectionId,
                },
                { origin: 'restore', createdBy: input.userId, requestId: input.requestId, fingerprint, restoredFrom: source.revision, sqlExample: source.sqlExample },
            );
            await tx.update(knowledgeModels).set({ updatedAt: new Date() }).where(eq(knowledgeModels.id, input.knowledgeModelId));
            return restored;
        });
    }
}

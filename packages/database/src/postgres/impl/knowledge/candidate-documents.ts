import { createHash } from 'node:crypto';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { Candidate } from '@dory/shared/types/knowledge-candidate';
import type { MergeReceipt, MergeSelection, MergeTarget } from '@dory/shared/types/knowledge-candidate-merge';
import { and, eq, inArray, isNull, isNotNull, or } from 'drizzle-orm';

import { queryAudit } from '../../schemas/audit';
import { chatMessages, chatSessions } from '../../schemas/chat';
import {
    knowledgeConnectorItems as connectors,
    knowledgeFolders as folders,
    knowledgeModels as models,
    knowledgeModelSources as links,
    knowledgeObjectBindings as bindings,
    knowledgeSources as sources,
} from '../../schemas/knowledge';
import { workProjectConnections, workProjectKnowledgeModels } from '../../schemas/work-projects';
import type { QueryDatabase } from '../sql-console/save-queries';
import { lockWorkProject } from '../work-projects';
import { commitCandidateDocument } from './candidates';
import { assertDestination, localDocument } from './directory';
import { address, conflict, invalid, lockSource, valid, type Owner } from './object-bindings';
import { writeLockedObjectDocument } from './objects';
import { amendSourceVersion, createSourceVersion } from './source-versions';
import { validateKnowledgeSource } from './validation';

type Tx = Parameters<Parameters<QueryDatabase['transaction']>[0]>[0];
type Reader = Pick<QueryDatabase, 'select'>;
export type MergeWrite = MergeSelection &
    Owner & {
        expectedRevision: number | null;
        requestId: string;
        contentText: string;
        sharedEntry: boolean;
        allowedConnectionIds: string[] | null;
    };

function forbidden(): never {
    throw new DatabaseError('The document or its source is no longer accessible.', 403);
}

// A candidate may be supported by several sessions. Publication must respect
// every associated project, including after a move or a source restriction.
async function permittedTargets(db: Reader, owner: Owner, candidate: Candidate, ids: string[], tx?: Tx) {
    if (!candidate.connectionId || !candidate.target || candidate.kind === 'preference' || !candidate.sourceKeys.length) forbidden();
    const { connectionId, target, sourceKeys } = candidate;
    const { organizationId, userId } = owner;
    const messages = new Set<string>();
    const audits: string[] = [];
    for (const key of sourceKeys) {
        if (key.startsWith('sql:')) audits.push(key.slice(4));
        else if (key.startsWith('work:') || key.startsWith('handoff:')) messages.add(key.slice(key.indexOf(':') + 1));
        else forbidden();
    }
    if (audits.length) {
        const rows = await db
            .select({ id: queryAudit.id })
            .from(queryAudit)
            .where(
                and(
                    inArray(queryAudit.id, audits),
                    eq(queryAudit.organizationId, organizationId),
                    eq(queryAudit.userId, userId),
                    eq(queryAudit.connectionId, connectionId),
                    eq(queryAudit.status, 'success'),
                    inArray(queryAudit.source, ['console', 'user_sql_console']),
                ),
            );
        if (rows.length !== audits.length) forbidden();
    }
    if (!messages.size) return ids;
    const readSessions = () =>
        db
            .select({ id: chatSessions.id, projectId: chatSessions.projectId })
            .from(chatMessages)
            .innerJoin(chatSessions, eq(chatMessages.sessionId, chatSessions.id))
            .where(
                and(
                    inArray(chatMessages.id, [...messages]),
                    eq(chatMessages.organizationId, organizationId),
                    eq(chatMessages.role, 'assistant'),
                    eq(chatSessions.organizationId, organizationId),
                    eq(chatSessions.userId, userId),
                    eq(chatSessions.type, 'global'),
                    isNull(chatSessions.archivedAt),
                ),
            );
    const sessions = await readSessions();
    if (sessions.length !== messages.size) forbidden();
    const projects = [...new Set(sessions.flatMap(s => (s.projectId ? [s.projectId] : [])))].sort();
    if (tx) {
        // The same order as a project edit: projects, then sessions, then the destination.
        for (const projectId of projects) await lockWorkProject(tx, { ...owner, projectId });
        const locked = await readSessions().for('share');
        if (locked.length !== sessions.length || locked.some(row => !sessions.some(s => s.id === row.id && s.projectId === row.projectId))) conflict();
    }
    if (!projects.length) return ids;
    const allowed = await db
        .select({ id: workProjectKnowledgeModels.knowledgeModelId, project: workProjectConnections.projectId, databases: workProjectConnections.databases })
        .from(workProjectConnections)
        .innerJoin(workProjectKnowledgeModels, eq(workProjectKnowledgeModels.projectId, workProjectConnections.projectId))
        .where(and(inArray(workProjectConnections.projectId, projects), eq(workProjectConnections.connectionId, connectionId)));
    return ids.filter(id =>
        projects.every(project => allowed.some(row => row.project === project && row.id === id && (!row.databases || row.databases.includes(target.database)))),
    );
}

const reserved = /^rules\.md$/i;
export async function candidateTargets(db: Reader, owner: Owner, candidate: Candidate, eligible: { id: string; name: string }[]): Promise<MergeTarget[]> {
    const ids = await permittedTargets(
        db,
        owner,
        candidate,
        eligible.map(model => model.id),
    );
    if (!ids.length || !candidate.target || !candidate.connectionId) return [];
    const { organizationId, userId } = owner;
    const { connectionId } = candidate;
    const object = candidate.kind === 'object';
    const exact = address(candidate.target);
    const paths = object
        ? await db
              .select({ id: bindings.knowledgeModelId, owner: bindings.userId })
              .from(bindings)
              .where(
                  and(
                      eq(bindings.organizationId, organizationId),
                      inArray(bindings.knowledgeModelId, ids),
                      eq(bindings.connectionId, connectionId),
                      eq(bindings.objectTarget, exact),
                      isNull(bindings.removedAt),
                      or(isNull(bindings.userId), eq(bindings.userId, userId)),
                  ),
              )
        : [];
    const documents = await db
        .select({ id: sources.id, model: sources.knowledgeModelId, fileName: sources.fileName, folder: sources.folderId })
        .from(sources)
        .leftJoin(connectors, eq(connectors.knowledgeSourceId, sources.id))
        .where(
            and(
                eq(sources.organizationId, organizationId),
                inArray(sources.knowledgeModelId, ids),
                eq(sources.format, 'markdown'),
                isNull(connectors.connectorId),
                isNull(sources.systemRole),
                isNotNull(sources.currentRevision),
                object
                    ? and(eq(sources.connectionId, connectionId), eq(sources.objectTarget, exact))
                    : and(isNull(sources.objectTarget), or(isNull(sources.connectionId), eq(sources.connectionId, connectionId))),
            ),
        );
    const tree = object ? [] : await db.select({ id: folders.id, name: folders.name, parent: folders.parentId }).from(folders).where(inArray(folders.knowledgeModelId, ids));
    const byId = new Map(tree.map(folder => [folder.id, folder]));
    const targets: MergeTarget[] = [];
    for (const { id, name } of eligible) {
        if (!ids.includes(id) || (object && !paths.some(path => path.id === id))) continue;
        const sharedEntry = object && !paths.some(path => path.id === id && path.owner === null);
        const items = documents
            .filter(doc => doc.model === id && !reserved.test(doc.fileName))
            .map(doc => {
                if (object) {
                    const path = [candidate.target?.catalog, candidate.target?.database, candidate.target?.schema, candidate.target?.table].filter(Boolean).join(' / ');
                    return { id: doc.id, fileName: '', path: path || name };
                }
                const segments = [doc.fileName];
                let key = doc.folder;
                while (key && segments.length <= tree.length) {
                    const folder = byId.get(key);
                    if (!folder) break;
                    segments.unshift(folder.name);
                    key = folder.parent;
                }
                return { id: doc.id, fileName: doc.fileName, path: segments.join(' / ') };
            });
        targets.push({ id, name, sharedEntry, documents: items.sort((a, b) => a.path.localeCompare(b.path)) });
    }
    return targets;
}

export async function confirmCandidateDocument(db: QueryDatabase, input: MergeWrite): Promise<MergeReceipt> {
    const { organizationId, userId, id, revision, knowledgeModelId, sourceId, fileName, expectedRevision, contentText, requestId, sharedEntry } = input;
    if (!valid(contentText) || contentText.length > 120000 || !!sourceId !== (expectedRevision !== null)) invalid();
    const fingerprint = createHash('sha256')
        .update(JSON.stringify([id, revision, knowledgeModelId, sourceId, fileName, expectedRevision, contentText, sharedEntry]))
        .digest('hex');
    const scope = { organizationId, userId, knowledgeModelId };
    return db.transaction(tx =>
        commitCandidateDocument(tx, { organizationId, userId, id, expectedRevision: revision, requestId, fingerprint }, async candidate => {
            const { connectionId, target } = candidate;
            if (!connectionId || !target || !(await permittedTargets(tx, scope, candidate, [knowledgeModelId], tx)).length) forbidden();
            await lockSource(tx, scope, connectionId);
            if (input.allowedConnectionIds) {
                const allowed = input.allowedConnectionIds;
                const connected = await tx.select({ id: links.connectionId }).from(links).where(eq(links.knowledgeModelId, knowledgeModelId));
                if (connected.some(source => !allowed.includes(source.id))) forbidden();
            }
            if (candidate.kind === 'object') {
                const saved = await writeLockedObjectDocument(tx, { ...scope, target, expectedRevision, contentText }, { sourceId, sharedEntry });
                return { sourceId: saved.sourceId, knowledgeModelId, revision: saved.revision };
            }
            if (candidate.kind !== 'business' || sharedEntry || reserved.test(fileName.trim())) forbidden();
            const value = validateKnowledgeSource(fileName, contentText);
            if (value.format !== 'markdown') invalid();
            // No private candidate, message, SQL or evidence IDs go into a shared version.
            const meta = { origin: 'proposal' as const, createdBy: userId };
            let version;
            if (sourceId && expectedRevision !== null) {
                const doc = await localDocument(tx, knowledgeModelId, sourceId);
                if (doc.systemRole || doc.format !== 'markdown' || (doc.connectionId && doc.connectionId !== connectionId)) forbidden();
                if (doc.fileName !== fileName) conflict();
                version = await amendSourceVersion(tx, { ...scope, sourceId }, { contentText, expectedRevision }, meta);
            } else {
                await assertDestination(tx, knowledgeModelId, null, fileName);
                version = await createSourceVersion(tx, { organizationId, knowledgeModelId, connectionId, createdBy: userId, ...value }, meta);
            }
            await tx.update(models).set({ updatedAt: new Date() }).where(eq(models.id, knowledgeModelId));
            return { sourceId: version.sourceId, knowledgeModelId, revision: version.revision };
        }),
    );
}

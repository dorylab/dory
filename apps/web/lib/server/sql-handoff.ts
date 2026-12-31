import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { reportWorkspaceRunId, type ReportResultPointer } from '@dory/shared/types/report-updates';
import type { SqlHandoffEvidence, SqlHandoffHistoryEntry, SqlHandoffItem, SqlHandoffPreview } from '@dory/shared/types/sql-handoff';
import type { AnalysisScope, WorkDocumentView } from '@dory/shared/types/work-document';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { isWorkScopeCompatible, resolveProjectSelection } from '@dory/shared/utils/work-project';
import { z } from 'zod';

import { analysisScopeSchema } from '@/lib/work-documents/schema';
import { refreshMaintenance } from './maintenance';
import { resolveOrganizationAccess, type OrganizationAccess } from './authz';
import { verifiedResult } from './verified-sql-result';
import { emptyWorkContent, validateAnalysisScope } from './work-documents';
import { assertProjectReport } from './work-project-context';
import { resolveWorkProject } from './work-projects';

const id = z.string().min(1).max(512);
const sql = z.string().trim().min(1).max(100000);
const report = z.object({ documentId: id, revision: z.number().int().positive(), componentId: id.optional() });
const selectionSchema = z.object({
    sourceArtifactId: id,
    result: z.object({
        tabId: id,
        sessionId: id,
        setIndex: z.number().int().nonnegative(),
        resultSetId: id,
        sql,
        connectionId: id,
        database: z.string().nullable(),
        rowCount: z.number().nonnegative(),
    }),
    executedSql: sql,
});
export const prepareSqlHandoffSchema = z.discriminatedUnion('source', [
    z.object({ source: z.literal('work'), workId: id, chatId: id, sourceMessageId: id.optional(), items: z.array(selectionSchema).min(1).max(20) }),
    z.object({ source: z.literal('report'), workId: id, report, items: z.array(selectionSchema).min(1).max(20) }),
]);
type Owner = { organizationId: string; userId: string };
type ReportDocument = Pick<WorkDocumentView, 'id' | 'scope' | 'content'>;
type Original = { pointer: ReportResultPointer; title: string; sourceMessageId?: string };
function denied(): never {
    throw new DatabaseError('SQL_HANDOFF_FORBIDDEN', 403);
}
function outdated(): never {
    throw new DatabaseError('SQL_HANDOFF_STALE', 409);
}
function noChat(): never {
    throw new DatabaseError('SQL_HANDOFF_NO_CHAT', 409);
}

async function workChat(db: DBService, owner: Owner, chatId: string) {
    const session = await db.chat.readSession({ ...owner, sessionId: chatId });
    if (!session || session.archivedAt || session.type !== 'global') noChat();
    const scope = session.projectId
        ? (await resolveWorkProject(db, owner, session.projectId, session.metadata?.projectSelection)).scope
        : await validateAnalysisScope(db, owner, session.metadata?.analysisScope ?? { connectionIds: [], connectionMode: 'auto' });
    return { session, scope };
}

async function sourceReport(db: DBService, owner: Owner, workId: string, source: z.infer<typeof report>) {
    const target = { ...owner, documentId: source.documentId };
    const [document, versions] = await Promise.all([db.workDocuments.getVersion({ ...target, revision: source.revision }), db.workDocuments.versions(target)]);
    const version = versions.find(v => v.revision === source.revision);
    const chatId = version?.sourceChatId ?? document.chatId;
    if (!chatId || !version || document.archivedAt) noChat();
    const runs = new Set(document.content.evidence.flatMap(e => (e.runId ? [e.runId] : [])));
    const run = document.content.sourceWorkId ?? (runs.size === 1 ? [...runs][0] : null);
    const original = run ? await db.works.getById({ ...owner, workId: run }) : null;
    if ((original?.workId ?? reportWorkspaceRunId(document.id)) !== workId) denied();
    return { document, chatId };
}

function checkScope(scope: AnalysisScope, pointer: ReportResultPointer) {
    if (!scope.connectionIds.includes(pointer.connectionId) || !isAnalysisDatabaseAllowed(scope, pointer.connectionId, pointer.database)) denied();
}

async function sourcePointer(db: DBService, owner: Owner, sourceArtifactId: string) {
    const artifact = await db.artifacts.get({ ...owner, artifactId: sourceArtifactId });
    const target = artifact.workspaceTarget;
    const set = artifact.resultSet;
    if (
        !set ||
        !target ||
        set.attachmentSource ||
        !set.sql ||
        set.status !== 'success' ||
        set.dataAvailability === 'none' ||
        artifact.status !== 'ready' ||
        artifact.sourceResultSetId !== set.id ||
        artifact.type !== 'result_set'
    )
        outdated();
    const pointer: ReportResultPointer = {
        tabId: target.tabId,
        connectionId: target.connectionId,
        sessionId: target.sessionId,
        setIndex: target.setIndex,
        resultSetId: set.id,
        sql: set.sql,
        rowCount: artifact.rowCount ?? 0,
        database: set.sourceDatabaseName ?? null,
    };
    return { pointer, artifact };
}

// Reports can include evidence from several turns. Only link a question when
// every selected execution maps to the same assistant message in this chat.
async function originalMessages(db: DBService, owner: Owner, chatId: string, workId: string) {
    const [messages, events] = await Promise.all([db.chat.listMessages({ ...owner, sessionId: chatId }), db.works.listEvents({ ...owner, workId })]);
    return (sessionId: string) => {
        const requestId = events.find(e => e.status === 'success' && e.outputSummary?.sessionId === sessionId)?.inputSummary?.requestId;
        if (!requestId) return undefined;
        return messages.find(m => m.role === 'assistant' && m.metadata?.agentRunId === workId && m.metadata?.requestId === requestId)?.id;
    };
}

async function reportMessage(db: DBService, owner: Owner, chatId: string, evidence: SqlHandoffEvidence) {
    const messageFor = await originalMessages(db, owner, chatId, evidence.workId);
    const ids = new Set(evidence.items.map(item => messageFor(item.original.sessionId)));
    return ids.size === 1 ? [...ids][0] : undefined;
}

async function workOriginals(db: DBService, owner: Owner, chatId: string, workId: string, scope: AnalysisScope) {
    const snapshot = await db.works.getSnapshot({ ...owner, workId });
    if (!snapshot || snapshot.work.archivedAt || snapshot.work.metadata?.chatId !== chatId || snapshot.work.metadata.source !== 'internal_chat') denied();
    const messageFor = await originalMessages(db, owner, chatId, workId);
    return async (sourceArtifactId: string): Promise<Original> => {
        const { pointer, artifact } = await sourcePointer(db, owner, sourceArtifactId);
        checkScope(scope, pointer);
        const execution = snapshot.sessions.find(s => s.session.sessionId === pointer.sessionId);
        const set = execution?.queryResultSets.find(s => s.setIndex === pointer.setIndex);
        if (artifact.workId !== workId || execution?.session.status !== 'success' || set?.resultSetId !== pointer.resultSetId || set.sqlText.trim() !== pointer.sql.trim())
            denied();
        const sourceMessageId = messageFor(pointer.sessionId);
        if (!sourceMessageId) noChat();
        return { pointer, title: artifact.title, sourceMessageId };
    };
}

export async function originalForEdit(db: DBService, owner: Owner, input: { workId: string; chatId: string; sourceArtifactId: string; sourceMessageId?: string }) {
    const { scope } = await workChat(db, owner, input.chatId);
    const resolve = await workOriginals(db, owner, input.chatId, input.workId, scope);
    const original = await resolve(input.sourceArtifactId);
    if (input.sourceMessageId && input.sourceMessageId !== original.sourceMessageId) denied();
    return { ...original, scope };
}

async function reportOriginal(db: DBService, owner: Owner, document: ReportDocument, sourceArtifactId: string, workId: string) {
    const evidence = document.content.evidence.find(e => e.artifactId === sourceArtifactId);
    if (!evidence?.sql) denied();
    const { pointer, artifact } = await sourcePointer(db, owner, sourceArtifactId);
    if ((artifact.workId && artifact.workId !== workId) || pointer.sql.trim() !== evidence.sql.trim() || pointer.connectionId !== evidence.connectionId) denied();
    checkScope(document.scope, pointer);
    return { pointer, title: evidence.title };
}

export function editTabId(original: ReportResultPointer) {
    // Separate from the live tab. Never change its currentResultSetId when reviewing a past answer.
    return 'handoff_' + original.resultSetId;
}

async function verifiedItem(
    db: DBService,
    owner: Owner,
    scope: AnalysisScope,
    workId: string,
    source: Original,
    selection: Omit<z.infer<typeof selectionSchema>, 'executedSql'>,
    document?: ReportDocument,
    batch?: string,
): Promise<SqlHandoffItem> {
    const { pointer: original, title } = source;
    const { sourceArtifactId, result } = selection;
    checkScope(scope, original);
    checkScope(scope, result);
    if (original.connectionId !== result.connectionId || original.database !== result.database || (!document && result.tabId !== editTabId(original))) denied();
    if (original.resultSetId === result.resultSetId || original.sql.trim() === result.sql.trim()) outdated();
    const target = document ?? { id: workId, scope, content: emptyWorkContent() };
    const { artifact, set, origin } = await verifiedResult(db, owner, true, target, workId, result);
    if (!document && (origin.mode !== 'agent' || artifact.createdByActorId !== owner.userId)) denied();
    if (!set.sql || artifact.status !== 'ready' || set.attachmentSource || artifact.rowCount !== result.rowCount) outdated();
    if (batch && !(await db.resultSets.matchesExecutedBatch({ ...owner, resultSetId: set.id, sql: batch }))) outdated();
    const columns = set.columns.flatMap(col => (col && typeof col === 'object' && 'name' in col && typeof col.name === 'string' ? [col.name] : [])).slice(0, 100);
    return { title, sourceArtifactId, original, result: { ...result, sql: set.sql }, artifactId: artifact.id, executedAt: new Date(artifact.createdAt).toISOString(), columns };
}

export async function prepareSqlHandoff(db: DBService, owner: Owner, input: z.infer<typeof prepareSqlHandoffSchema>): Promise<SqlHandoffPreview> {
    const fromReport = input.source === 'report' ? await sourceReport(db, owner, input.workId, input.report) : undefined;
    const chatId = input.source === 'work' ? input.chatId : fromReport!.chatId;
    const { scope, session } = await workChat(db, owner, chatId);
    const document = fromReport?.document;
    if (document) await assertProjectReport(db, owner, scope, document, chatId);
    const draft = document ? await db.workDocuments.workingDraft({ ...owner, documentId: document.id, baseRevision: document.revision }) : undefined;
    if (
        document &&
        (!draft || draft.expectedReportRevision !== document.revision || (await db.workDocuments.get({ ...owner, documentId: document.id })).revision !== document.revision)
    )
        outdated();
    const origin = document ? undefined : await workOriginals(db, owner, chatId, input.workId, scope);
    const evidence: SqlHandoffEvidence = { source: input.source, workId: input.workId, ...(input.source === 'report' ? { report: input.report } : {}), items: [] };
    const selected = new Set<string>();
    for (const item of input.items) {
        const { result, sourceArtifactId, executedSql } = item;
        if (selected.has(result.resultSetId)) outdated();
        selected.add(result.resultSetId);
        const original: Original = document ? await reportOriginal(db, owner, document, sourceArtifactId, input.workId) : await origin!(sourceArtifactId);
        if (document) {
            const edit = draft?.state.updates?.find(e => e.tabId === result.tabId);
            if (
                !edit ||
                !('results' in edit) ||
                edit.needsReview ||
                !edit.originalSql?.trim() ||
                edit.sourceTabId !== original.pointer.tabId ||
                edit.executedSql?.trim() !== executedSql ||
                !edit.sql.includes(executedSql) ||
                !edit.results.some(r => r.resultSetId === result.resultSetId)
            )
                outdated();
            const tab = await db.tabState.loadTabState(edit.tabId, owner.userId, result.connectionId, input.workId);
            if (tab?.content !== edit.sql) outdated();
        } else {
            if (
                input.source !== 'work' ||
                (input.sourceMessageId && input.sourceMessageId !== original.sourceMessageId) ||
                (evidence.sourceMessageId && evidence.sourceMessageId !== original.sourceMessageId)
            )
                denied();
            evidence.sourceMessageId = original.sourceMessageId;
        }
        evidence.items.push(await verifiedItem(db, owner, scope, input.workId, original, item, document, executedSql));
    }
    if (
        input.source === 'report' &&
        input.report.componentId &&
        !document?.content.visuals.some(v => v.id === input.report.componentId && evidence.items.some(i => i.sourceArtifactId === v.evidenceId))
    )
        delete evidence.report?.componentId;
    if (document) {
        const messageId = await reportMessage(db, owner, chatId, evidence);
        if (messageId) evidence.sourceMessageId = messageId;
    }
    const record = await db.knowledge.writeback.createHandoff({
        ...owner,
        chatId,
        projectId: session.projectId ?? null,
        evidence,
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });
    refreshMaintenance('knowledge');
    return { handoffId: record.id, chatId, projectId: record.projectId, chatTitle: session.title ?? '', evidence };
}

/** Rehydrate the frozen selection only. A newer editor draft must never replace it. */
export async function verifySqlHandoffEvidence(db: DBService, owner: Owner, chatId: string, evidence: SqlHandoffEvidence, scope: AnalysisScope) {
    const access = await resolveOrganizationAccess(owner.organizationId, owner.userId);
    if (
        !access?.isMember ||
        !access.permissions.work?.read ||
        !access.permissions.sql?.read ||
        !access.permissions.connection?.read ||
        !access.permissions.artifact?.read ||
        (evidence.source === 'report' && !access.permissions.report?.read)
    )
        denied();
    const allowed = access.sourceScope?.read;
    if (allowed && evidence.items.some(item => !allowed.includes(item.result.connectionId))) denied();
    const session = await db.chat.readSession({ ...owner, sessionId: chatId });
    if (!session || session.archivedAt || (session.projectId ?? null) !== (scope.projectId ?? null)) denied();
    const report = evidence.report ? await sourceReport(db, owner, evidence.workId, evidence.report) : undefined;
    if (report) {
        if (report.chatId !== chatId) denied();
        if (evidence.sourceMessageId && (await reportMessage(db, owner, chatId, evidence)) !== evidence.sourceMessageId) outdated();
        await assertProjectReport(db, owner, scope, report.document, chatId);
    }
    const origin = report ? undefined : await workOriginals(db, owner, chatId, evidence.workId, scope);
    for (const item of evidence.items) {
        const source: Original = report ? await reportOriginal(db, owner, report.document, item.sourceArtifactId, evidence.workId) : await origin!(item.sourceArtifactId);
        if (
            (!report && source.sourceMessageId !== evidence.sourceMessageId) ||
            source.pointer.resultSetId !== item.original.resultSetId ||
            source.pointer.sql !== item.original.sql
        )
            outdated();
        await verifiedItem(db, owner, scope, evidence.workId, source, item, report?.document);
    }
}

export async function getSqlHandoff(db: DBService, owner: Owner, id: string, chatId: string): Promise<SqlHandoffPreview> {
    const record = await db.knowledge.writeback.getHandoff({ ...owner, id, chatId });
    if (!record || (!record.messageId && record.expiresAt.getTime() <= Date.now())) outdated();
    const { session, scope } = await workChat(db, owner, chatId);
    if (record.projectId !== (session.projectId ?? null)) denied();
    await verifySqlHandoffEvidence(db, owner, chatId, record.evidence, scope);
    return { handoffId: id, chatId, projectId: record.projectId, chatTitle: session.title ?? '', evidence: record.evidence };
}

// Unlike the editor and send paths, history must not connect to the source, inspect
// today's tab or fetch result rows. Use only current grants and persisted provenance.
async function historyScope(db: DBService, owner: Owner, chatId: string) {
    const session = await db.chat.readSession({ ...owner, sessionId: chatId });
    if (!session || session.archivedAt || session.type !== 'global') return null;
    const scope = analysisScopeSchema.safeParse(session.metadata?.analysisScope);
    if (!scope.success) return null;
    const scopes: AnalysisScope[] = [scope.data];
    const projectId = session.projectId ?? null;
    if (projectId) {
        const selection = analysisScopeSchema.safeParse(session.metadata?.projectSelection ?? { connectionIds: [] });
        if (!selection.success) return null;
        try {
            const project = await db.workProjects.get({ ...owner, projectId });
            scopes.push({ ...resolveProjectSelection(project, selection.data), projectId });
        } catch (error) {
            if (error instanceof DatabaseError && [400, 403, 404].includes(error.code)) return null;
            throw error;
        }
    }
    return { projectId, scopes };
}

// Validate old evidence before using it, without trimming or reformatting the saved SQL.
const savedPointer = selectionSchema.shape.result.extend({ sql: z.string().min(1) });
const savedEvidence = z.object({
    source: z.enum(['work', 'report']),
    workId: id,
    report: report.optional(),
    items: z
        .array(z.object({ title: z.string(), sourceArtifactId: id, artifactId: id, original: savedPointer, result: savedPointer }))
        .min(1)
        .max(20),
});

export async function listSqlHandoffHistory(
    db: DBService,
    owner: Owner,
    input: { chatId: string; messageIds: string[] },
    access: Pick<OrganizationAccess, 'isMember' | 'permissions'>,
    allowedIds: string[] | null,
): Promise<SqlHandoffHistoryEntry[]> {
    const { chatId } = input;
    const messageIds = [...new Set(input.messageIds)];
    const unavailable = messageIds.map(messageId => ({ messageId, available: false as const }));
    const { permissions } = access;
    if (!access.isMember || !permissions.work?.read || !permissions.sql?.read || !permissions.artifact?.read || !permissions.connection?.read) return unavailable;
    const current = await historyScope(db, owner, chatId);
    if (!current) return unavailable;
    const rows = await db.knowledge.writeback.listHandoffHistory({ ...owner, chatId, messageIds });
    if (!rows.length) return unavailable;
    const selected = current.scopes[0].connectionIds.filter(id => !allowedIds || allowedIds.includes(id));
    const connections = new Set(await db.connections.listActiveIds(owner.organizationId, selected));
    const authorized = rows.flatMap(row => {
        const parsed = savedEvidence.safeParse(row.evidence);
        if (!parsed.success || row.projectId !== current.projectId) return [];
        const evidence = parsed.data;
        const scopes = [...current.scopes];
        if (evidence.source === 'report') {
            if (!permissions.report?.read || !evidence.report || !row.reportScope) return [];
            if (!row.workId && evidence.workId !== reportWorkspaceRunId(evidence.report.documentId)) return [];
            if (current.projectId && !isWorkScopeCompatible(row.reportScope, scopes.at(-1)!)) return [];
            scopes.push(row.reportScope);
        } else if (!row.workId) return [];
        for (const { original, result } of evidence.items) {
            const { connectionId, database } = result;
            if (original.connectionId !== connectionId || original.database !== database || !connections.has(connectionId)) return [];
            if (scopes.some(scope => !scope.connectionIds.includes(connectionId) || !isAnalysisDatabaseAllowed(scope, connectionId, database))) return [];
        }
        return [{ messageId: row.messageId, handoffId: row.handoffId, evidence }];
    });
    if (!authorized.length) return unavailable;
    const ids = authorized.flatMap(({ evidence }) => evidence.items.flatMap(item => [item.sourceArtifactId, item.artifactId]));
    const statuses = await db.artifacts.handoffAvailability({ ...owner, allowedIds, artifactIds: [...new Set(ids)] });
    const artifacts = new Map(statuses.map(row => [row.id, row]));
    const readable = (id: string, pointer: ReportResultPointer) => {
        const row = artifacts.get(id);
        // Retention removes the artifact and its rows together. The verified
        // message remains readable, but a present artifact must still match.
        return (
            !row || (row.readable && row.connectionId === pointer.connectionId && row.resultSetId === pointer.resultSetId && (!row.hasResult || row.database === pointer.database))
        );
    };
    const byMessage = new Map(authorized.map(row => [row.messageId, row]));
    return unavailable.map(fallback => {
        const row = byMessage.get(fallback.messageId);
        if (!row) return fallback;
        const { messageId, handoffId, evidence } = row;
        if (evidence.items.some(item => !readable(item.sourceArtifactId, item.original) || !readable(item.artifactId, item.result))) return fallback;
        const items = evidence.items.map(({ title, sourceArtifactId, artifactId, original, result }) => ({
            title,
            sourceArtifactId,
            artifactId,
            resultSetId: result.resultSetId,
            setIndex: result.setIndex,
            originalSql: original.sql,
            revisedSql: result.sql,
            rowCount: result.rowCount,
            resultAvailable: artifacts.get(artifactId)?.available === true,
        }));
        return { messageId, handoffId, available: true, source: evidence.source, items };
    });
}

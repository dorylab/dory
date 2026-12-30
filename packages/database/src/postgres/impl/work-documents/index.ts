import { historyOwner } from '../organization/history-access';
import { reportUpdateResults } from '@dory/shared/types/report-updates';
import { createHash, randomUUID } from 'node:crypto';
import { getDoryArtifactStore, type DoryArtifactStore } from '@dory/artifacts';
import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { canReadAttachmentSource } from '@dory/shared/types/chat-attachment';
import type { ReportWorkingDraft, ReportWorkingState } from '@dory/shared/types/report-workspace';
import type { AnalysisScope, WorkDocumentContent } from '@dory/shared/types/work-document';
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';

import { getClient } from '../../client';
import { chatSessions } from '../../schemas/chat';
import { organizationMembers } from '../../schemas/organizations/organization-members';
import { reportShareEvents, reportShares, shareReaderStates } from '../../schemas/report-shares';
import { reportAgentDrafts, reportSnapshots, reportWorkingDrafts, workDocuments, workDocumentVersions } from '../../schemas/work-documents';
import { agentContent, approvedContent, assertTargetVisual, needsAgentReview, reportEditReasons, reviewMarker, workingProposal } from './agent-review';
import { reportArtifactReference, retainReportEvidence, validateReportVersionEvidence } from './evidence-retention';
import { ReportMetricsRepository } from './metrics';

type Owner = { organizationId: string; userId: string };
type Target = Owner & { documentId: string };
type WorkingVersionInput = Target & {
    baseRevision: number;
    expectedDraftRevision: number;
    requestId: string;
    content: WorkDocumentContent;
    selection?: { revision: number; remaining: NonNullable<ReportWorkingState['updates']>; title: string; state: ReportWorkingState };
};
type Record = typeof workDocuments.$inferSelect;
type Write = Pick<Record, 'title' | 'content' | 'scope' | 'status'>;
type Writer = Pick<PostgresDBClient, 'insert' | 'select' | 'update' | 'delete' | 'execute'>;
function sameReport(left: Write, right: Write) {
    const comparable = ({ title, content, scope }: Write) => {
        const { agentWrite: _agentWrite, workspaceOrigin: _workspaceOrigin, ...report } = content;
        return JSON.stringify(canonical([title, scope, report]));
    };
    return comparable(left) === comparable(right);
}
function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object')
        return Object.fromEntries(
            Object.entries(value)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([key, item]) => [key, canonical(item)]),
        );
    return value;
}
export class PostgresWorkDocumentsRepository {
    private db!: PostgresDBClient;
    get metrics() {
        return new ReportMetricsRepository(this.db);
    }
    constructor(private readonly artifactStore: DoryArtifactStore = getDoryArtifactStore()) {}
    async init(client?: PostgresDBClient) {
        this.db = client ?? (await getClient());
    }
    private owned(input: Target) {
        return and(eq(workDocuments.id, input.documentId), eq(workDocuments.organizationId, input.organizationId), historyOwner(workDocuments, input.userId));
    }
    private async numberedHistory(documentIds: string[], db: Pick<PostgresDBClient, 'select'> = this.db) {
        if (!documentIds.length) return [];
        return db
            .select({
                documentId: workDocumentVersions.documentId,
                revision: workDocumentVersions.revision,
                version: sql<number>`(row_number() over (partition by ${workDocumentVersions.documentId} order by ${workDocumentVersions.revision}))::integer`,
                title: workDocumentVersions.title,
                createdAt: workDocumentVersions.createdAt,
                source: workDocumentVersions.source,
                sourceChatId: workDocumentVersions.sourceChatId,
            })
            .from(workDocumentVersions)
            .where(inArray(workDocumentVersions.documentId, documentIds))
            .orderBy(desc(workDocumentVersions.revision));
    }
    private async withVersion<T extends { id: string; revision: number }>(row: T, db: Pick<PostgresDBClient, 'select'> = this.db) {
        const [saved] = await db
            .select({ version: count() })
            .from(workDocumentVersions)
            .where(and(eq(workDocumentVersions.documentId, row.id), lte(workDocumentVersions.revision, row.revision)));
        return { ...row, version: saved.version || 1 };
    }
    private async getRow(input: Target) {
        const [row] = await this.db.select().from(workDocuments).where(this.owned(input));
        if (!row) throw new DatabaseError('Report not found.', 404);
        return row;
    }
    async get(input: Target) {
        return this.withVersion(await this.getRow(input));
    }
    async list(input: Owner & { query?: string; connectionId?: string; chatId?: string; archived?: boolean; archiveState?: 'active' | 'archived' | 'all' }) {
        const conditions = [
            sql`exists (select 1 from work_document_versions v where v.document_id = ${workDocuments.id})`,
            eq(workDocuments.organizationId, input.organizationId),
            historyOwner(workDocuments, input.userId),
        ];
        const archiveState = input.archiveState ?? (input.archived ? 'all' : 'active');
        if (archiveState === 'active') conditions.push(isNull(workDocuments.archivedAt));
        if (archiveState === 'archived') conditions.push(isNotNull(workDocuments.archivedAt));
        if (input.query) conditions.push(ilike(workDocuments.title, `%${input.query.replace(/[\\%_]/g, '\\$&')}%`));
        if (input.chatId)
            conditions.push(
                or(
                    eq(workDocuments.chatId, input.chatId),
                    sql`exists (
            select 1 from work_document_versions v where v.document_id = ${workDocuments.id} and v.source_chat_id = ${input.chatId}
        )`,
                )!,
            );
        if (input.connectionId) conditions.push(sql`${workDocuments.scope}->'connectionIds' @> ${JSON.stringify([input.connectionId])}::jsonb`);
        return this.db
            .select({
                id: workDocuments.id,
                sourceMessageId: sql<
                    string | null
                >`case when left(${workDocuments.creationKey}, length(${workDocuments.chatId}) + 1) = ${workDocuments.chatId} || ':' then substring(${workDocuments.creationKey} from length(${workDocuments.chatId}) + 2) else null end`,
                summary: sql<string>`left(${workDocuments.content}->>'markdown', 280)`,
                sourceLabels: sql<string[]>`coalesce((
                    select jsonb_agg(label order by label) from (
                        select distinct btrim(label) as label
                        from jsonb_array_elements(coalesce(${workDocuments.content}->'evidence', '[]'::jsonb)) as evidence
                        cross join lateral (
                            select evidence->>'connectionName' as label
                            union all
                            select file->>'filename'
                            from jsonb_array_elements(coalesce(evidence->'attachmentSource'->'files', '[]'::jsonb)) as file
                        ) labels
                        where nullif(btrim(label), '') is not null
                    ) sources
                ), '[]'::jsonb)`,
                title: workDocuments.title,
                chatId: workDocuments.chatId,
                scope: workDocuments.scope,
                revision: workDocuments.revision,
                version: sql<number>`(select count(*)::integer from work_document_versions v where v.document_id = ${workDocuments.id})`,
                status: workDocuments.status,
                archivedAt: workDocuments.archivedAt,
                createdAt: workDocuments.createdAt,
                updatedAt: workDocuments.updatedAt,
            })
            .from(workDocuments)
            .where(and(...conditions))
            .orderBy(desc(workDocuments.updatedAt))
            .limit(100);
    }
    async listReferencingArtifact(input: Owner & { artifactId: string }) {
        const reference = JSON.stringify([{ artifactId: input.artifactId }]);
        const rows = await this.db
            .select({
                id: workDocuments.id,
                title: workDocuments.title,
                revision: sql<number | null>`case
                    when ${workDocuments.content}->'evidence' @> ${reference}::jsonb then ${workDocuments.revision}
                    else (select max(v.revision) from ${workDocumentVersions} v
                        where v.document_id = ${workDocuments.id} and v.content->'evidence' @> ${reference}::jsonb)
                    end`,
            })
            .from(workDocuments)
            .where(
                and(
                    eq(workDocuments.organizationId, input.organizationId),
                    historyOwner(workDocuments, input.userId),
                    reportArtifactReference(input.organizationId, input.artifactId, workDocuments.id),
                ),
            )
            .orderBy(desc(workDocuments.updatedAt));
        // Pending SQL candidates are retained for recovery but are not report citations yet.
        return rows.flatMap(row => (row.revision === null ? [] : [{ id: row.id, title: row.title, revision: row.revision }]));
    }

    async findByCreationKey(input: Owner & { creationKey: string }) {
        const [row] = await this.db
            .select()
            .from(workDocuments)
            .where(
                and(
                    eq(workDocuments.organizationId, input.organizationId),
                    historyOwner(workDocuments, input.userId),
                    eq(workDocuments.creationKey, input.creationKey),
                    isNull(workDocuments.archivedAt),
                ),
            );
        return row ? this.withVersion(row) : null;
    }
    async create(input: Owner & { creationKey: string; chatId?: string | null; title: string; scope: AnalysisScope; content: WorkDocumentContent }) {
        let inserted = false;
        const document = await this.db.transaction(async tx => {
            const [retry] = await tx
                .select()
                .from(workDocuments)
                .where(and(eq(workDocuments.organizationId, input.organizationId), historyOwner(workDocuments, input.userId), eq(workDocuments.creationKey, input.creationKey)));
            if (retry) return this.withVersion(retry, tx);
            await retainReportEvidence(tx, input.organizationId, input.content.evidence);
            const [created] = await tx
                .insert(workDocuments)
                .values({ ...input, chatId: input.chatId ?? null })
                .onConflictDoNothing()
                .returning();
            if (!created) {
                const [existing] = await tx
                    .select()
                    .from(workDocuments)
                    .where(
                        and(eq(workDocuments.organizationId, input.organizationId), historyOwner(workDocuments, input.userId), eq(workDocuments.creationKey, input.creationKey)),
                    );
                return this.withVersion(existing!, tx);
            }
            if (input.content.markdown.trim() || input.content.visuals.length) await tx.insert(workDocumentVersions).values(this.version(created, 'agent'));
            inserted = true;
            return this.withVersion(created, tx);
        });
        if (inserted) await this.metrics.record('created', { organizationId: input.organizationId, userId: input.userId, documentId: document.id });
        return document;
    }
    /** Fork a saved revision, never the mutable working copy or an in-progress agent edit. */
    async saveAs(input: Target & { revision: number; title: string; requestId: string; chatId?: string }) {
        let inserted = false;
        const document = await this.db.transaction(async tx => {
            const [original] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!original || original.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            const [saved] = await tx
                .select()
                .from(workDocumentVersions)
                .where(and(eq(workDocumentVersions.documentId, original.id), eq(workDocumentVersions.revision, input.revision)));
            if (!saved) throw new DatabaseError('REPORT_VERSION_REMOVED', 410);
            if (saved.status !== 'ready' || saved.content.diagnostics?.length || saved.content.evidenceGroups?.some(group => group.needsReview))
                throw new DatabaseError('Only completed report versions can be copied.', 409);
            const { userId, organizationId, title } = input;
            const chatId = input.chatId ?? original.chatId;
            if (input.chatId) {
                const [session] = await tx
                    .select({ projectId: chatSessions.projectId })
                    .from(chatSessions)
                    .where(
                        and(
                            eq(chatSessions.id, input.chatId),
                            eq(chatSessions.organizationId, organizationId),
                            historyOwner(chatSessions, userId),
                            eq(chatSessions.type, 'global'),
                            isNull(chatSessions.archivedAt),
                        ),
                    )
                    .for('share');
                if (!session || session.projectId !== (saved.scope.projectId ?? null)) throw new DatabaseError('Work unavailable or outside the report project.', 403);
            }
            if (saved.content.evidence.some(item => !canReadAttachmentSource(item.attachmentSource, userId, chatId)))
                throw new DatabaseError('Attachments are restricted to their original Work.', 403);

            // The source lock serializes retries for this version, including a lost HTTP response.
            const creationKey =
                'save-as:' +
                createHash('sha256')
                    .update(JSON.stringify([original.id, saved.revision, chatId, title, input.requestId]))
                    .digest('hex');
            const [retry] = await tx
                .select()
                .from(workDocuments)
                .where(and(eq(workDocuments.organizationId, organizationId), historyOwner(workDocuments, userId), eq(workDocuments.creationKey, creationKey)));
            if (retry?.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            if (retry) return this.withVersion(retry, tx);
            const { agentWrite: _agent, workspaceOrigin: _workspace, reviewedEvidenceGroupIds: _review, ...content } = saved.content;
            await validateReportVersionEvidence(tx, this.artifactStore, organizationId, content.evidence, original.id);
            const [created] = await tx
                .insert(workDocuments)
                .values({ userId, organizationId, title, chatId, creationKey, sourceHistory: original.sourceHistory, scope: saved.scope, content, status: 'ready' })
                .returning();
            const frozen = await this.snapshotContent(created.id, content, tx, true);
            const [copy] = await tx.update(workDocuments).set({ content: frozen }).where(eq(workDocuments.id, created.id)).returning();
            await tx.insert(workDocumentVersions).values({ ...this.version(copy, 'user'), sourceChatId: chatId });
            inserted = true;
            return this.withVersion(copy, tx);
        });
        if (inserted) await this.metrics.record('created', { organizationId: input.organizationId, userId: input.userId, documentId: document.id });
        return document;
    }
    private async snapshotContent(documentId: string, content: WorkDocumentContent, tx: Pick<PostgresDBClient, 'insert'>, includeLegacy = false): Promise<WorkDocumentContent> {
        if (!content.format && !includeLegacy) return content;
        const evidence = await Promise.all(
            content.evidence.map(async item => {
                const { snapshotId: _previous, ...payload } = item;
                const snapshotId = `snap_${createHash('sha256')
                    .update(JSON.stringify(canonical([documentId, payload])))
                    .digest('hex')}`;
                const frozen = { ...payload, snapshotId };
                await tx.insert(reportSnapshots).values({ id: snapshotId, documentId, evidence: frozen }).onConflictDoNothing();
                return frozen;
            }),
        );
        const embeds =
            content.embeds &&
            Object.fromEntries(
                Object.entries(content.embeds).map(([key, embed]) => [
                    key,
                    {
                        ...embed,
                        snapshotId: evidence.find(item => item.artifactId === embed.artifactId)?.snapshotId ?? '',
                    },
                ]),
            );
        return { ...content, evidence, ...(embeds ? { embeds } : {}) };
    }

    private draftOwned(input: Target & { baseRevision: number }) {
        return and(
            eq(reportWorkingDrafts.documentId, input.documentId),
            eq(reportWorkingDrafts.organizationId, input.organizationId),
            eq(reportWorkingDrafts.userId, input.userId),
            eq(reportWorkingDrafts.baseRevision, input.baseRevision),
        );
    }
    async workingDraft(input: Target & { baseRevision: number }) {
        await this.getRow(input);
        const [row] = await this.db.select().from(reportWorkingDrafts).where(this.draftOwned(input));
        return row ?? null;
    }
    /** Reading a report must not create a draft. A saved draft keeps its original baseRevision. */
    async currentWorkingDraft(input: Target & { revision: number }) {
        const document = await this.getRow(input);
        if (document.archivedAt || document.revision !== input.revision) return null;
        const [row] = await this.db
            .select()
            .from(reportWorkingDrafts)
            .where(
                and(
                    eq(reportWorkingDrafts.organizationId, input.organizationId),
                    eq(reportWorkingDrafts.userId, input.userId),
                    eq(reportWorkingDrafts.documentId, input.documentId),
                    eq(reportWorkingDrafts.expectedReportRevision, input.revision),
                ),
            )
            .orderBy(desc(reportWorkingDrafts.updatedAt))
            .limit(1);
        return row ?? null;
    }
    async initializeWorkingDraft(input: Target & { baseRevision: number; state: ReportWorkingState; recoverUpdates?: boolean; requireCurrent?: boolean }) {
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            if (input.requireCurrent && current.revision !== input.baseRevision)
                throw new DatabaseError('Historical snapshots are read-only. Open the latest version to edit.', 409);
            const [existing] = await tx
                .select()
                .from(reportWorkingDrafts)
                .where(
                    and(
                        eq(reportWorkingDrafts.documentId, input.documentId),
                        eq(reportWorkingDrafts.organizationId, input.organizationId),
                        eq(reportWorkingDrafts.userId, input.userId),
                        or(
                            eq(reportWorkingDrafts.baseRevision, input.baseRevision),
                            current.revision === input.baseRevision ? eq(reportWorkingDrafts.expectedReportRevision, input.baseRevision) : undefined,
                        ),
                    ),
                )
                .orderBy(desc(reportWorkingDrafts.updatedAt))
                .limit(1);
            let state = input.state;
            if (input.recoverUpdates && current.revision === input.baseRevision) {
                const stale = await tx
                    .select()
                    .from(reportWorkingDrafts)
                    .where(
                        and(
                            eq(reportWorkingDrafts.documentId, input.documentId),
                            eq(reportWorkingDrafts.userId, input.userId),
                            eq(reportWorkingDrafts.organizationId, input.organizationId),
                            sql`${reportWorkingDrafts.expectedReportRevision} < ${current.revision} and jsonb_array_length(coalesce(${reportWorkingDrafts.state}->'updates', '[]'::jsonb)) > 0`,
                        ),
                    )
                    .orderBy(desc(reportWorkingDrafts.updatedAt))
                    .for('update');
                if (stale.length) {
                    // Different revisions can stage the same tab under different item IDs.
                    // Keep the active draft first, then the most recently edited older draft.
                    const updates = [...(existing?.state.updates ?? [])];
                    const ids = new Set(updates.map(item => item.id));
                    const tabs = new Set(updates.map(item => item.tabId));
                    for (const previous of stale) {
                        for (const item of previous.state.updates ?? []) {
                            if (ids.has(item.id) || tabs.has(item.tabId)) continue;
                            ids.add(item.id);
                            tabs.add(item.tabId);
                            updates.push({ ...item, needsReview: true, ...('selected' in item ? { selected: false } : {}) });
                        }
                        await tx
                            .update(reportWorkingDrafts)
                            .set({ state: { ...previous.state, updates: [] }, revision: previous.revision + 1 })
                            .where(eq(reportWorkingDrafts.id, previous.id));
                    }
                    state = { ...(existing?.state ?? input.state), updates };
                    if (existing) {
                        const [recovered] = await tx
                            .update(reportWorkingDrafts)
                            .set({ state, revision: existing.revision + 1 })
                            .where(eq(reportWorkingDrafts.id, existing.id))
                            .returning();
                        return recovered;
                    }
                }
            }
            if (existing) return existing;
            const [base] = await tx
                .select()
                .from(workDocumentVersions)
                .where(and(eq(workDocumentVersions.documentId, input.documentId), eq(workDocumentVersions.revision, input.baseRevision)));
            if (!base) throw new DatabaseError('Version not found.', 404);
            await retainReportEvidence(tx, input.organizationId, [...input.state.content.evidence, ...(input.state.canvas?.undo?.content.evidence ?? [])], input.documentId);
            await tx
                .insert(reportWorkingDrafts)
                .values({
                    documentId: input.documentId,
                    organizationId: input.organizationId,
                    userId: input.userId,
                    baseRevision: input.baseRevision,
                    expectedReportRevision: current.revision,
                    state,
                })
                .onConflictDoNothing();
            const [draft] = await tx.select().from(reportWorkingDrafts).where(this.draftOwned(input));
            return draft;
        });
    }
    async saveWorkingDraft(input: Target & { revision?: number; baseRevision: number; expectedDraftRevision: number; state: ReportWorkingState }) {
        return this.db.transaction(async tx => {
            const [document] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!document || document.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            if (input.revision !== undefined && input.revision !== document.revision) throw new DatabaseError('The report changed. Review the latest version.', 409);
            await retainReportEvidence(tx, input.organizationId, [...input.state.content.evidence, ...(input.state.canvas?.undo?.content.evidence ?? [])], input.documentId);
            if (input.revision !== undefined)
                await retainReportEvidence(
                    tx,
                    input.organizationId,
                    (input.state.updates ?? []).flatMap(item => reportUpdateResults(item).map(result => ({ artifactId: 'artifact_' + result.resultSetId }))),
                    input.documentId,
                );
            const [row] = await tx
                .update(reportWorkingDrafts)
                .set({ state: input.state, revision: sql`${reportWorkingDrafts.revision} + 1`, updatedAt: new Date() })
                .where(
                    and(this.draftOwned(input), eq(reportWorkingDrafts.revision, input.expectedDraftRevision), eq(reportWorkingDrafts.expectedReportRevision, document.revision)),
                )
                .returning();
            if (!row) throw new DatabaseError('This working draft changed in another window. Your local edits have been retained.', 409);
            return row;
        });
    }
    // Executions append trusted records independently of autosave; they never apply themselves.
    async recordWorkingResult(input: Target & { baseRevision: number; resultId: string; result: ReportWorkingDraft['results'][string] }) {
        await this.db.transaction(async tx => {
            const [document] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!document || document.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            // Execution records are recoverable until ordinary result expiry; only adopted results are retained.
            const [row] = await tx
                .update(reportWorkingDrafts)
                .set({ results: sql`${reportWorkingDrafts.results} || ${JSON.stringify({ [input.resultId]: input.result })}::jsonb` })
                .where(this.draftOwned(input))
                .returning();
            if (!row) throw new DatabaseError('Working draft not found.', 404);
        });
    }
    async savedWorkingVersion(input: Target & { requestId: string; baseRevision: number; expectedDraftRevision: number }) {
        await this.getRow(input);
        const [row] = await this.db
            .select()
            .from(workDocumentVersions)
            .where(and(eq(workDocumentVersions.documentId, input.documentId), eq(workDocumentVersions.requestKey, `workspace:${input.requestId}`)));
        if (!row) return null;
        if (row.content.workspaceOrigin?.baseRevision !== input.baseRevision || row.content.workspaceOrigin?.draftRevision !== input.expectedDraftRevision)
            throw new DatabaseError('Save request already used for another draft.', 409);
        return this.getVersion({ ...input, revision: row.revision });
    }
    async saveWorkingVersion(input: WorkingVersionInput) {
        return this.metrics.observeSave(input, () => this.persistWorkingVersion(input));
    }
    private async persistWorkingVersion(input: WorkingVersionInput) {
        const revision = await this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            // Idempotency is checked before the revision check, including after a lost response.
            const requestKey = `workspace:${input.requestId}`;
            const [retry] = await tx
                .select()
                .from(workDocumentVersions)
                .where(and(eq(workDocumentVersions.documentId, input.documentId), eq(workDocumentVersions.requestKey, requestKey)));
            if (retry) {
                if (retry.content.workspaceOrigin?.baseRevision !== input.baseRevision || retry.content.workspaceOrigin?.draftRevision !== input.expectedDraftRevision)
                    throw new DatabaseError('Save request already used for another draft.', 409);
                return retry.revision;
            }
            const [draft] = await tx.select().from(reportWorkingDrafts).where(this.draftOwned(input)).for('update');
            if (!draft || draft.revision !== input.expectedDraftRevision || current.revision !== draft.expectedReportRevision)
                throw new DatabaseError('The report or working draft changed. Your draft is preserved; open the latest version to resolve the conflict.', 409);
            if (input.selection && current.revision !== input.selection.revision) throw new DatabaseError('Report changed. Review the latest revision.', 409);
            if (!input.selection && draft.state.proseNeedsReview) throw new DatabaseError('Review the report text after applying new data.', 400);
            if (input.content.evidenceGroups?.some(group => group.needsReview)) throw new DatabaseError('Review the changed report evidence before saving a version.', 400);
            const [base] = await tx
                .select()
                .from(workDocumentVersions)
                .where(and(eq(workDocumentVersions.documentId, input.documentId), eq(workDocumentVersions.revision, input.baseRevision)));
            if (!base) throw new DatabaseError('Base version unavailable.', 404);
            const title = input.selection?.title ?? draft.state.title;
            if (sameReport(current, { ...current, title, content: input.content })) return current.revision;
            const row = await this.writeVersion(
                tx,
                current,
                {
                    content: { ...input.content, workspaceOrigin: { baseRevision: input.baseRevision, draftRevision: input.expectedDraftRevision } },
                    // A title or prose edit must not remove explicitly selected sources
                    // just because none of their results are currently embedded.
                    scope:
                        input.selection || current.scope.connectionMode === 'manual'
                            ? current.scope
                            : {
                                  ...base.scope,
                                  connectionIds: [...new Set(input.content.evidence.flatMap(e => (e.connectionId ? [e.connectionId] : [])))],
                                  databasesByConnection: Object.fromEntries(
                                      [...new Set(input.content.evidence.flatMap(e => (e.connectionId ? [e.connectionId] : [])))].flatMap(connectionId => {
                                          const databases = [
                                              ...new Set(
                                                  input.content.evidence.flatMap(e => (e.connectionId === connectionId && e.sourceDatabaseName ? [e.sourceDatabaseName] : [])),
                                              ),
                                          ];
                                          return databases.length ? [[connectionId, databases]] : [];
                                      }),
                                  ),
                              },
                    title,
                    status: 'ready',
                },
                'workspace',
                requestKey,
            );
            const content = row.content;
            if (row.revision === current.revision) return row.revision;
            if (input.selection) {
                // Leave the previous version's independent report edits available to its author.
                await tx
                    .update(reportWorkingDrafts)
                    .set({ state: { ...draft.state, updates: [] }, revision: draft.revision + 1 })
                    .where(this.draftOwned(input));
                await tx.insert(reportWorkingDrafts).values({
                    organizationId: input.organizationId,
                    documentId: input.documentId,
                    userId: input.userId,
                    baseRevision: row.revision,
                    expectedReportRevision: row.revision,
                    state: {
                        ...input.selection.state,
                        content,
                        baseline: { revision: row.revision, version: row.version, title: row.title, content },
                        updates: input.selection.remaining,
                    },
                });
                return row.revision;
            }
            await tx
                .update(reportWorkingDrafts)
                .set({
                    expectedReportRevision: row.revision,
                    revision: draft.revision + 1,
                    state: {
                        ...draft.state,
                        content,
                        proseNeedsReview: false,
                        baseline: { revision: row.revision, version: row.version, title: row.title, content },
                        canvas: draft.state.canvas
                            ? { ...draft.state.canvas, baselineBlocks: draft.state.canvas.blocks, baselineRevision: row.revision, undo: undefined }
                            : undefined,
                    },
                })
                .where(this.draftOwned(input));
            return row.revision;
        });
        return this.getVersion({ ...input, revision });
    }

    private version(row: Record, source: typeof workDocumentVersions.$inferSelect.source) {
        return { documentId: row.id, revision: row.revision, title: row.title, content: row.content, scope: row.scope, status: row.status, source };
    }
    private async writeVersion(
        tx: Writer,
        current: Record,
        input: Write,
        source: typeof workDocumentVersions.$inferSelect.source,
        requestKey?: string,
        sourceChatId?: string | null,
    ) {
        if (input.content.diagnostics?.length || input.content.evidenceGroups?.some(group => group.needsReview))
            throw new DatabaseError('Fix the report syntax and review changed evidence before saving.', 400);
        if (source !== 'restore') await validateReportVersionEvidence(tx, this.artifactStore, current.organizationId, input.content.evidence, current.id);
        const content = source === 'restore' ? input.content : await this.snapshotContent(current.id, input.content, tx);
        if (source !== 'restore' && sameReport(current, { ...input, content })) return this.withVersion(current, tx);
        const revision = current.revision + 1;
        if (source === 'agent' && content.agentWrite) content.agentWrite = { ...content.agentWrite, revision };
        const [row] = await tx
            .update(workDocuments)
            .set({
                title: input.title,
                content,
                scope: input.scope,
                status: input.status,
                revision,
                updatedAt: new Date(),
            })
            .where(eq(workDocuments.id, current.id))
            .returning();
        await tx.insert(workDocumentVersions).values({ ...this.version(row, source), requestKey, sourceChatId });
        return this.withVersion(row, tx);
    }
    async savedRequest(input: Target & { requestKey: string }) {
        await this.getRow(input);
        const [saved] = await this.db
            .select({ revision: workDocumentVersions.revision })
            .from(workDocumentVersions)
            .where(and(eq(workDocumentVersions.documentId, input.documentId), eq(workDocumentVersions.requestKey, input.requestKey)));
        return saved ? this.getVersion({ ...input, revision: saved.revision }) : null;
    }
    /** Only approved layout overrides and visual titles cross this boundary. The owner's report content and scope are read under the same lock. */
    async applySharedLayout(
        input: Target & {
            shareId: string;
            grantRevision: number;
            editorId: string;
            expectedRevision: number;
            placements: import('@dory/shared/types/work-document').ReportPlacement[];
            titles: { visualId: string; title: string; precision?: number | null; chartType?: 'bar' | 'line' | 'area' }[];
        },
    ) {
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            const [grant] = await tx
                .select()
                .from(reportShares)
                .where(
                    and(
                        eq(reportShares.id, input.shareId),
                        eq(reportShares.grantRevision, input.grantRevision),
                        eq(reportShares.organizationId, input.organizationId),
                        eq(reportShares.userId, input.userId),
                        eq(reportShares.documentId, current.id),
                        isNull(reportShares.revokedAt),
                        sql`${reportShares.expiresAt} > now()`,
                    ),
                )
                .for('share');
            if (!grant || !grant.grantConfig.actions?.includes('edit') || !['member', 'organization'].includes(grant.kind) || grant.grantConfig.parentId)
                throw new DatabaseError('Edit unavailable.', 403);
            const [member] = await tx
                .select({ id: organizationMembers.id })
                .from(organizationMembers)
                .where(
                    and(
                        eq(organizationMembers.organizationId, input.organizationId),
                        eq(organizationMembers.userId, input.editorId),
                        or(isNull(organizationMembers.status), eq(organizationMembers.status, 'active')),
                    ),
                )
                .for('share');
            if (!member || (grant.kind === 'member' && grant.memberId !== member.id)) throw new DatabaseError('Edit unavailable.', 403);
            if (current.revision !== input.expectedRevision) throw new DatabaseError('Report changed. Review the latest layout.', 409);
            const layout = current.content.layouts?.unified ? 'dashboard' : grant.layout;
            const layouts = { version: 1 as const, defaultLayout: 'document' as const, ...current.content.layouts, [layout]: input.placements };
            const content = structuredClone(current.content);
            for (const { visualId, title, precision, chartType } of input.titles) {
                const visual = content.visuals.find(item => item.id === visualId);
                if (!visual || !title.trim() || title.length > 300) throw new DatabaseError('Edit unavailable.', 403);
                visual.title = title;
                const embed = content.embeds?.[visualId];
                if (embed) embed.config.title = title;
                if (precision !== undefined) {
                    if (!visual.metric || (precision !== null && (!Number.isInteger(precision) || precision < 0 || precision > 12)))
                        throw new DatabaseError('Edit unavailable.', 403);
                    if (precision === null) delete visual.metric.precision;
                    else visual.metric.precision = precision;
                    if (embed?.type === 'metric') embed.config.metric = visual.metric;
                }
                if (chartType !== undefined) {
                    if (!visual.chart || visual.chart.type === 'pie' || visual.chartSpec || visual.chartData || !['bar', 'line', 'area'].includes(chartType))
                        throw new DatabaseError('Edit unavailable.', 403);
                    visual.chart.type = chartType;
                    if (embed?.type === 'chart') embed.config.chart = visual.chart;
                }
            }
            const saved = await this.writeVersion(tx, current, { ...current, content: { ...content, layouts } }, 'user');
            await tx
                .insert(reportShareEvents)
                .values({ shareId: grant.id, actorId: input.editorId, operation: 'edit', baseRevision: current.revision, savedRevision: saved.revision });
            await tx
                .update(shareReaderStates)
                .set({ draft: null })
                .where(and(eq(shareReaderStates.shareId, grant.id), eq(shareReaderStates.userId, input.editorId)));
            return { revision: saved.revision, version: saved.version };
        });
    }
    async update(input: Target & Write & { expectedRevision: number; source: 'user' | 'agent' | 'restore'; requestKey?: string }) {
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            if (input.requestKey) {
                const [saved] = await tx
                    .select()
                    .from(workDocumentVersions)
                    .where(and(eq(workDocumentVersions.documentId, current.id), eq(workDocumentVersions.requestKey, input.requestKey)));
                if (saved)
                    return this.withVersion(
                        { ...current, title: saved.title, content: saved.content, scope: saved.scope, status: saved.status, revision: saved.revision, updatedAt: saved.createdAt },
                        tx,
                    );
            }
            if (current.revision !== input.expectedRevision) throw new DatabaseError('Report changed. Reload the latest version before saving.', 409);
            return this.writeVersion(tx, current, input, input.source, input.requestKey);
        });
    }
    async completedAgent(input: Target & { requestId: string }) {
        const saved = await this.savedRequest({ ...input, requestKey: 'agent:' + input.requestId });
        if (saved) return saved;
        const [receipt] = await this.db
            .select({ revision: reportAgentDrafts.completedRevision })
            .from(reportAgentDrafts)
            .where(and(eq(reportAgentDrafts.documentId, input.documentId), eq(reportAgentDrafts.requestId, input.requestId), isNotNull(reportAgentDrafts.completedRevision)));
        return receipt?.revision ? this.getVersion({ ...input, revision: receipt.revision }) : null;
    }
    async discardAgent(input: Target & { requestId: string }) {
        await this.getRow(input);
        await this.db
            .delete(reportAgentDrafts)
            .where(
                and(
                    eq(reportAgentDrafts.documentId, input.documentId),
                    eq(reportAgentDrafts.requestId, input.requestId),
                    isNull(reportAgentDrafts.completedRevision),
                    sql`${reportAgentDrafts.content} -> 'pendingEdit' is null`,
                ),
            );
    }
    /** Seed only an interactive Work edit. External MCP and scheduled reports retain their own version contract. */
    async beginWorkingProposal(input: Target & { requestId: string; draft: ReportWorkingDraft; content: WorkDocumentContent }) {
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            const [draft] = await tx
                .select()
                .from(reportWorkingDrafts)
                .where(this.draftOwned({ ...input, baseRevision: input.draft.baseRevision }));
            if (!draft || draft.id !== input.draft.id || draft.revision !== input.draft.revision || draft.expectedReportRevision !== current.revision)
                throw new DatabaseError('Report draft changed. Review the latest draft.', 409);
            const content = {
                ...agentContent(input.content),
                workingProposal: { draftId: draft.id, userId: draft.userId, baseRevision: draft.baseRevision, revision: draft.revision },
            };
            await tx.insert(reportAgentDrafts).values({
                documentId: current.id,
                requestId: input.requestId,
                revision: current.revision,
                baseRevision: current.revision,
                status: current.status,
                scope: current.scope,
                title: draft.state.title,
                content,
            });
        });
    }

    /** The proposal is consumed and its draft updated under the same lock. No immutable version is created. */
    async acceptWorkingProposal(
        input: Target & {
            requestId: string;
            token: string;
            reviewedEvidenceGroupIds?: string[];
            merge: (state: ReportWorkingState, content: WorkDocumentContent, title: string) => ReportWorkingState;
        },
    ) {
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            const predicate = and(eq(reportAgentDrafts.documentId, current.id), eq(reportAgentDrafts.requestId, input.requestId));
            const [proposal] = await tx.select().from(reportAgentDrafts).where(predicate).for('update');
            const origin = proposal && workingProposal(proposal.content);
            if (!origin || origin.userId !== input.userId || reviewMarker(proposal.content)?.token !== input.token || proposal.status !== 'ready')
                throw new DatabaseError('This edit is no longer pending.', 409);
            const [draft] = await tx
                .select()
                .from(reportWorkingDrafts)
                .where(this.draftOwned({ ...input, baseRevision: origin.baseRevision }))
                .for('update');
            if (
                !draft ||
                draft.id !== origin.draftId ||
                draft.revision !== origin.revision ||
                current.revision !== proposal.baseRevision ||
                draft.expectedReportRevision !== current.revision
            )
                throw new DatabaseError('Report draft changed. Review the latest draft.', 409);
            const state = input.merge(draft.state, approvedContent(proposal.content, input.reviewedEvidenceGroupIds), proposal.title);
            await retainReportEvidence(tx, input.organizationId, [...state.content.evidence, ...(state.canvas?.undo?.content.evidence ?? [])], input.documentId);
            await tx
                .update(reportWorkingDrafts)
                .set({ state, revision: draft.revision + 1, updatedAt: new Date() })
                .where(eq(reportWorkingDrafts.id, draft.id));
            await tx.delete(reportAgentDrafts).where(predicate);
            return { draftRevision: draft.revision + 1 };
        });
    }

    async agentView(input: Target & { requestId: string }) {
        const row = await this.get(input);
        const [draft] = await this.db
            .select()
            .from(reportAgentDrafts)
            .where(and(eq(reportAgentDrafts.documentId, row.id), eq(reportAgentDrafts.requestId, input.requestId)));
        if (draft && workingProposal(draft.content) && workingProposal(draft.content)?.userId !== input.userId) throw new DatabaseError('Report draft unavailable.', 403);
        return draft ? { ...row, title: draft.title, scope: draft.scope, content: agentContent(draft.content), revision: draft.revision, status: draft.status } : row;
    }
    async stageAgent(input: Target & Write & { requestId: string; expectedRevision: number; sourceChatId?: string }) {
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            const [previous] = await tx
                .select()
                .from(reportAgentDrafts)
                .where(and(eq(reportAgentDrafts.documentId, current.id), eq(reportAgentDrafts.requestId, input.requestId)));
            const [committed] = await tx
                .select({ revision: workDocumentVersions.revision })
                .from(workDocumentVersions)
                .where(and(eq(workDocumentVersions.documentId, current.id), eq(workDocumentVersions.requestKey, 'agent:' + input.requestId)));
            if (previous && reviewMarker(previous.content)) throw new DatabaseError('This edit is awaiting review.', 409);
            if (previous?.completedRevision || committed) throw new DatabaseError('This turn has already saved its report.', 409);
            if ((previous?.revision ?? current.revision) !== input.expectedRevision || (previous && previous.baseRevision !== current.revision))
                throw new DatabaseError('Report changed. Read the latest report before editing.', 409);
            await retainReportEvidence(tx, input.organizationId, input.content.evidence, input.documentId);
            const origin = previous && workingProposal(previous.content);
            if (origin && origin.userId !== input.userId) throw new DatabaseError('Report draft unavailable.', 403);
            const content = { ...agentContent(input.content), ...(origin ? { workingProposal: origin } : {}) };
            const state = { title: input.title, scope: input.scope, content, status: input.status, revision: input.expectedRevision + 1 };
            const [staged] = await tx
                .insert(reportAgentDrafts)
                .values({ ...state, documentId: current.id, requestId: input.requestId, sourceChatId: input.sourceChatId, baseRevision: current.revision })
                .onConflictDoUpdate({ target: [reportAgentDrafts.documentId, reportAgentDrafts.requestId], set: state })
                .returning();
            return { ...(await this.withVersion(current, tx)), ...state, content: staged.content };
        });
    }
    async pendingAgentEdits(input: Target & { requestId?: string }) {
        const current = await this.get(input);
        if (current.archivedAt) return [];
        const drafts = await this.db
            .select()
            .from(reportAgentDrafts)
            .where(
                and(
                    eq(reportAgentDrafts.documentId, input.documentId),
                    input.requestId ? eq(reportAgentDrafts.requestId, input.requestId) : undefined,
                    isNull(reportAgentDrafts.completedRevision),
                    sql`${reportAgentDrafts.content} -> 'pendingEdit' is not null`,
                ),
            );
        const reviews = [];
        for (const draft of drafts) {
            const marker = reviewMarker(draft.content);
            const origin = workingProposal(draft.content);
            if (!marker || (origin && origin.userId !== input.userId)) continue;
            const working = origin ? await this.workingDraft({ ...input, baseRevision: origin.baseRevision }) : null;
            const before = working ? { ...current, title: working.state.title, content: working.state.content } : current;
            const stale = Boolean(origin && (!working || working.id !== origin.draftId || working.revision !== origin.revision));
            reviews.push({ current: before, draft, ...marker, reasons: reportEditReasons(before, draft), workingProposal: Boolean(origin), stale });
        }
        return reviews;
    }

    async cancelAgentEdit(input: Target & { requestId: string; token: string }) {
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            const predicate = and(eq(reportAgentDrafts.documentId, current.id), eq(reportAgentDrafts.requestId, input.requestId));
            const [draft] = await tx.select().from(reportAgentDrafts).where(predicate);
            if (!draft) {
                const [saved] = await tx
                    .select({ id: workDocumentVersions.documentId })
                    .from(workDocumentVersions)
                    .where(and(eq(workDocumentVersions.documentId, current.id), eq(workDocumentVersions.requestKey, 'agent:' + input.requestId)));
                if (saved) throw new DatabaseError('This edit was already saved.', 409);
                return;
            }
            if (workingProposal(draft.content) && workingProposal(draft.content)?.userId !== input.userId) throw new DatabaseError('Report draft unavailable.', 403);
            if (reviewMarker(draft.content)?.token !== input.token) throw new DatabaseError('This edit is no longer pending.', 409);
            await tx.delete(reportAgentDrafts).where(predicate);
        });
    }

    async finishAgent(input: Target & { requestId: string; approvalToken?: string; reviewedEvidenceGroupIds?: string[]; targetVisualId?: string }) {
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt) throw new DatabaseError('Report unavailable.', 404);
            const predicate = and(eq(reportAgentDrafts.documentId, current.id), eq(reportAgentDrafts.requestId, input.requestId));
            const [draft] = await tx.select().from(reportAgentDrafts).where(predicate);
            if (!draft || draft.completedRevision) {
                const [saved] = await tx
                    .select()
                    .from(workDocumentVersions)
                    .where(
                        and(
                            eq(workDocumentVersions.documentId, current.id),
                            draft?.completedRevision ? eq(workDocumentVersions.revision, draft.completedRevision) : eq(workDocumentVersions.requestKey, 'agent:' + input.requestId),
                        ),
                    );
                if (saved)
                    return this.withVersion({ ...current, title: saved.title, scope: saved.scope, content: saved.content, status: saved.status, revision: saved.revision }, tx);
                throw new DatabaseError('No completed report update in this turn.', 409);
            }
            if (draft.status !== 'ready' || draft.baseRevision !== current.revision) throw new DatabaseError('Report changed or the update is incomplete.', 409);
            const marker = reviewMarker(draft.content);
            const origin = workingProposal(draft.content);
            if (origin && (origin.userId !== input.userId || input.approvalToken !== undefined)) throw new DatabaseError('Review this proposal in the working draft.', 409);
            if (origin) {
                const [working] = await tx
                    .select()
                    .from(reportWorkingDrafts)
                    .where(this.draftOwned({ ...input, baseRevision: origin.baseRevision }));
                if (!working || working.id !== origin.draftId || working.revision !== origin.revision || draft.revision === draft.baseRevision)
                    throw new DatabaseError('Report draft changed or the update is incomplete.', 409);
                if (input.targetVisualId) assertTargetVisual(working.state, draft, input.targetVisualId);
            } else if (input.targetVisualId) assertTargetVisual(current, draft, input.targetVisualId);
            if (input.approvalToken !== undefined) {
                if (!marker || marker.token !== input.approvalToken) throw new DatabaseError('This edit is no longer pending.', 409);
                draft.content = approvedContent(draft.content, input.reviewedEvidenceGroupIds);
            } else if (origin || marker || needsAgentReview(current, draft)) {
                if (!marker) {
                    const content = { ...draft.content, pendingEdit: { token: randomUUID(), submittedAt: new Date().toISOString() } };
                    await tx.update(reportAgentDrafts).set({ content }).where(predicate);
                }
                return { ...(await this.withVersion(current, tx)), pendingReview: true };
            }
            const row = await this.writeVersion(tx, current, draft, 'agent', 'agent:' + input.requestId, draft.sourceChatId);
            if (row.revision === current.revision) await tx.update(reportAgentDrafts).set({ completedRevision: row.revision, content: current.content }).where(predicate);
            else await tx.delete(reportAgentDrafts).where(predicate);
            return row;
        });
    }
    async versions(input: Target) {
        await this.getRow(input);
        const history = await this.numberedHistory([input.documentId]);
        return history;
    }
    async getVersion(input: Target & { revision: number }) {
        const current = await this.getRow(input);
        const [version] = await this.db
            .select()
            .from(workDocumentVersions)
            .where(and(eq(workDocumentVersions.documentId, input.documentId), eq(workDocumentVersions.revision, input.revision)));
        if (!version) throw new DatabaseError('REPORT_VERSION_REMOVED', 410);
        return this.withVersion({
            ...current,
            title: version.title,
            content: version.content,
            scope: version.scope,
            status: version.status,
            revision: version.revision,
            updatedAt: version.createdAt,
        });
    }
    async restore(input: Target & { revision: number; expectedRevision: number }) {
        const version = await this.getVersion(input);
        if (input.revision === input.expectedRevision) {
            const current = await this.get(input);
            if (current.revision !== input.expectedRevision || current.archivedAt) throw new DatabaseError('Report changed or was archived.', 409);
            return current;
        }
        return this.update({
            ...input,
            title: version.title,
            content: version.content,
            scope: version.scope,
            status: version.status,
            requestKey: `restore:${input.expectedRevision}:${input.revision}`,
            source: 'restore',
        });
    }

    async rename(input: Target & { title: string; expectedRevision: number }) {
        return this.db.transaction(async tx => {
            const [current] = await tx.select().from(workDocuments).where(this.owned(input)).for('update');
            if (!current || current.archivedAt || current.revision !== input.expectedRevision) throw new DatabaseError('Report changed or was archived.', 409);
            if (input.title === current.title) return this.withVersion(current, tx);
            const [row] = await tx
                .update(workDocuments)
                .set({ title: input.title, revision: current.revision + 1, updatedAt: new Date() })
                .where(eq(workDocuments.id, current.id))
                .returning();
            await tx.insert(workDocumentVersions).values(this.version(row, 'user'));
            return this.withVersion(row, tx);
        });
    }
    async archive(input: Target & { archived: boolean }) {
        return this.db.transaction(async tx => {
            // UPDATE locks the same document as a publication reservation. Its trigger also queues
            // outstanding desktop operations before the archive becomes visible to other workers.
            const [row] = await tx
                .update(workDocuments)
                .set({ archivedAt: input.archived ? new Date() : null, updatedAt: new Date() })
                .where(this.owned(input))
                .returning();
            if (!row) throw new DatabaseError('Report not found.', 404);
            return this.withVersion(row, tx);
        });
    }
}

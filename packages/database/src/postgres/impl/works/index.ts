import { historyOwner } from '../organization/history-access';
import { reportWorkspaceRunId } from '@dory/shared/types/report-updates';
import type { AnalysisScope, RunReportGeneration } from '@dory/shared/types/work-document';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { canReadAttachmentSource } from '@dory/shared/types/chat-attachment';
import { createHash } from 'node:crypto';
import { getDoryArtifactStore, type DoryArtifactStore } from '@dory/artifacts';
import { createDataSchema, rowDataStream, schemaToIpc } from '@dory/data-plane';
import { translateDatabase } from '@dory/database/i18n';
import { getClient } from '@dory/database/postgres/client';
import {
    agentActivities,
    agentRunResultSets,
    artifacts,
    chatMessages,
    chatSessions,
    findingArtifacts,
    localAiJobs,
    localAiBridges,
    findings,
    queryRuns,
    resultSets as resultSetsTable,
    tabs,
    user,
    workAgentAssets,
    workChartStates,
    workEvents,
    workQueryResultSets,
    workQuerySessions,
    works,
    type FindingPresentation,
    type WorkStatus,
} from '@dory/database/postgres/schemas';
import {
    buildResultSetPreview,
    createDefaultResultSetDataWriter,
    inferResultSetColumns,
    resultSetDataAvailability,
    type ResultSetArtifactRef,
    type ResultSetDataWriter,
    type ResultSetManifest,
} from '@dory/resultset';
import type { PostgresDBClient } from '@dory/shared';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { applyCheckpointCommand, initialChatCheckpoints, type ChatCheckpoints, type CheckpointCommand } from '@dory/shared/types/chat-checkpoints';
import { mergeChatProgress, type ChatProgressEntry } from '@dory/shared/types/chat-progress';
import { newEntityId } from '@dory/shared/id';
import { and, asc, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { discardUnreferencedResultData, isReportResultSetReferenced } from '../work-documents/evidence-retention';

const DEFAULT_WORK_TITLE = 'Agent Run';

export type WorkRecord = typeof works.$inferSelect;
export type WorkEventRecord = typeof workEvents.$inferSelect;
export type AgentActivityRecord = typeof agentActivities.$inferSelect;
export type WorkAgentAssetUsage = typeof workAgentAssets.$inferSelect;

export type WorkListPage = {
    rows: WorkRecord[];
    total: number;
};

export type ResolveWorkInput = {
    organizationId: string;
    userId: string;
    principalType?: 'user' | 'service';
    principalId?: string | null;
    tokenId?: string | null;
    connectionId?: string | null;
    workId?: string | null;
    externalSessionId?: string | null;
    title?: string | null;
    defaultTitle?: string;
    metadata?: Record<string, unknown> | null;
};

export type WorkEventCreateInput = {
    eventId?: string;
    workId: string;
    organizationId: string;
    userId: string;
    principalType?: 'user' | 'service';
    principalId?: string | null;
    tokenId?: string | null;
    connectionId?: string | null;
    toolName: string;
    actionId?: string | null;
    status: 'running' | 'success' | 'error';
    inputSummary?: Record<string, unknown> | null;
    outputSummary?: Record<string, unknown> | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    durationMs?: number | null;
};

export type AgentActivityCreateInput = Omit<WorkEventCreateInput, 'workId'>;

export type WorkAgentAssetUsageInput = {
    workId: string;
    organizationId: string;
    userId: string;
    principalType?: 'user' | 'service';
    principalId?: string | null;
    assetKind: 'artifact' | 'knowledge_definition' | 'verified_query' | 'knowledge_source' | 'business_rule' | 'semantic_model';
    assetRef: string;
    revision: string;
    assetSnapshot: Record<string, unknown>;
};

export type WorkFinishInput = {
    organizationId: string;
    userId: string;
    workId: string;
    status: Extract<WorkStatus, 'active' | 'completed' | 'error'>;
    summaryTitle?: string | null;
    findings: Array<string | WorkFindingInput>;
    steps: string[];
    requestId?: string;
    responseMessageId?: string;
};

export type WorkFindingInput = {
    title: string;
    content?: string | null;
    evidenceArtifactIds?: string[];
    presentation?: FindingPresentation | null;
    isPrimary?: boolean;
};

export type WorkFinding = {
    id: string;
    title: string;
    content: string | null;
    presentation: FindingPresentation | null;
    isPrimary: boolean;
    verifiedAt: Date | null;
    verifiedByUserId: string | null;
    verifiedByName: string | null;
    createdAt: Date;
    evidence: Array<{ id: string; title: string; type: string; rowCount: number | null }>;
};

export type WorkSqlSnapshotPayload = {
    session: {
        sessionId: string;
        userId?: string | null;
        tabId?: string | null;
        connectionId?: string | null;
        database?: string | null;
        sqlText: string;
        status: 'running' | 'success' | 'error' | 'canceled' | string;
        errorMessage?: string | null;
        startedAt?: string | Date | number | null;
        finishedAt?: string | Date | number | null;
        durationMs?: number | null;
        resultSetCount?: number | null;
        stopOnError?: boolean | null;
        source?: string | null;
    };
    queryResultSets: Array<Record<string, unknown> & { sessionId: string; setIndex: number; sqlText: string }>;
    results: unknown[][];
};

export type WorkSqlSnapshotArtifact = {
    artifactId: string;
    resultSetId: string;
    title: string;
    rowCount: number;
};

function toDate(value: unknown, fallback?: Date | null): Date | null {
    if (value instanceof Date) return value;
    if (typeof value === 'number' && Number.isFinite(value)) return new Date(value);
    if (typeof value === 'string' && value) return new Date(value);
    return fallback ?? null;
}

function getString(value: unknown): string | null {
    return typeof value === 'string' ? value : null;
}

function getNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function getBoolean(value: unknown): boolean {
    return value === true;
}

function compactToolInput(input: Record<string, unknown>) {
    const out: Record<string, unknown> = {};
    for (const key of [
        'operation',
        'connectionId',
        'database',
        'table',
        'query',
        'limit',
        'workspaceMode',
        'targetTabId',
        'tabName',
        'workId',
        'externalSessionId',
        'title',
        'status',
        'summaryTitle',
        'userQuestion',
        'question',
        'prompt',
    ]) {
        if (typeof input[key] !== 'undefined') out[key] = input[key];
    }
    if (typeof input.sql === 'string') {
        out.sqlLength = input.sql.length;
    }
    if (Array.isArray(input.findings)) {
        out.findingCount = input.findings.length;
    }
    if (Array.isArray(input.steps)) {
        out.stepCount = input.steps.length;
    }
    return out;
}

function cleanSummaryItems(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return value.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
}

function normalizeFinding(input: string | WorkFindingInput) {
    if (typeof input === 'string') return { title: input.trim(), content: null, evidenceArtifactIds: [], presentation: null, isPrimary: false };
    return {
        title: input.title.trim(),
        content: input.content?.trim() || null,
        evidenceArtifactIds: [...new Set(input.evidenceArtifactIds ?? [])],
        presentation: input.presentation ?? null,
        isPrimary: input.isPrimary === true,
    };
}

function getAgentRunSummaryMetadata(metadata: Record<string, unknown>) {
    const raw = metadata.agentRunSummary;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {
            summaryTitle: null,
            findings: [],
            steps: [],
            sections: [],
        };
    }

    const record = raw as Record<string, unknown>;
    const summaryTitle = typeof record.summaryTitle === 'string' && record.summaryTitle.trim() ? record.summaryTitle.trim() : null;
    const sections = Array.isArray(record.sections)
        ? record.sections
              .map(section => {
                  if (!section || typeof section !== 'object' || Array.isArray(section)) return null;
                  const sectionRecord = section as Record<string, unknown>;
                  const findings = cleanSummaryItems(sectionRecord.findings);
                  const steps = cleanSummaryItems(sectionRecord.steps);
                  const finishedAt = typeof sectionRecord.finishedAt === 'string' && sectionRecord.finishedAt.trim() ? sectionRecord.finishedAt : null;
                  if ((!findings.length && !steps.length) || !finishedAt) return null;

                  return {
                      summaryTitle: typeof sectionRecord.summaryTitle === 'string' && sectionRecord.summaryTitle.trim() ? sectionRecord.summaryTitle.trim() : null,
                      findings,
                      steps,
                      finishedAt,
                      ...(typeof sectionRecord.requestId === 'string' ? { requestId: sectionRecord.requestId } : {}),
                      ...(typeof sectionRecord.responseMessageId === 'string' ? { responseMessageId: sectionRecord.responseMessageId } : {}),
                      ...(Array.isArray(sectionRecord.findingIds) ? { findingIds: cleanSummaryItems(sectionRecord.findingIds) } : {}),
                      ...(sectionRecord.evidence && typeof sectionRecord.evidence === 'object' && !Array.isArray(sectionRecord.evidence)
                          ? { evidence: sectionRecord.evidence }
                          : {}),
                  };
              })
              .filter((section): section is { summaryTitle: string | null; findings: string[]; steps: string[]; finishedAt: string } => Boolean(section))
        : [];

    return {
        summaryTitle,
        findings: cleanSummaryItems(record.findings),
        steps: cleanSummaryItems(record.steps),
        sections,
    };
}

export class PostgresWorksRepository {
    private db!: PostgresDBClient;

    constructor(
        private readonly artifacts: DoryArtifactStore = getDoryArtifactStore(),
        private readonly fullDataWriter: ResultSetDataWriter = createDefaultResultSetDataWriter(),
    ) {}

    async init(client?: PostgresDBClient) {
        try {
            this.db = client ?? ((await getClient()) as PostgresDBClient);
            if (!this.db) {
                throw new DatabaseError(translateDatabase('Database.Errors.ConnectionFailed'), 500);
            }
        } catch (e) {
            console.error(translateDatabase('Database.Logs.InitFailed'), e);
            throw new DatabaseError(translateDatabase('Database.Errors.InitFailed'), 500);
        }
    }

    private assertInited() {
        if (!this.db) throw new DatabaseError(translateDatabase('Database.Errors.NotInitialized'), 500);
    }

    async create(input: ResolveWorkInput): Promise<WorkRecord> {
        this.assertInited();
        if (input.workId?.trim() || input.externalSessionId?.trim()) {
            const existing = await this.resolveExisting(input);
            if (existing) return existing;
            if (input.workId?.trim()) {
                throw Object.assign(new Error(`Work not found: ${input.workId.trim()}.`), {
                    code: 'WORK_NOT_FOUND',
                    status: 404,
                });
            }
        }

        return this.insertWork(input);
    }

    async ensureReportWorkspace(input: { organizationId: string; userId: string; documentId: string; connectionId: string; title: string }) {
        const workId = reportWorkspaceRunId(input.documentId);
        const existing = await this.getById({ ...input, workId });
        if (existing) return existing;
        return this.insertWork({ ...input, workId, externalSessionId: workId, metadata: { source: 'report_workspace', documentId: input.documentId } });
    }

    private async insertWork(input: ResolveWorkInput): Promise<WorkRecord> {
        const now = new Date();
        const [row] = await this.db
            .insert(works)
            .values({
                workId: input.workId?.trim() || newEntityId(),
                organizationId: input.organizationId,
                userId: input.userId,
                principalType: input.principalType ?? 'user',
                principalId: input.principalId ?? input.userId,
                tokenId: input.tokenId ?? null,
                connectionId: input.connectionId ?? null,
                externalSessionId: input.externalSessionId ?? null,
                title: input.title?.trim() || input.defaultTitle || DEFAULT_WORK_TITLE,
                status: 'active',
                metadata: !input.title && input.defaultTitle ? { ...input.metadata, defaultWorkTitle: input.defaultTitle } : (input.metadata ?? null),
                createdAt: now,
                updatedAt: now,
                lastActiveAt: now,
                archivedAt: null,
            })
            .onConflictDoNothing()
            .returning();

        if (!row && input.workId && (input.metadata?.source === 'internal_chat' || input.metadata?.source === 'report_workspace')) {
            const existing = await this.getById({ ...input, workId: input.workId });
            if (existing && existing.externalSessionId === input.externalSessionId && !existing.archivedAt) return this.prepareExistingWork(existing, input, now);
        }
        if (!row) throw new DatabaseError('Failed to create Work', 500);
        return row as WorkRecord;
    }

    async resolve(input: ResolveWorkInput): Promise<WorkRecord> {
        const existing = await this.resolveExisting(input);
        if (existing) return existing;

        return this.create(input);
    }

    async resolveExisting(input: ResolveWorkInput): Promise<WorkRecord | null> {
        this.assertInited();
        const now = new Date();
        const requestedWorkId = input.workId?.trim();

        if (requestedWorkId) {
            const row = await this.getById({
                organizationId: input.organizationId,
                userId: input.userId,
                workId: requestedWorkId,
            });
            if (!row || row.archivedAt || row.status === 'archived') return null;
            return this.prepareExistingWork(row, input, now);
        }

        const externalSessionId = input.externalSessionId?.trim();
        if (externalSessionId) {
            const conds = [
                eq(works.organizationId, input.organizationId),
                historyOwner(works, input.userId),
                eq(works.externalSessionId, externalSessionId),
                input.tokenId ? eq(works.tokenId, input.tokenId) : isNull(works.tokenId),
                isNull(works.archivedAt),
            ];
            const [existing] = await this.db
                .select()
                .from(works)
                .where(and(...conds))
                .orderBy(desc(works.lastActiveAt))
                .limit(1);

            if (existing) {
                return this.prepareExistingWork(existing as WorkRecord, input, now);
            }
        }

        return null;
    }

    async touch(workId: string, now = new Date()) {
        this.assertInited();
        await this.db.update(works).set({ updatedAt: now, lastActiveAt: now }).where(eq(works.workId, workId));
    }

    async startChatTurn(input: ResolveWorkInput & { requestId: string }): Promise<WorkRecord> {
        const existing = await this.resolveExisting(input);
        const work =
            existing ??
            (input.workId
                ? await this.create(input)
                : await this.insertWork({
                      ...input,
                      workId:
                          input.workId ??
                          (input.metadata?.source === 'internal_chat' && input.externalSessionId
                              ? `chat_${createHash('sha256').update(`${input.organizationId}:${input.userId}:${input.externalSessionId}`).digest('hex').slice(0, 32)}`
                              : undefined),
                  }));
        if ((work.metadata?.chatTurn as { requestId?: string } | undefined)?.requestId === input.requestId) return work;
        const now = new Date();
        const chatTurn = {
            requestId: input.requestId,
            startedAt: now.toISOString(),
            definitionReviewStatus: input.metadata?.reviewDefinitions ? 'checking' : undefined,
            reportCreationKey: input.metadata?.reportCreationKey,
            outputIntent: input.metadata?.outputIntent,
            reportLayout: input.metadata?.reportLayout,
            reportTarget: input.metadata?.reportTarget,
            reportRequirements: input.metadata?.reportRequirements,
            reportReadOnly: input.metadata?.reportReadOnly,
            workReadOnly: input.metadata?.workReadOnly,
            reportPublishAllowed: input.metadata?.reportPublishAllowed,
            progressCheckpoints: input.metadata?.progressCheckpoints === true,
            workspaceActions: input.metadata?.workspaceActions === true,
            database: typeof input.metadata?.database === 'string' ? input.metadata.database : undefined,
        };
        const [row] = await this.db
            .update(works)
            .set({
                status: 'active',
                ...(input.metadata?.analysisScope ? { connectionId: null } : work.metadata?.analysisScope ? { connectionId: input.connectionId ?? null } : {}),
                metadata: sql`coalesce(${works.metadata}, '{}'::jsonb) || ${JSON.stringify({ chatTurn, knowledgeScope: input.metadata?.knowledgeScope ?? null, analysisScope: input.metadata?.analysisScope ?? null })}::jsonb`,
                updatedAt: now,
                lastActiveAt: now,
            })
            .where(and(eq(works.workId, work.workId), eq(works.organizationId, input.organizationId), historyOwner(works, input.userId), isNull(works.archivedAt)))
            .returning();
        if (!row) throw new DatabaseError('Chat Agent Run is no longer available', 409);
        return row as WorkRecord;
    }

    // A read receipt belongs to the displayed turn. Never touch activity timestamps or the next turn.
    async markChatTurnRead(input: { organizationId: string; userId: string; sessionId: string; requestId: string }) {
        this.assertInited();
        await this.db
            .update(works)
            .set({ metadata: sql`jsonb_set(${works.metadata}, '{chatTurn,unread}', 'false'::jsonb)` })
            .where(
                and(
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    isNull(works.archivedAt),
                    eq(works.status, 'completed'),
                    sql`${works.metadata}->>'chatId' = ${input.sessionId}`,
                    sql`${works.metadata}->'chatTurn'->>'requestId' = ${input.requestId}`,
                    sql`${works.metadata}->'chatTurn'->>'unread' = 'true'`,
                ),
            );
    }

    async setChatDefinitionReview(input: {
        organizationId: string;
        userId: string;
        workId: string;
        requestId: string;
        review: Record<string, unknown> | null;
        awaitingChoice: boolean;
    }) {
        const [row] = await this.db
            .update(works)
            .set({
                metadata: sql`jsonb_set(${works.metadata} || ${JSON.stringify({ definitionReview: input.review })}::jsonb, '{chatTurn,definitionReviewStatus}', ${JSON.stringify(input.awaitingChoice ? 'awaiting_choice' : 'ready')}::jsonb)`,
            })
            .where(
                and(
                    eq(works.workId, input.workId),
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    eq(works.status, 'active'),
                    isNull(works.archivedAt),
                    sql`${works.metadata}->'chatTurn'->>'requestId' = ${input.requestId}`,
                ),
            )
            .returning({ workId: works.workId });
        if (!row) throw new DatabaseError('This analysis turn is no longer active', 409);
    }

    /** Reserve exactly one summary attempt per chat turn, before validation or side effects. */
    async beginChatSummarySave(input: { organizationId: string; userId: string; workId: string; requestId: string }) {
        const attempt = { status: 'saving', startedAt: new Date().toISOString() };
        const [claimed] = await this.db
            .update(works)
            .set({
                metadata: sql`jsonb_set(${works.metadata}, '{chatTurn,summarySave}', ${JSON.stringify(attempt)}::jsonb)`,
            })
            .where(
                and(
                    eq(works.workId, input.workId),
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    eq(works.status, 'active'),
                    isNull(works.archivedAt),
                    sql`${works.metadata}->'chatTurn'->>'requestId' = ${input.requestId}`,
                    sql`${works.metadata}->'chatTurn'->'summarySave' IS NULL`,
                ),
            )
            .returning();
        if (claimed) return { started: true as const };
        const work = await this.getById(input);
        const turn = work?.metadata?.chatTurn as { requestId?: string; summarySave?: { status: string; output?: Record<string, unknown> } } | undefined;
        if (!work || work.archivedAt || turn?.requestId !== input.requestId) throw new DatabaseError('This analysis turn is no longer active', 409);
        const save = turn.summarySave;
        if (save?.status === 'saved') return { started: false as const, output: save.output ?? {} };
        throw new DatabaseError('Conclusion saving was already attempted in this turn. Do not retry; answer with the available analysis. The user can retry in a new turn.', 409);
    }

    async endChatSummarySave(input: { organizationId: string; userId: string; workId: string; requestId: string; error?: string; output?: Record<string, unknown> }) {
        const save = { status: input.error ? 'failed' : 'saved', error: input.error, output: input.output, finishedAt: new Date().toISOString() };
        await this.db
            .update(works)
            .set({
                metadata: sql`jsonb_set(${works.metadata}, '{chatTurn,summarySave}', ${JSON.stringify(save)}::jsonb)`,
            })
            .where(
                and(
                    eq(works.workId, input.workId),
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    sql`${works.metadata}->'chatTurn'->>'requestId' = ${input.requestId}`,
                    sql`${works.metadata}->'chatTurn'->'summarySave'->>'status' = 'saving'`,
                ),
            );
    }

    /** Server-only evidence registration; never accepts provenance supplied by the model. */
    async inspectChatEvidence(input: { organizationId: string; userId: string; workId: string; requestId: string; artifactId: string }) {
        const work = await this.assertChatTurn(input);
        const [row] = await this.db
            .select({ artifact: artifacts, result: resultSetsTable, legacyDatabase: workQuerySessions.database })
            .from(artifacts)
            .leftJoin(resultSetsTable, and(eq(resultSetsTable.id, artifacts.sourceResultSetId), eq(resultSetsTable.organizationId, artifacts.organizationId)))
            .leftJoin(workQuerySessions, and(eq(workQuerySessions.workId, resultSetsTable.workId), eq(workQuerySessions.sessionId, resultSetsTable.sessionId)))
            .where(and(eq(artifacts.id, input.artifactId), eq(artifacts.organizationId, input.organizationId)));
        if (!row) throw new DatabaseError('Evidence is unavailable.', 403);
        const { artifact, result } = row;
        const database = result?.sourceDatabaseName ?? row.legacyDatabase;
        const sourceWorkId = artifact.workId ?? artifact.agentRunId;
        const sourceWork = sourceWorkId ? await this.getById({ ...input, workId: sourceWorkId }) : null;
        if (sourceWorkId && (!sourceWork || sourceWork.archivedAt)) throw new DatabaseError('Evidence is unavailable.', 403);
        const scope = work.metadata?.analysisScope as AnalysisScope | undefined;
        if (scope?.projectId && sourceWorkId !== input.workId && !scope.projectArtifactIds?.includes(input.artifactId))
            throw new DatabaseError('Reference this result in the current project before using it.', 403);
        const attachment = result?.attachmentSource;
        if (attachment && !canReadAttachmentSource(attachment, input.userId, typeof work.metadata?.chatId === 'string' ? work.metadata.chatId : null))
            throw new DatabaseError('Attachment evidence belongs to another conversation.', 403);
        if (!attachment && scope && (!artifact.connectionId || !scope.connectionIds.includes(artifact.connectionId)))
            throw new DatabaseError('Evidence is outside the selected analysis scope.', 403);
        if (!attachment && !scope && work.connectionId && artifact.connectionId !== work.connectionId)
            throw new DatabaseError('Evidence is outside the selected analysis scope.', 403);
        if (artifact.connectionId && !isAnalysisDatabaseAllowed(scope, artifact.connectionId, database)) throw new DatabaseError('Evidence is outside the selected database.', 403);
        if (
            artifact.status !== 'ready' ||
            (artifact.expiresAt && artifact.expiresAt <= new Date()) ||
            !result ||
            result.status !== 'success' ||
            result.dataAvailability === 'none' ||
            (result.expiresAt && result.expiresAt <= new Date())
        ) {
            throw new DatabaseError('Evidence data is no longer available. Re-run the query.', 409);
        }
        return {
            artifactId: artifact.id,
            attachmentSource: attachment,
            sourceWorkId,
            resultSetId: result.id,
            connectionId: artifact.connectionId,
            database,
            capturedAt: artifact.createdAt.toISOString(),
            updatedAt: artifact.updatedAt.toISOString(),
            resultUpdatedAt: result.updatedAt.toISOString(),
            dataAvailability: result.dataAvailability,
            limited: result.limited,
            pluginSource: result.pluginSource,
            rowCount: result.rowCount,
        };
    }

    async registerChatEvidence(input: { organizationId: string; userId: string; workId: string; requestId: string; artifactId: string }) {
        const evidence = await this.inspectChatEvidence(input);
        const [row] = await this.db
            .update(works)
            .set({
                metadata: sql`jsonb_set(${works.metadata}, '{chatTurn,evidence}', coalesce(${works.metadata}->'chatTurn'->'evidence', '{}'::jsonb) || ${JSON.stringify({ [input.artifactId]: evidence })}::jsonb)`,
            })
            .where(
                and(
                    eq(works.workId, input.workId),
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    eq(works.status, 'active'),
                    isNull(works.archivedAt),
                    sql`${works.metadata}->'chatTurn'->>'requestId' = ${input.requestId}`,
                ),
            )
            .returning({ id: works.workId });
        if (!row) throw new DatabaseError('This analysis turn is no longer active', 409);
        return evidence;
    }

    async finishChatTurn(input: {
        organizationId: string;
        userId: string;
        workId: string;
        requestId: string;
        outcome: 'completed' | 'failed' | 'aborted';
        requireSummary?: boolean;
    }): Promise<WorkRecord | null> {
        this.assertInited();
        const now = new Date();
        const completion = { outcome: input.outcome, finishedAt: now.toISOString(), unread: input.outcome === 'completed' };
        return this.db.transaction(async tx => {
            const [row] = await tx
                .update(works)
                .set({
                    status:
                        input.outcome === 'completed'
                            ? input.requireSummary
                                ? sql`CASE WHEN ${works.metadata}->'chatTurn'->>'summarySaved' = 'true' AND ${works.metadata}->'chatTurn'->>'responseSaved' = 'true' AND ${works.metadata}->'chatTurn'->>'analysisStatus' = 'completed' THEN 'completed' ELSE 'error' END`
                                : sql`CASE WHEN ${works.metadata}->'chatTurn'->'summarySave'->>'status' IN ('failed', 'saving') OR ${works.metadata}->'chatTurn'->>'analysisStatus' = 'error' OR ${works.metadata}->'chatTurn'->>'progressStopped' = 'true' THEN 'error' ELSE 'completed' END`
                            : 'error',
                    metadata: sql`jsonb_set(${works.metadata}, '{chatTurn}', (${works.metadata}->'chatTurn') || ${JSON.stringify(completion)}::jsonb)`,
                    updatedAt: now,
                    lastActiveAt: now,
                })
                .where(
                    and(
                        eq(works.workId, input.workId),
                        eq(works.organizationId, input.organizationId),
                        historyOwner(works, input.userId),
                        eq(works.status, 'active'),
                        isNull(works.archivedAt),
                        sql`${works.metadata}->'chatTurn'->>'requestId' = ${input.requestId}`,
                    ),
                )
                .returning();
            const turn = row?.metadata?.chatTurn as { startedAt?: string } | undefined;
            const durationMs = turn?.startedAt ? now.getTime() - Date.parse(turn.startedAt) : NaN;
            if (row && Number.isFinite(durationMs) && durationMs >= 0) {
                await tx
                    .update(chatMessages)
                    .set({ metadata: sql`coalesce(${chatMessages.metadata}, '{}'::jsonb) || ${JSON.stringify({ analysisDurationMs: durationMs })}::jsonb` })
                    .where(
                        and(
                            eq(chatMessages.organizationId, input.organizationId),
                            eq(chatMessages.role, 'assistant'),
                            sql`${chatMessages.metadata}->>'agentRunId' = ${input.workId}`,
                            sql`${chatMessages.metadata}->>'requestId' = ${input.requestId}`,
                        ),
                    );
            }
            return (row as WorkRecord | undefined) ?? null;
        });
    }

    private async prepareExistingWork(row: WorkRecord, input: ResolveWorkInput, now: Date): Promise<WorkRecord> {
        const requestedConnectionId = input.connectionId?.trim() || null;
        const scope = row.metadata?.analysisScope as { connectionIds?: string[] } | undefined;
        if (scope?.connectionIds) {
            if (requestedConnectionId && !scope.connectionIds.includes(requestedConnectionId)) throw new DatabaseError('Data source is outside the selected analysis scope.', 403);
            return row;
        }
        if (requestedConnectionId && row.connectionId && row.connectionId !== requestedConnectionId) {
            throw Object.assign(new Error(`Work ${row.workId} is already bound to connection ${row.connectionId}; received ${requestedConnectionId}.`), {
                code: 'WORK_CONNECTION_MISMATCH',
                status: 409,
                details: {
                    workId: row.workId,
                    expectedConnectionId: row.connectionId,
                    receivedConnectionId: requestedConnectionId,
                },
            });
        }

        const requestedTitle = input.title?.trim() || null;
        const patch: {
            connectionId?: string | null;
            title?: string;
            updatedAt: Date;
            lastActiveAt: Date;
        } = {
            updatedAt: now,
            lastActiveAt: now,
        };

        if (requestedConnectionId && !row.connectionId) {
            patch.connectionId = requestedConnectionId;
        }

        if (requestedTitle && (row.title === DEFAULT_WORK_TITLE || row.title === row.metadata?.defaultWorkTitle)) {
            patch.title = requestedTitle;
        }

        const selection = input.metadata?.knowledgeScope;
        if (selection && row.metadata?.source !== 'internal_chat') {
            const [updated] = await this.db
                .update(works)
                .set({ ...patch, metadata: sql`coalesce(${works.metadata}, '{}'::jsonb) || ${JSON.stringify({ knowledgeScope: selection })}::jsonb` })
                .where(eq(works.workId, row.workId))
                .returning();
            return updated as WorkRecord;
        }
        await this.db.update(works).set(patch).where(eq(works.workId, row.workId));
        return { ...row, ...patch } as WorkRecord;
    }

    async getById(params: { organizationId: string; userId: string; workId: string }): Promise<WorkRecord | null> {
        this.assertInited();
        const [row] = await this.db
            .select()
            .from(works)
            .where(and(eq(works.workId, params.workId), eq(works.organizationId, params.organizationId), historyOwner(works, params.userId)))
            .limit(1);
        return (row as WorkRecord | undefined) ?? null;
    }

    /** Claim or settle the observed attempt without replacing concurrent chat metadata. */
    async replaceReportGeneration(input: { organizationId: string; userId: string; workId: string; previous: RunReportGeneration | null; next: RunReportGeneration }) {
        const [row] = await this.db
            .update(works)
            .set({ metadata: sql`jsonb_set(coalesce(${works.metadata}, '{}'::jsonb), '{reportGeneration}', ${JSON.stringify(input.next)}::jsonb)` })
            .where(
                and(
                    eq(works.workId, input.workId),
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    isNull(works.archivedAt),
                    sql`(${works.metadata}->'reportGeneration') is not distinct from ${input.previous ? JSON.stringify(input.previous) : null}::jsonb`,
                ),
            )
            .returning({ workId: works.workId });
        return Boolean(row);
    }

    async list(params: { organizationId: string; userId: string; limit?: number; offset?: number }): Promise<WorkRecord[]> {
        this.assertInited();
        const parsedOffset = Number(params.offset ?? 0);
        const offset = Number.isFinite(parsedOffset) ? Math.max(Math.floor(parsedOffset), 0) : 0;
        return (await this.db
            .select()
            .from(works)
            .where(and(eq(works.organizationId, params.organizationId), historyOwner(works, params.userId), isNull(works.archivedAt)))
            .orderBy(desc(works.lastActiveAt))
            .limit(params.limit ?? 100)
            .offset(offset)) as WorkRecord[];
    }

    async listPage(params: { organizationId: string; userId: string; limit?: number; offset?: number }): Promise<WorkListPage> {
        this.assertInited();
        const parsedLimit = Number(params.limit ?? 20);
        const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(Math.floor(parsedLimit), 100)) : 20;
        const parsedOffset = Number(params.offset ?? 0);
        const offset = Number.isFinite(parsedOffset) ? Math.max(Math.floor(parsedOffset), 0) : 0;
        const whereCondition = and(eq(works.organizationId, params.organizationId), historyOwner(works, params.userId), isNull(works.archivedAt));

        const [rows, totalRows] = await Promise.all([
            this.db.select().from(works).where(whereCondition).orderBy(desc(works.lastActiveAt)).limit(limit).offset(offset),
            this.db.select({ total: count() }).from(works).where(whereCondition),
        ]);

        return {
            rows: rows as WorkRecord[],
            total: totalRows[0]?.total ?? 0,
        };
    }

    async archive(params: { organizationId: string; userId: string; workId: string }): Promise<WorkRecord | null> {
        this.assertInited();
        const now = new Date();
        const [existing] = await this.db
            .select()
            .from(works)
            .where(and(eq(works.workId, params.workId), eq(works.organizationId, params.organizationId), historyOwner(works, params.userId), isNull(works.archivedAt)))
            .limit(1);
        if (!existing) return null;

        const [row] = await this.db
            .update(works)
            .set({
                status: 'archived',
                archivedAt: now,
                updatedAt: now,
                lastActiveAt: now,
            })
            .where(and(eq(works.workId, params.workId), eq(works.organizationId, params.organizationId), historyOwner(works, params.userId), isNull(works.archivedAt)))
            .returning();

        if (row) {
            try {
                await this.purgeWorkspaceArtifacts(params);
            } catch (error) {
                await this.db
                    .update(works)
                    .set({
                        status: existing.status,
                        archivedAt: null,
                        updatedAt: new Date(),
                        lastActiveAt: existing.lastActiveAt,
                    })
                    .where(and(eq(works.workId, params.workId), eq(works.organizationId, params.organizationId), historyOwner(works, params.userId)));
                throw error;
            }
        }

        return (row as WorkRecord | undefined) ?? null;
    }

    private async purgeWorkspaceArtifacts(params: { organizationId: string; userId: string; workId: string }): Promise<void> {
        await this.db.transaction(async tx => {
            // Report saves take these same locks before writing a reference.
            const resultSetRows = await tx
                .select()
                .from(resultSetsTable)
                .where(and(eq(resultSetsTable.organizationId, params.organizationId), or(eq(resultSetsTable.workId, params.workId), eq(resultSetsTable.agentRunId, params.workId))))
                .orderBy(asc(resultSetsTable.id))
                .for('update');
            const removableIds: string[] = [];
            for (const row of resultSetRows) {
                if (row.pinnedAt || !row.expiresAt || (await isReportResultSetReferenced(tx, params.organizationId, row.id))) continue;
                await this.artifacts.resultSets.deleteResultSet(row.artifactRefJson);
                removableIds.push(row.id);
            }
            const retained = resultSetRows.length > removableIds.length;
            if (!retained) await this.artifacts.agentRuns.deleteAgentRun(this.artifacts.agentRuns.ref(params.organizationId, params.workId));
            if (removableIds.length) {
                await tx.delete(agentRunResultSets).where(inArray(agentRunResultSets.resultSetId, removableIds));
                await tx.delete(artifacts).where(and(eq(artifacts.organizationId, params.organizationId), inArray(artifacts.sourceResultSetId, removableIds)));
                await tx.delete(resultSetsTable).where(and(eq(resultSetsTable.organizationId, params.organizationId), inArray(resultSetsTable.id, removableIds)));
            }
            // Keep original execution/session records for retained report evidence.
            await tx.delete(queryRuns).where(
                and(
                    eq(queryRuns.organizationId, params.organizationId),
                    or(eq(queryRuns.workId, params.workId), eq(queryRuns.agentRunId, params.workId)),
                    sql`not exists (select 1 from result_sets retained_result where retained_result.organization_id = ${params.organizationId}
                    and (retained_result.id = ${queryRuns.resultSetId} or retained_result.source_query_run_id = ${queryRuns.id}))`,
                ),
            );
            await tx.delete(workQueryResultSets).where(
                and(
                    eq(workQueryResultSets.workId, params.workId),
                    sql`not exists (select 1 from result_sets retained_result where retained_result.organization_id = ${params.organizationId}
                    and retained_result.id = ${workQueryResultSets.resultSetId})`,
                ),
            );
            await tx.delete(workQuerySessions).where(
                and(
                    eq(workQuerySessions.workId, params.workId),
                    sql`not exists (select 1 from result_sets retained_result where retained_result.organization_id = ${params.organizationId}
                    and retained_result.session_id = ${workQuerySessions.sessionId})`,
                ),
            );
            await tx.delete(workChartStates).where(eq(workChartStates.workId, params.workId));
            await tx.delete(tabs).where(and(eq(tabs.userId, params.userId), eq(tabs.workId, params.workId)));
        });
    }

    async listEvents(params: { organizationId: string; userId: string; workId: string }): Promise<WorkEventRecord[]> {
        this.assertInited();
        return (await this.db
            .select()
            .from(workEvents)
            .where(and(eq(workEvents.organizationId, params.organizationId), eq(workEvents.userId, params.userId), eq(workEvents.workId, params.workId)))
            .orderBy(desc(workEvents.createdAt))) as WorkEventRecord[];
    }

    async recordEvent(input: WorkEventCreateInput): Promise<WorkEventRecord> {
        this.assertInited();
        const work = input.principalType && input.principalId ? null : await this.getById({ organizationId: input.organizationId, userId: input.userId, workId: input.workId });
        const [row] = await this.db
            .insert(workEvents)
            .values({
                eventId: input.eventId,
                workId: input.workId,
                organizationId: input.organizationId,
                userId: input.userId,
                principalType: input.principalType ?? work?.principalType ?? 'user',
                principalId: input.principalId ?? work?.principalId ?? input.userId,
                tokenId: input.tokenId ?? null,
                connectionId: input.connectionId ?? null,
                toolName: input.toolName,
                actionId: input.actionId ?? null,
                status: input.status,
                inputSummary: input.inputSummary ?? null,
                outputSummary: input.outputSummary ?? null,
                errorCode: input.errorCode ?? null,
                errorMessage: input.errorMessage ?? null,
                durationMs: Math.max(0, Math.round(input.durationMs ?? 0)),
            })
            .onConflictDoUpdate({
                target: workEvents.eventId,
                set: {
                    status: input.status,
                    actionId: input.actionId ?? null,
                    inputSummary: input.inputSummary ?? null,
                    outputSummary: input.outputSummary ?? null,
                    errorCode: input.errorCode ?? null,
                    errorMessage: input.errorMessage ?? null,
                    durationMs: Math.max(0, Math.round(input.durationMs ?? 0)),
                },
                setWhere: and(
                    eq(workEvents.organizationId, input.organizationId),
                    eq(workEvents.userId, input.userId),
                    eq(workEvents.workId, input.workId),
                    eq(workEvents.status, 'running'),
                ),
            })
            .returning();

        if (!row) {
            const [existing] = await this.db
                .select()
                .from(workEvents)
                .where(
                    and(
                        eq(workEvents.eventId, input.eventId ?? ''),
                        eq(workEvents.organizationId, input.organizationId),
                        eq(workEvents.userId, input.userId),
                        eq(workEvents.workId, input.workId),
                    ),
                );
            if (!existing) throw new DatabaseError('Activity is not available', 404);
            return existing;
        }
        if (input.status !== 'running') await this.appendAgentRunEvent(input, row);
        await this.touch(input.workId);
        return row as WorkEventRecord;
    }

    async recordAgentActivity(input: AgentActivityCreateInput): Promise<AgentActivityRecord> {
        this.assertInited();
        const [row] = await this.db
            .insert(agentActivities)
            .values({
                organizationId: input.organizationId,
                userId: input.userId,
                principalType: input.principalType ?? 'user',
                principalId: input.principalId ?? input.userId,
                tokenId: input.tokenId ?? null,
                connectionId: input.connectionId ?? null,
                toolName: input.toolName,
                actionId: input.actionId ?? null,
                status: input.status,
                inputSummary: input.inputSummary ?? null,
                outputSummary: input.outputSummary ?? null,
                errorCode: input.errorCode ?? null,
                errorMessage: input.errorMessage ?? null,
                durationMs: Math.max(0, Math.round(input.durationMs ?? 0)),
            })
            .returning();
        return row as AgentActivityRecord;
    }

    async recordAgentAssetUsageEvent(input: WorkAgentAssetUsageInput, event: Omit<WorkEventCreateInput, 'workId' | 'organizationId' | 'userId'>) {
        const work = await this.getById({ organizationId: input.organizationId, userId: input.userId, workId: input.workId });
        if (!work) throw new Error('Agent Run not found.');
        const now = new Date();
        const row = await this.db.transaction(async tx => {
            await tx
                .insert(workAgentAssets)
                .values({
                    ...input,
                    principalType: input.principalType ?? work.principalType,
                    principalId: input.principalId ?? work.principalId ?? work.userId,
                })
                .onConflictDoUpdate({
                    target: [workAgentAssets.workId, workAgentAssets.assetRef],
                    set: {
                        revision: input.revision,
                        assetSnapshot: input.assetSnapshot,
                        useCount: sql`${workAgentAssets.useCount} + 1`,
                        lastUsedAt: now,
                    },
                });
            const [eventRow] = await tx
                .insert(workEvents)
                .values({
                    eventId: event.eventId,
                    workId: input.workId,
                    organizationId: input.organizationId,
                    userId: input.userId,
                    principalType: work.principalType,
                    principalId: work.principalId ?? work.userId,
                    tokenId: event.tokenId ?? null,
                    connectionId: event.connectionId ?? null,
                    toolName: event.toolName,
                    actionId: event.actionId ?? null,
                    status: event.status,
                    inputSummary: event.inputSummary ?? null,
                    outputSummary: event.outputSummary ?? null,
                    errorCode: event.errorCode ?? null,
                    errorMessage: event.errorMessage ?? null,
                    durationMs: Math.max(0, Math.round(event.durationMs ?? 0)),
                })
                .onConflictDoUpdate({
                    target: workEvents.eventId,
                    set: {
                        status: event.status,
                        actionId: event.actionId ?? null,
                        inputSummary: event.inputSummary ?? null,
                        outputSummary: event.outputSummary ?? null,
                        durationMs: Math.max(0, Math.round(event.durationMs ?? 0)),
                    },
                    setWhere: and(eq(workEvents.organizationId, input.organizationId), eq(workEvents.userId, input.userId), eq(workEvents.workId, input.workId)),
                })
                .returning();
            if (!eventRow) throw new DatabaseError('Activity is not available', 404);
            await tx.update(works).set({ updatedAt: now, lastActiveAt: now }).where(eq(works.workId, input.workId));
            return eventRow!;
        });
        await this.appendAgentRunEvent({ ...event, ...input }, row);
        return row;
    }

    async listAgentAssetUsage(input: { organizationId: string; userId: string; workId: string }): Promise<WorkAgentAssetUsage[]> {
        const work = await this.getById(input);
        if (!work) return [];
        return this.db
            .select()
            .from(workAgentAssets)
            .where(and(eq(workAgentAssets.organizationId, input.organizationId), eq(workAgentAssets.userId, input.userId), eq(workAgentAssets.workId, input.workId)))
            .orderBy(desc(workAgentAssets.lastUsedAt));
    }
    async finishWithSummary(input: WorkFinishInput): Promise<WorkRecord> {
        this.assertInited();
        return this.db.transaction(async tx => {
            // Serialize summary writes with turn starts/completion and reject stale callbacks.
            const [existingRow] = await tx
                .select()
                .from(works)
                .where(and(eq(works.workId, input.workId), eq(works.organizationId, input.organizationId), historyOwner(works, input.userId)))
                .for('update');
            const existing = existingRow as WorkRecord | undefined;
            if (!existing) {
                throw Object.assign(new Error(`Work not found: ${input.workId}.`), {
                    code: 'WORK_NOT_FOUND',
                    status: 404,
                    details: {
                        workId: input.workId,
                    },
                });
            }

            if (existing.archivedAt) throw new DatabaseError('Agent Run is archived', 409);
            if (input.requestId) {
                const turn = existing.metadata?.chatTurn as { requestId?: string; summarySaved?: boolean } | undefined;
                if (turn?.requestId !== input.requestId || existing.status !== 'active') {
                    throw new DatabaseError('This analysis turn is no longer active', 409);
                }
                if (turn.summarySaved) return existing;
            }
            const now = new Date();
            const finishedAt = now.toISOString();
            const currentMetadata = existing.metadata && typeof existing.metadata === 'object' && !Array.isArray(existing.metadata) ? existing.metadata : {};
            const existingSummary = getAgentRunSummaryMetadata(currentMetadata);
            const normalizedFindings = input.findings.map(normalizeFinding).filter(finding => finding.title);
            if (normalizedFindings.filter(finding => finding.isPrimary).length > 1) {
                throw new DatabaseError('Only one primary Finding can be created per Agent Run update', 400);
            }
            if (normalizedFindings.some(finding => finding.presentation && !finding.evidenceArtifactIds.length)) {
                throw new DatabaseError('Structured Finding presentation requires at least one Evidence Artifact', 400);
            }
            const newFindings = normalizedFindings.map(finding => finding.title);
            const newSteps = cleanSummaryItems(input.steps);
            const nextFindings = [...existingSummary.findings, ...newFindings];
            const nextSteps = [...existingSummary.steps, ...newSteps];
            const findingIds: string[] = [];
            const citedIds = new Set(normalizedFindings.flatMap(finding => finding.evidenceArtifactIds));
            const evidenceSnapshot = input.requestId
                ? Object.fromEntries(Object.entries((currentMetadata.chatTurn as { evidence?: Record<string, unknown> })?.evidence ?? {}).filter(([id]) => citedIds.has(id)))
                : {};
            const metadata = {
                ...currentMetadata,
                ...(input.requestId
                    ? {
                          chatTurn: {
                              ...(currentMetadata.chatTurn as Record<string, unknown>),
                              summarySaved: true,
                              analysisStatus: input.status,
                              responseMessageId: input.responseMessageId ?? null,
                          },
                      }
                    : {}),
                agentRunSummary: {
                    summaryTitle: input.summaryTitle?.trim() || existingSummary.summaryTitle,
                    findings: nextFindings,
                    steps: nextSteps,
                    sections: [
                        ...existingSummary.sections,
                        {
                            summaryTitle: input.summaryTitle?.trim() || null,
                            findings: newFindings,
                            steps: newSteps,
                            finishedAt,
                            requestId: input.requestId ?? null,
                            responseMessageId: input.responseMessageId ?? null,
                            ...(input.requestId ? { findingIds, evidence: evidenceSnapshot } : {}),
                        },
                    ],
                    updatedAt: finishedAt,
                },
            };

            // Evidence must be explicitly cited by the agent. Attaching every Artifact
            // from a Run to a Finding when IDs are omitted creates false evidence links.
            const findingsToCreate = normalizedFindings;

            const evidenceIds = [...new Set(findingsToCreate.flatMap(finding => finding.evidenceArtifactIds))];
            if (evidenceIds.length) {
                const registered = input.requestId
                    ? ((
                          currentMetadata.chatTurn as {
                              evidence?: Record<string, { resultSetId: string; updatedAt: string; resultUpdatedAt: string; database: string | null; sourceWorkId: string | null }>;
                          }
                      )?.evidence ?? {})
                    : {};
                const rows = await tx
                    .select({ artifact: artifacts, result: resultSetsTable, legacyDatabase: workQuerySessions.database })
                    .from(artifacts)
                    .leftJoin(resultSetsTable, and(eq(resultSetsTable.id, artifacts.sourceResultSetId), eq(resultSetsTable.organizationId, artifacts.organizationId)))
                    .leftJoin(workQuerySessions, and(eq(workQuerySessions.workId, resultSetsTable.workId), eq(workQuerySessions.sessionId, resultSetsTable.sessionId)))
                    .where(and(eq(artifacts.organizationId, input.organizationId), inArray(artifacts.id, evidenceIds)));
                if (rows.length !== evidenceIds.length) throw new DatabaseError('Finding evidence is unavailable.', 400);
                for (const { artifact, result, legacyDatabase } of rows) {
                    const database = result?.sourceDatabaseName ?? legacyDatabase;
                    const own = artifact.workId === input.workId || artifact.agentRunId === input.workId;
                    const registeredEvidence = registered[artifact.id];
                    if (
                        !own &&
                        (!registeredEvidence ||
                            registeredEvidence.resultSetId !== result?.id ||
                            registeredEvidence.database !== database ||
                            registeredEvidence.updatedAt !== artifact.updatedAt.toISOString() ||
                            registeredEvidence.resultUpdatedAt !== result?.updatedAt.toISOString() ||
                            registeredEvidence.sourceWorkId !== (artifact.workId ?? artifact.agentRunId))
                    ) {
                        throw new DatabaseError('Finding evidence must be produced by this Agent Run or explicitly read and verified in this turn.', 400);
                    }
                    if (artifact.status !== 'ready' || (artifact.expiresAt && artifact.expiresAt <= now)) throw new DatabaseError('Finding evidence is no longer available.', 409);
                    if (!own) {
                        if (!result || result.dataAvailability === 'none' || result.status !== 'success' || (result.expiresAt && result.expiresAt <= now))
                            throw new DatabaseError('Finding evidence data expired.', 409);
                        const sourceWorkId = artifact.workId ?? artifact.agentRunId;
                        if (sourceWorkId) {
                            const [source] = await tx
                                .select({ id: works.workId })
                                .from(works)
                                .where(
                                    and(
                                        eq(works.workId, sourceWorkId),
                                        eq(works.organizationId, input.organizationId),
                                        historyOwner(works, input.userId),
                                        isNull(works.archivedAt),
                                    ),
                                );
                            if (!source) throw new DatabaseError('Finding evidence access denied.', 403);
                        }
                    }
                    const scope = currentMetadata.analysisScope as AnalysisScope | undefined;
                    if (
                        scope &&
                        (!artifact.connectionId || !scope.connectionIds.includes(artifact.connectionId) || !isAnalysisDatabaseAllowed(scope, artifact.connectionId, database))
                    )
                        throw new DatabaseError('Finding evidence is outside the selected scope.', 403);
                }
            }
            if (normalizedFindings.some(finding => finding.isPrimary)) {
                await tx
                    .update(findings)
                    .set({ isPrimary: false })
                    .where(and(eq(findings.organizationId, input.organizationId), eq(findings.workId, input.workId), eq(findings.isPrimary, true)));
            }
            for (const finding of findingsToCreate) {
                const [created] = await tx
                    .insert(findings)
                    .values({
                        organizationId: input.organizationId,
                        workId: input.workId,
                        title: finding.title,
                        content: finding.content,
                        presentation: finding.presentation,
                        isPrimary: finding.isPrimary,
                    })
                    .returning({ id: findings.id });
                findingIds.push(created.id);
                if (finding.evidenceArtifactIds.length) {
                    await tx.insert(findingArtifacts).values(finding.evidenceArtifactIds.map(artifactId => ({ findingId: created.id, artifactId })));
                }
            }
            const [row] = await tx
                .update(works)
                .set({ status: input.requestId ? 'active' : input.status, metadata, updatedAt: now, lastActiveAt: now })
                .where(and(eq(works.workId, input.workId), eq(works.organizationId, input.organizationId), historyOwner(works, input.userId)))
                .returning();

            if (!row) throw new DatabaseError('Failed to finish Work', 500);
            return row as WorkRecord;
        });
    }

    async assertChatTurn(input: { organizationId: string; userId: string; workId: string; requestId: string }) {
        const work = await this.getById(input);
        const turn = work?.metadata?.chatTurn as { requestId?: string } | undefined;
        if (!work || work.archivedAt || work.status !== 'active' || turn?.requestId !== input.requestId) {
            throw new DatabaseError('This analysis turn is no longer active', 409);
        }
        return work;
    }

    async markChatResponseSaved(input: { organizationId: string; userId: string; workId: string; requestId: string }) {
        const [row] = await this.db
            .update(works)
            .set({ metadata: sql`jsonb_set(${works.metadata}, '{chatTurn,responseSaved}', 'true'::jsonb)` })
            .where(
                and(
                    eq(works.workId, input.workId),
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    eq(works.status, 'active'),
                    isNull(works.archivedAt),
                    sql`${works.metadata}->'chatTurn'->>'requestId' = ${input.requestId}`,
                    sql`${works.metadata}->'chatTurn'->>'summarySaved' = 'true'`,
                ),
            )
            .returning();
        if (!row) throw new DatabaseError('This analysis turn is no longer active', 409);
    }

    async setChatCompletion(input: {
        organizationId: string;
        userId: string;
        workId: string;
        requestId: string;
        completion: import('@dory/shared/types/chat-completion').ChatCompletion;
    }) {
        await this.db
            .update(works)
            .set({ metadata: sql`jsonb_set(${works.metadata}, '{chatTurn,completion}', ${JSON.stringify(input.completion)}::jsonb)` })
            .where(
                and(
                    eq(works.workId, input.workId),
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    sql`${works.metadata}->'chatTurn'->>'requestId' = ${input.requestId}`,
                ),
            );
    }

    /** Serialize stage reservations and publications across SDK, MCP and Bridge calls. */
    async chatCheckpoint(input: { organizationId: string; userId: string; workId: string; requestId: string; command: CheckpointCommand }) {
        return this.db.transaction(async tx => {
            const [work] = await tx
                .select()
                .from(works)
                .where(and(eq(works.workId, input.workId), eq(works.organizationId, input.organizationId), historyOwner(works, input.userId)))
                .for('update');
            const turn = work?.metadata?.chatTurn as { requestId?: string; progressCheckpoints?: boolean; summarySave?: { status: string } } | undefined;
            if (!work || work.archivedAt || work.status !== 'active' || turn?.requestId !== input.requestId) throw new DatabaseError('This analysis turn is no longer active', 409);
            if (!turn.progressCheckpoints) return null;
            const eventId = `checkpoints_${createHash('sha256').update(`${input.workId}:${input.requestId}`).digest('hex').slice(0, 32)}`;
            const [prior] = await tx.select().from(workEvents).where(eq(workEvents.eventId, eventId));
            const state = (prior?.outputSummary?.state as ChatCheckpoints | undefined) ?? initialChatCheckpoints();
            state.maxActions ??=
                work.metadata?.analysisScope ||
                (work.metadata?.chatTurn as { reportTarget?: unknown; outputIntent?: string })?.reportTarget ||
                (work.metadata?.chatTurn as { outputIntent?: string })?.outputIntent === 'report'
                    ? 24
                    : 16;
            if (turn.summarySave?.status === 'failed') state.stopped = true;
            const result = applyCheckpointCommand(state, input.requestId, input.command);
            if (state.stopped)
                await tx
                    .update(works)
                    .set({ metadata: sql`jsonb_set(${works.metadata}, '{chatTurn,progressStopped}', 'true'::jsonb)` })
                    .where(eq(works.workId, input.workId));
            if (input.command.kind !== 'inspect')
                await tx
                    .insert(workEvents)
                    .values({
                        eventId,
                        organizationId: input.organizationId,
                        userId: input.userId,
                        workId: input.workId,
                        toolName: 'chat_checkpoints',
                        status: 'success',
                        inputSummary: { requestId: input.requestId },
                        outputSummary: { state },
                    })
                    .onConflictDoUpdate({ target: workEvents.eventId, set: { outputSummary: { state } } });
            return result;
        });
    }

    async appendChatProgress(input: {
        organizationId: string;
        userId: string;
        workId: string;
        requestId: string;
        entries: ChatProgressEntry[];
        bridge?: { jobId: string; bridgeId: string; mcpTokenId: string };
    }) {
        return this.db.transaction(async tx => {
            if (input.bridge) {
                const [job] = await tx
                    .select()
                    .from(localAiJobs)
                    .where(and(eq(localAiJobs.id, input.bridge.jobId), eq(localAiJobs.organizationId, input.organizationId)))
                    .for('update');
                const [bridge] = await tx
                    .select()
                    .from(localAiBridges)
                    .where(
                        and(
                            eq(localAiBridges.id, input.bridge.bridgeId),
                            eq(localAiBridges.organizationId, input.organizationId),
                            eq(localAiBridges.userId, input.userId),
                            eq(localAiBridges.mcpTokenId, input.bridge.mcpTokenId),
                            isNull(localAiBridges.revokedAt),
                        ),
                    );
                if (!bridge || !job || job.bridgeId !== bridge.id || job.status !== 'claimed' || job.expiresAt <= new Date())
                    throw new DatabaseError('Local AI progress is no longer accepted.', 409);
            }
            const [work] = await tx
                .select()
                .from(works)
                .where(and(eq(works.workId, input.workId), eq(works.organizationId, input.organizationId), historyOwner(works, input.userId)))
                .for('update');
            const turn = work?.metadata?.chatTurn as { requestId?: string; bridgeJobId?: string } | undefined;
            if (!work || work.archivedAt || work.status !== 'active' || turn?.requestId !== input.requestId || (input.bridge && turn.bridgeJobId !== input.bridge.jobId))
                throw new DatabaseError('This analysis turn is no longer active', 409);
            const eventId = `progress_${createHash('sha256').update(`${input.workId}:${input.requestId}`).digest('hex').slice(0, 32)}`;
            const [prior] = await tx.select().from(workEvents).where(eq(workEvents.eventId, eventId));
            const entries = mergeChatProgress((prior?.outputSummary?.entries as ChatProgressEntry[] | undefined) ?? [], input.entries);
            if (entries.length > 2000 || JSON.stringify(entries).length > 2 * 1024 * 1024) throw new DatabaseError('Local AI progress exceeded the maximum size.', 400);
            await tx
                .insert(workEvents)
                .values({
                    eventId,
                    organizationId: input.organizationId,
                    userId: input.userId,
                    workId: input.workId,
                    toolName: 'chat_progress',
                    status: 'success',
                    inputSummary: { requestId: input.requestId },
                    outputSummary: { entries },
                })
                .onConflictDoUpdate({ target: workEvents.eventId, set: { outputSummary: { entries } } });
            return entries;
        });
    }

    async bindChatBridgeJob(input: { organizationId: string; userId: string; workId: string; requestId: string; jobId: string }) {
        const [row] = await this.db
            .update(works)
            .set({ metadata: sql`jsonb_set(${works.metadata}, '{chatTurn,bridgeJobId}', ${JSON.stringify(input.jobId)}::jsonb)` })
            .where(
                and(
                    eq(works.workId, input.workId),
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    eq(works.status, 'active'),
                    isNull(works.archivedAt),
                    sql`${works.metadata}->'chatTurn'->>'requestId' = ${input.requestId}`,
                ),
            )
            .returning();
        if (!row) throw new DatabaseError('This analysis turn is no longer active', 409);
    }

    async getChatBridgeTurn(input: { organizationId: string; userId: string; jobId: string }) {
        const [work] = await this.db
            .select()
            .from(works)
            .where(
                and(
                    eq(works.organizationId, input.organizationId),
                    historyOwner(works, input.userId),
                    eq(works.status, 'active'),
                    isNull(works.archivedAt),
                    sql`${works.metadata}->'chatTurn'->>'bridgeJobId' = ${input.jobId}`,
                ),
            );
        const turn = work?.metadata?.chatTurn as { requestId?: string } | undefined;
        return work && turn?.requestId ? { workId: work.workId, requestId: turn.requestId } : null;
    }

    async listChatResponses(input: { organizationId: string; userId: string; workId: string }) {
        const work = await this.getById(input);
        if (!work) throw new DatabaseError('Work not found', 404);
        const chatId = work.metadata?.chatId;
        if (typeof chatId !== 'string') return [];
        return this.db
            .select({ id: chatMessages.id, parts: chatMessages.parts, metadata: chatMessages.metadata, createdAt: chatMessages.createdAt })
            .from(chatMessages)
            .innerJoin(chatSessions, eq(chatMessages.sessionId, chatSessions.id))
            .where(
                and(
                    eq(chatSessions.id, chatId),
                    eq(chatSessions.organizationId, input.organizationId),
                    eq(chatSessions.userId, input.userId),
                    eq(chatMessages.organizationId, input.organizationId),
                    eq(chatMessages.role, 'assistant'),
                    sql`${chatMessages.metadata}->>'agentRunId' = ${input.workId}`,
                ),
            )
            .orderBy(chatMessages.createdAt);
    }

    async listFindings(input: { organizationId: string; userId: string; workId: string }): Promise<WorkFinding[]> {
        this.assertInited();
        const owned = await this.getById(input);
        if (!owned) throw new DatabaseError('Work not found', 404);
        const rows = await this.db
            .select({ finding: findings, artifact: artifacts, rowCount: resultSetsTable.rowCount, verifiedByName: user.name })
            .from(findings)
            .leftJoin(user, eq(user.id, findings.verifiedByUserId))
            .leftJoin(findingArtifacts, eq(findingArtifacts.findingId, findings.id))
            .leftJoin(artifacts, eq(artifacts.id, findingArtifacts.artifactId))
            .leftJoin(resultSetsTable, and(eq(resultSetsTable.organizationId, artifacts.organizationId), eq(resultSetsTable.id, artifacts.sourceResultSetId)))
            .where(and(eq(findings.organizationId, input.organizationId), eq(findings.workId, input.workId)))
            .orderBy(findings.createdAt);
        const grouped = new Map<string, WorkFinding>();
        for (const row of rows) {
            const finding = grouped.get(row.finding.id) ?? {
                id: row.finding.id,
                title: row.finding.title,
                content: row.finding.content,
                presentation: row.finding.presentation,
                isPrimary: row.finding.isPrimary,
                verifiedAt: row.finding.verifiedAt,
                verifiedByUserId: row.finding.verifiedByUserId,
                verifiedByName: row.verifiedByName,
                createdAt: row.finding.createdAt,
                evidence: [],
            };
            if (row.artifact) finding.evidence.push({ id: row.artifact.id, title: row.artifact.title, type: row.artifact.type, rowCount: row.rowCount ?? null });
            grouped.set(finding.id, finding);
        }
        return [...grouped.values()];
    }

    async setFindingVerification(input: { organizationId: string; userId: string; workId: string; findingId: string; verified: boolean }) {
        this.assertInited();
        const work = await this.getById({ organizationId: input.organizationId, userId: input.userId, workId: input.workId });
        if (!work) throw new DatabaseError('Work not found', 404);
        const [row] = await this.db
            .update(findings)
            .set({
                verifiedAt: input.verified ? new Date() : null,
                verifiedByUserId: input.verified ? input.userId : null,
            })
            .where(and(eq(findings.id, input.findingId), eq(findings.organizationId, input.organizationId), eq(findings.workId, input.workId)))
            .returning();
        if (!row) throw new DatabaseError('Finding not found', 404);
        return row;
    }

    summarizeInput(input: unknown) {
        return input && typeof input === 'object' && !Array.isArray(input) ? compactToolInput(input as Record<string, unknown>) : {};
    }

    async saveSqlSnapshot(workId: string, payload: WorkSqlSnapshotPayload): Promise<WorkSqlSnapshotArtifact[]> {
        this.assertInited();
        const session = payload.session;
        const sessionId = session.sessionId;
        const work = await this.getWorkById(workId);
        if (!work) throw new DatabaseError('Work not found', 404);

        await this.db
            .insert(workQuerySessions)
            .values({
                workId,
                sessionId,
                userId: session.userId ?? '',
                tabId: session.tabId ?? '',
                connectionId: session.connectionId ?? null,
                database: session.database ?? null,
                sqlText: session.sqlText,
                status: session.status,
                errorMessage: session.errorMessage ?? null,
                startedAt: toDate(session.startedAt, new Date()) ?? new Date(),
                finishedAt: toDate(session.finishedAt, null),
                durationMs: session.durationMs ?? null,
                resultSetCount: session.resultSetCount ?? payload.queryResultSets.length,
                stopOnError: Boolean(session.stopOnError),
                source: session.source ?? null,
            })
            .onConflictDoUpdate({
                target: [workQuerySessions.workId, workQuerySessions.sessionId],
                set: {
                    userId: session.userId ?? '',
                    tabId: session.tabId ?? '',
                    connectionId: session.connectionId ?? null,
                    database: session.database ?? null,
                    sqlText: session.sqlText,
                    status: session.status,
                    errorMessage: session.errorMessage ?? null,
                    startedAt: toDate(session.startedAt, new Date()) ?? new Date(),
                    finishedAt: toDate(session.finishedAt, null),
                    durationMs: session.durationMs ?? null,
                    resultSetCount: session.resultSetCount ?? payload.queryResultSets.length,
                    stopOnError: Boolean(session.stopOnError),
                    source: session.source ?? null,
                },
            });

        await this.db.delete(workQueryResultSets).where(and(eq(workQueryResultSets.workId, workId), eq(workQueryResultSets.sessionId, sessionId)));

        const compatibilityRows: Array<typeof workQueryResultSets.$inferInsert> = [];
        const savedArtifacts: WorkSqlSnapshotArtifact[] = [];
        const now = new Date();

        for (const [index, resultSet] of payload.queryResultSets.entries()) {
            const rows = Array.isArray(payload.results[index]) ? payload.results[index]! : [];
            const artifactId = `rs_${newEntityId()}`;
            const queryRunId = `qr_${newEntityId()}`;
            const actorType = inferActorType(session.source);
            const status = getString(resultSet.status) ?? session.status ?? 'success';
            const columns = inferResultSetColumns(rows, resultSet.columns);
            const rowCount = getNumber(resultSet.rowCount) ?? rows.length;
            const preview = buildResultSetPreview({
                columns,
                rows,
                rowCount,
            });
            const schemaIpc = Buffer.from(
                schemaToIpc(createDataSchema(columns.map(column => ({ name: column.name, type: column.databaseType ?? column.logicalType, nullable: column.nullable })))),
            );
            const limited = getBoolean(resultSet.limited) || preview.truncated;
            const manifest: ResultSetManifest = {
                format: 'dory.resultset.v2',
                artifactId,
                organizationId: work.organizationId,
                kind: 'sql-result-set',
                status,
                source: {
                    type: 'query-run',
                    queryRunId,
                    connectionId: session.connectionId ?? work.connectionId ?? null,
                    workspaceId: null,
                    tabId: session.tabId ?? null,
                    workId,
                    agentRunId: workId,
                    actorType,
                    actorId: session.userId ?? work.userId ?? null,
                },
                sql: {
                    text: resultSet.sqlText || session.sqlText,
                    sessionSqlHash: createHash('sha256').update(session.sqlText.trim()).digest('hex'),
                    dialect: session.database ?? null,
                    operation: getString(resultSet.sqlOp) ?? 'unknown',
                },
                error:
                    status === 'error'
                        ? {
                              message: getString(resultSet.errorMessage) ?? session.errorMessage ?? null,
                              code: getString(resultSet.errorCode),
                              sqlState: getString(resultSet.errorSqlState),
                              meta: resultSet.errorMeta ?? undefined,
                          }
                        : undefined,
                schema: columns,
                rowCount,
                previewRowCount: preview.previewRowCount,
                limited,
                limit: getNumber(resultSet.limit),
                files: {},
                lineage: {},
                createdAt: now.toISOString(),
                updatedAt: now.toISOString(),
                contentHash: null,
            };
            const fullData = await this.writeFullDataArtifact({
                artifactId,
                status,
                columns,
                rows,
            });
            manifest.batchCount = fullData?.batchCount ?? (rows.length ? 1 : 0);

            const { ref, manifest: persistedManifest } = await this.artifacts.resultSets
                .putResultSet({
                    organizationId: work.organizationId,
                    artifactId,
                    manifest,
                    schema: schemaIpc,
                    preview: rows.length || status === 'success' ? preview : null,
                    dataParts: fullData?.parts ?? null,
                })
                .finally(() => fullData?.cleanup?.().catch(() => undefined));

            try {
                await this.db.insert(queryRuns).values({
                    id: queryRunId,
                    organizationId: work.organizationId,
                    connectionId: session.connectionId ?? work.connectionId ?? null,
                    workspaceId: null,
                    tabId: session.tabId ?? null,
                    workId,
                    agentRunId: workId,
                    sessionId,
                    setIndex: resultSet.setIndex,
                    actorType,
                    actorId: session.userId ?? work.userId ?? null,
                    sql: resultSet.sqlText || session.sqlText,
                    status,
                    durationMs: getNumber(resultSet.durationMs) ?? session.durationMs ?? null,
                    errorMessage: getString(resultSet.errorMessage) ?? session.errorMessage ?? null,
                    resultSetId: artifactId,
                    createdAt: now,
                    updatedAt: now,
                });

                await this.db.insert(resultSetsTable).values({
                    sourceDatabaseName: session.database ?? null,
                    id: artifactId,
                    organizationId: work.organizationId,
                    connectionId: session.connectionId ?? work.connectionId ?? null,
                    workspaceId: null,
                    tabId: session.tabId ?? null,
                    workId,
                    agentRunId: workId,
                    sessionId,
                    setIndex: resultSet.setIndex,
                    sourceQueryRunId: queryRunId,
                    sourceType: 'query-run',
                    kind: 'sql-result-set',
                    status,
                    rowCount,
                    previewRowCount: preview.previewRowCount,
                    limited,
                    limit: getNumber(resultSet.limit),
                    schemaJson: columns,
                    sql: resultSet.sqlText || session.sqlText,
                    operation: getString(resultSet.sqlOp),
                    errorMessage: getString(resultSet.errorMessage) ?? session.errorMessage ?? null,
                    artifactRefJson: ref,
                    dataAvailability: resultSetDataAvailability(persistedManifest),
                    createdByActorType: actorType,
                    createdByActorId: session.userId ?? work.userId ?? null,
                    byteSize: persistedManifest.byteSize ?? 0,
                    createdAt: now,
                    updatedAt: now,
                });

                await this.db
                    .insert(artifacts)
                    .values({
                        id: `artifact_${artifactId}`,
                        organizationId: work.organizationId,
                        type: 'result_set',
                        title: getString(resultSet.title) ?? `Result Set ${artifactId.slice(3, 11)}`,
                        namingSource: resultSet.namingSource === 'rule' ? 'rule' : 'manual',
                        status: status === 'error' ? 'unavailable' : 'ready',
                        resourceId: artifactId,
                        sourceResultSetId: artifactId,
                        connectionId: session.connectionId ?? work.connectionId ?? null,
                        workId,
                        agentRunId: workId,
                        sourceType: 'query-run',
                        createdByActorType: actorType,
                        createdByActorId: session.userId ?? work.userId ?? null,
                        byteSize: persistedManifest.byteSize ?? 0,
                        expiresAt: null,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .onConflictDoNothing();

                await this.db.insert(agentRunResultSets).values({
                    agentRunId: workId,
                    resultSetId: artifactId,
                    queryRunId,
                    role: 'generated',
                    createdAt: now,
                });

                savedArtifacts.push({
                    artifactId: `artifact_${artifactId}`,
                    resultSetId: artifactId,
                    title: getString(resultSet.title) ?? `Result Set ${artifactId.slice(3, 11)}`,
                    rowCount,
                });
            } catch (error) {
                await discardUnreferencedResultData(this.db, this.artifacts, work.organizationId, artifactId, ref).catch(() => undefined);
                throw error;
            }

            compatibilityRows.push({
                workId,
                sessionId,
                setIndex: resultSet.setIndex,
                sqlText: resultSet.sqlText,
                sqlOp: getString(resultSet.sqlOp),
                title: getString(resultSet.title),
                columns: resultSet.columns ?? null,
                stats: resultSet.stats ?? null,
                viewState: resultSet.viewState ?? null,
                aiProfileVersion: getNumber(resultSet.aiProfileVersion) ?? 1,
                rowCount,
                limited,
                limit: getNumber(resultSet.limit),
                affectedRows: getNumber(resultSet.affectedRows),
                status,
                errorMessage: getString(resultSet.errorMessage),
                errorCode: getString(resultSet.errorCode),
                errorSqlState: getString(resultSet.errorSqlState),
                errorMeta: resultSet.errorMeta ?? null,
                warnings: resultSet.warnings ?? null,
                startedAt: toDate(resultSet.startedAt, null),
                finishedAt: toDate(resultSet.finishedAt, null),
                durationMs: getNumber(resultSet.durationMs),
                resultSetId: artifactId,
                artifactRefJson: ref,
            });
        }

        if (payload.queryResultSets.length) {
            await this.db.insert(workQueryResultSets).values(compatibilityRows);
        }

        const currentResultSetId = compatibilityRows.at(-1)?.resultSetId ?? null;
        if (currentResultSetId && session.tabId && session.userId) {
            await this.db
                .update(tabs)
                .set({ currentResultSetId, updatedAt: now })
                .where(and(eq(tabs.tabId, session.tabId), eq(tabs.userId, session.userId)));
        }

        return savedArtifacts;
    }

    async getSnapshot(params: { organizationId: string; userId: string; workId: string }) {
        this.assertInited();
        const work = await this.getById(params);
        if (!work) return null;

        const [tabRows, sessionRows, resultSetRows, chartRows, namedArtifacts] = await Promise.all([
            this.db
                .select()
                .from(tabs)
                .where(and(eq(tabs.userId, params.userId), eq(tabs.workId, params.workId)))
                .orderBy(tabs.orderIndex, tabs.createdAt),
            this.db.select().from(workQuerySessions).where(eq(workQuerySessions.workId, params.workId)).orderBy(workQuerySessions.startedAt),
            this.db.select().from(workQueryResultSets).where(eq(workQueryResultSets.workId, params.workId)).orderBy(workQueryResultSets.sessionId, workQueryResultSets.setIndex),
            this.db.select().from(workChartStates).where(eq(workChartStates.workId, params.workId)),
            this.db
                .select({ resourceId: artifacts.resourceId, title: artifacts.title, namingSource: artifacts.namingSource, namingRequestId: artifacts.namingRequestId })
                .from(artifacts)
                .where(and(eq(artifacts.organizationId, params.organizationId), eq(artifacts.workId, params.workId), eq(artifacts.type, 'result_set'))),
        ]);

        const namesByResultSet = new Map(namedArtifacts.map(artifact => [artifact.resourceId, artifact]));
        const sessions = await Promise.all(
            sessionRows.map(async session => {
                const sets = resultSetRows
                    .filter(resultSet => resultSet.sessionId === session.sessionId)
                    .map(resultSet => {
                        const artifact = resultSet.resultSetId ? namesByResultSet.get(resultSet.resultSetId) : null;
                        return { ...resultSet, ...(artifact ? { title: artifact.title, namingSource: artifact.namingSource, namingRequestId: artifact.namingRequestId } : {}) };
                    });
                return {
                    session,
                    queryResultSets: sets,
                    results: await Promise.all(
                        sets.map(async resultSet => {
                            return this.readPreviewRows(resultSet.artifactRefJson);
                        }),
                    ),
                };
            }),
        );

        return {
            work,
            tabs: tabRows,
            sessions,
            chartStates: chartRows,
        };
    }

    private async getWorkById(workId: string): Promise<WorkRecord | null> {
        const [row] = await this.db.select().from(works).where(eq(works.workId, workId)).limit(1);
        return (row as WorkRecord | undefined) ?? null;
    }

    private async readPreviewRows(ref: ResultSetArtifactRef | null | undefined): Promise<unknown[]> {
        if (!ref) return [];
        try {
            const preview = await this.artifacts.resultSets.readPreview(ref);
            return preview?.rows ?? [];
        } catch (error) {
            console.warn('[works] saved result preview is unavailable', {
                artifactId: ref.artifactId,
                error,
            });
            return [];
        }
    }

    private async writeFullDataArtifact(input: { artifactId: string; status: string; columns: ResultSetManifest['schema']; rows: unknown[] }) {
        if (input.status !== 'success') return null;
        if (!input.columns.length) return null;
        try {
            return await this.fullDataWriter.write({
                artifactId: input.artifactId,
                dataStream: rowDataStream({
                    columns: input.columns.map(column => ({ name: column.name, type: column.databaseType ?? column.logicalType, nullable: column.nullable })),
                    rows: input.rows,
                    rowCount: input.rows.length,
                    metadata: { source: 'saved-work-result-set' },
                }),
                target: null,
            });
        } catch (error) {
            console.warn('[works] failed to write full result-set data artifact', {
                artifactId: input.artifactId,
                error,
            });
            return null;
        }
    }

    private async appendAgentRunEvent(input: WorkEventCreateInput, row: unknown): Promise<void> {
        try {
            const ref = this.artifacts.agentRuns.ref(input.organizationId, input.workId);
            await this.artifacts.agentRuns.appendEvent(ref, row);
        } catch (error) {
            console.warn('[works] failed to append agent run event artifact', {
                workId: input.workId,
                error,
            });
        }
    }
}

function inferActorType(source: string | null | undefined): 'agent' | 'mcp' | 'user' | 'automation' {
    if (source === 'mcp' || source === 'external-agent') return 'mcp';
    if (source === 'automation') return 'automation';
    if (source === 'user') return 'user';
    return 'agent';
}

import { requireReportContentWrite, requireWorkReportStage, unifiedReportWritesEnabled } from '@/lib/server/work-report-rollout';
import { createHash } from 'node:crypto';
import { translate } from '@dory/i18n/translate';
import { routing, type Locale } from '@dory/i18n/routing';
import type { DBService } from '@dory/database';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { canReadAttachmentSource } from '@dory/shared/types/chat-attachment';
import type { AnalysisScope, WorkDocumentContent, WorkDocumentView, WorkEvidence } from '@dory/shared/types/work-document';
import { getAnalysisKnowledgeModelIds, isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { z } from 'zod';

import { canWriteReport, resolveOrganizationAccess } from '@/lib/server/authz';
import { checkReportClaims } from './report-claims';
import { reconcileReportEvidenceGroups } from '@/lib/work-documents/evidence-groups';
import { validateSimulationColumns } from '@/lib/work-documents/report-simulation';
import { REPORT_SNAPSHOT_ROW_LIMIT } from '@/lib/work-documents/evidence-preview';
import { reportNumber } from '@/lib/work-documents/format';
import { referencedEvidence } from '@/lib/work-documents/markdown';
import { legacyToMdx, parseReport, reportEmbeds, reportTagSource } from '@/lib/work-documents/report-core';
import { reconcileLayouts } from '@/lib/work-documents/report-layout';
import { applyReportTextPatch } from '@/lib/work-documents/report-patch';
import { analysisScopeSchema, workDraftSchema, workPatchSchema } from '@/lib/work-documents/schema';
import { canonicalValue } from '@/lib/work-documents/workspace-presentation';

import { appliedFromEvents } from '@/lib/agent-runs/applied-knowledge';
import { assertProjectReport, projectKnowledgeAllowed } from './work-project-context';
import { reportChatChartAxes, resolveReportChatCharts } from './report-chat-charts';
import { listWorkSources } from './work-sources';
import { initialReportLayout } from './unified-report';

type Owner = { organizationId: string; userId: string };
export const emptyWorkContent = (layout?: 'dashboard' | 'document', organizationId?: string): WorkDocumentContent => ({
    markdown: '',
    visuals: [],
    evidence: [],
    knowledge: [],
    layouts: initialReportLayout(layout, organizationId),
});

export async function validateAnalysisScope(db: DBService, owner: Owner, raw: unknown, feature: 'report' | 'work' | 'project' = 'work'): Promise<AnalysisScope> {
    const scope = analysisScopeSchema.parse(raw);
    const access = await resolveOrganizationAccess(owner.organizationId, owner.userId);
    if (!access?.isMember || !access.permissions[feature === 'project' ? 'work' : feature]?.read) throw new DatabaseError('Analysis access denied.', 403);
    if (feature === 'project' && scope.connectionIds.length && !access.permissions.data.read) throw new DatabaseError('Data source read access required.', 403);
    const connectionMode = scope.connectionMode ?? (scope.connectionIds.length ? 'manual' : 'auto');
    const available = await listWorkSources(db, access, connectionMode === 'auto' ? undefined : scope.connectionIds);
    const modelIds = getAnalysisKnowledgeModelIds(scope);
    const knowledgeMode = scope.knowledgeMode ?? (modelIds.length ? 'manual' : scope.knowledgeModelIds ? 'none' : 'auto');
    const allowed = new Set(available.map(item => item.id));
    const connectionIds = connectionMode === 'auto' ? [...allowed] : [...new Set(scope.connectionIds)];
    if (connectionIds.some(id => !allowed.has(id))) throw new DatabaseError('A selected data source is unavailable.', 403);
    const canReadKnowledge = access.permissions.knowledge?.read && access.permissions.connection.read;
    const base = { ...scope, connectionMode, connectionIds };
    if (knowledgeMode !== 'manual') return { ...base, knowledgeMode: canReadKnowledge ? knowledgeMode : 'none', knowledgeModelId: null, knowledgeModelIds: undefined };
    if (!modelIds.length) throw new DatabaseError('Select a knowledge base.', 400);
    if (!canReadKnowledge) throw new DatabaseError('Knowledge access denied.', 403);
    const models = await db.knowledge.listModels({ organizationId: owner.organizationId, knowledgeModelIds: modelIds, forAnalysis: true });
    // A selected base can describe a different source. Its links grant no SQL access.
    const knowledgeSourceIds = [...new Set(models.flatMap(model => model.dataSources.map(source => source.connectionId)))];
    const authorized = access.sourceScope?.read;
    if (models.length !== modelIds.length || models.some(model => !model.dataSources.length) || (authorized && knowledgeSourceIds.some(id => !authorized.includes(id))))
        throw new DatabaseError('Knowledge base unavailable.', 403);
    return { ...base, knowledgeMode, knowledgeModelId: modelIds.length === 1 ? modelIds[0] : null, knowledgeModelIds: modelIds, knowledgeSourceIds };
}

export async function assertDocumentWrite(owner: Owner, operation: 'write' | 'archive' = 'write') {
    if (operation !== 'archive') requireWorkReportStage('P1');
    if (!canWriteReport(await resolveOrganizationAccess(owner.organizationId, owner.userId))) throw new DatabaseError('Report edit access required.', 403);
}

export async function reportComponentSources(db: DBService, input: Owner & { documentId: string; query?: string; artifactId?: string }) {
    const [document, access] = await Promise.all([db.workDocuments.get(input), resolveOrganizationAccess(input.organizationId, input.userId)]);
    if (!access?.permissions.artifact?.read) return { rows: [] };
    const scope = access.permissions.connection.read ? document.scope : { ...document.scope, connectionIds: [] };
    return { rows: await db.artifacts.listReportSources({ ...input, scope, chatId: document.chatId }) };
}

/** The chooser is deliberately bounded to the report and the Work which produced it. */
export async function reportEvidenceCandidates(db: DBService, input: Owner & { documentId: string }) {
    const document = await db.workDocuments.get(input);
    const candidates = new Map(document.content.evidence.map(item => [item.artifactId, { id: item.artifactId, title: item.title }]));
    const workId = document.content.sourceWorkId;
    if (!workId || !(await db.works.getById({ ...input, workId }))) return { artifacts: [...candidates.values()] };
    const access = await resolveOrganizationAccess(input.organizationId, input.userId);
    if (!access?.permissions.work?.read || !access.permissions.artifact?.read) return { artifacts: [...candidates.values()] };
    for (const item of await db.artifacts.listByWork({ ...input, workId })) {
        if (candidates.has(item.id)) continue;
        try {
            const artifact = await db.artifacts.get({ ...input, artifactId: item.id });
            if (!artifact.resultSet) continue;
            const attachment = artifact.resultSet.attachmentSource;
            if (!canReadAttachmentSource(attachment, input.userId, document.chatId)) continue;
            if (
                !attachment &&
                (!access?.permissions.connection.read ||
                    !artifact.connectionId ||
                    !document.scope.connectionIds.includes(artifact.connectionId) ||
                    !isAnalysisDatabaseAllowed(document.scope, artifact.connectionId, artifact.resultSet.sourceDatabaseName))
            )
                continue;
            candidates.set(item.id, { id: item.id, title: item.title });
        } catch (error) {
            if (!(error instanceof DatabaseError && [403, 404].includes(error.code))) throw error;
        }
    }
    return { artifacts: [...candidates.values()] };
}

type ReportWriteInput = Owner & {
    documentId: string;
    expectedRevision: number;
    draft: z.infer<typeof workDraftSchema>;
    source: 'agent' | 'user';
    runId?: string;
    requestId?: string;
    writeKey?: string;
    scope?: AnalysisScope;
    locale?: Locale;
    chatMessages?: readonly unknown[];
};

export async function saveWorkDraft(db: DBService, input: ReportWriteInput) {
    await assertDocumentWrite(input);
    const requestKey =
        input.source === 'user'
            ? 'manual:' +
              createHash('sha256')
                  .update(canonicalValue([input.expectedRevision, input.draft]))
                  .digest('hex')
            : undefined;
    if (requestKey) {
        const saved = await db.workDocuments.savedRequest({ ...input, requestKey });
        if (saved) return saved;
    }
    const existing = input.requestId ? await db.workDocuments.agentView({ ...input, requestId: input.requestId }) : await db.workDocuments.get(input);
    const { update, sourceChatId } = await prepareWorkDraft(db, input, existing);
    const write = { ...update, requestKey };
    return input.source === 'agent' && input.requestId ? db.workDocuments.stageAgent({ ...write, requestId: input.requestId, sourceChatId }) : db.workDocuments.update(write);
}

/** Resolve sources and validate the editor payload without creating a formal version. */
export async function prepareWorkDraft(
    db: DBService,
    input: ReportWriteInput,
    existing: Pick<WorkDocumentView, 'id' | 'content' | 'scope' | 'chatId' | 'title' | 'revision' | 'status'>,
    selectedCharts?: ReturnType<typeof resolveReportChatCharts>,
) {
    if (input.source === 'agent' && input.scope?.projectId) await assertProjectReport(db, input, input.scope, existing, existing.chatId);
    if (existing.revision !== input.expectedRevision) throw new DatabaseError('Report changed. Read the latest version before editing.', 409);
    const draft = workDraftSchema.parse(input.draft);
    const layouts = draft.layouts ?? existing.content.layouts;
    if ((layouts?.unified || existing.content.layouts?.unified) && !unifiedReportWritesEnabled(input.organizationId, !existing.content.layouts?.unified))
        throw new DatabaseError('Unified report editing is paused.', 409);
    if (existing.content.layouts?.unified && !layouts?.unified) throw new DatabaseError('This report uses a newer layout. Reopen it before editing.', 409);
    // Workspace chart projections are computed from trusted immutable results, never accepted as client data.
    for (const visual of draft.visuals) {
        const previous = existing.content.visuals.find(item => item.id === visual.id);
        if (visual.chartSpec) {
            if (!previous?.chartSpec || previous.evidenceId !== visual.evidenceId || JSON.stringify(previous.chartSpec) !== JSON.stringify(visual.chartSpec))
                throw new DatabaseError('Use the SQL Workspace to add or update this chart.', 400);
            visual.chartData = previous.chartData;
        } else {
            delete visual.chartData;
        }
    }

    if (input.source !== 'user' && draft.reviewedEvidenceGroupIds?.length) throw new DatabaseError('Only a person can mark evidence as reviewed.', 403);
    const sourceBody = draft.format === 'restricted-mdx' ? (draft.body ?? draft.markdown) : draft.markdown;
    let chatCharts = selectedCharts;
    if (input.source === 'agent' && existing.chatId && sourceBody.includes('dory://chart/')) {
        const history = await db.chat.listMessages({ ...input, sessionId: existing.chatId });
        const converted = resolveReportChatCharts(
            sourceBody,
            draft.visuals,
            [...history.filter(message => !input.scope?.projectContextId || message.metadata?.projectContextId === input.scope.projectContextId), ...(input.chatMessages ?? [])],
            Boolean(draft.format),
            existing.content.evidence,
            input.locale,
        );
        chatCharts = converted;
        draft.visuals = converted.visuals;
        if (draft.format) draft.body = converted.body;
        else draft.markdown = converted.body;
    }
    if (!draft.format) {
        try {
            referencedEvidence(draft.markdown, draft.visuals, draft.evidenceGroups ?? existing.content.evidenceGroups);
        } catch (error) {
            throw new DatabaseError(error instanceof Error ? error.message : 'Invalid reference.', 400);
        }
    }
    let body = draft.format === 'restricted-mdx' ? (draft.body ?? draft.markdown) : legacyToMdx(draft.markdown, draft.visuals);
    let parsed = parseReport(body, draft.visuals);
    if (input.source === 'agent' && draft.status === 'ready' && !parsed.diagnostics.length) {
        const unembedded = draft.visuals.filter(
            visual => !existing.content.visuals.some(prior => prior.id === visual.id) && !parsed.components.some(component => component.visualId === visual.id),
        );
        if (unembedded.length) {
            body += unembedded.map(visual => `\n\n${reportTagSource(visual)}`).join('');
            parsed = parseReport(body, draft.visuals);
            draft.format = 'restricted-mdx';
        }
    }
    if (parsed.diagnostics.length && input.source === 'agent')
        throw new DatabaseError(
            `WORK_REFERENCE_INVALID: ${parsed.diagnostics.map(item => `Line ${item.line ?? 1}: ${item.message} Offending text: ${JSON.stringify(body.split('\n')[(item.line ?? 1) - 1]?.slice(0, 240))}`).join('; ')}. No changes were saved. Correct or remove the invalid syntax. Component source must be a visual ID, not an artifact ID. Available visuals: ${JSON.stringify(draft.visuals.map(({ id, type, evidenceId }) => ({ id, type, evidenceId })))}. Read the latest report, then use patch.embedVisualIds with these visual IDs to embed components without writing tags manually.`,
            400,
        );
    if (
        parsed.diagnostics.length &&
        (draft.reviewedEvidenceGroupIds?.length ||
            (draft.evidenceGroups &&
                JSON.stringify(draft.evidenceGroups) !== JSON.stringify((existing.content.evidenceGroups ?? []).map(({ id, references }) => ({ id, references })))))
    )
        throw new DatabaseError('Fix the report syntax before saving evidence changes. Your edits remain in the editor.', 400);
    draft.markdown = parsed.diagnostics.length ? existing.content.markdown : draft.format ? parsed.presentation : draft.markdown;
    if (parsed.diagnostics.length) draft.status = 'draft';
    let evidenceGroups = existing.content.evidenceGroups ?? [];
    if (!parsed.diagnostics.length) {
        try {
            evidenceGroups = reconcileReportEvidenceGroups(existing.content, body, draft.evidenceGroups, draft.reviewedEvidenceGroupIds);
        } catch (error) {
            throw new DatabaseError(error instanceof Error ? error.message : 'Invalid evidence groups.', 400);
        }
    }
    let sourceChatId: string | undefined;
    let reportSourceRunId: string | undefined;
    const previousWrite = existing.content.agentWrite;
    const changedVisualIds = draft.visuals
        .filter(
            visual =>
                JSON.stringify(visual) !== JSON.stringify(existing.content.visuals.find(prior => prior.id === visual.id)) ||
                !existing.content.markdown.includes(`dory://visual/${visual.id}`) ||
                (previousWrite?.requestId === input.requestId && previousWrite?.visualIds.includes(visual.id)),
        )
        .map(visual => visual.id);
    if (input.source === 'agent' && input.runId && input.requestId) {
        const work = await db.works.assertChatTurn({ ...input, workId: input.runId, requestId: input.requestId });
        sourceChatId = typeof work.metadata?.chatId === 'string' ? work.metadata.chatId : undefined;
        const target = (work.metadata?.chatTurn as { reportTarget?: { documentId: string; sourceRunId?: string; chartType?: string; requireChart?: boolean } } | undefined)
            ?.reportTarget;
        if (target && target.documentId !== input.documentId) throw new DatabaseError('Update the selected report.', 403);
        reportSourceRunId = target?.sourceRunId;
        const requirements =
            (work.metadata?.chatTurn as { reportRequirements?: { requireChart?: boolean; chartType?: string; visualTypes?: Array<'chart' | 'metric' | 'table'> } } | undefined)
                ?.reportRequirements ?? target;
        const requiredTypes = (work.metadata?.chatTurn as { reportRequirements?: { visualTypes?: string[] } } | undefined)?.reportRequirements?.visualTypes ?? [];
        if (draft.status === 'ready') {
            const missingTypes = requiredTypes.filter(type => !draft.visuals.some(visual => visual.type === type && draft.markdown.includes(`dory://visual/${visual.id}`)));
            if (missingTypes.length)
                throw new DatabaseError(
                    `WORK_REFERENCE_INVALID: Requested report components are missing: ${missingTypes.join(', ')}. Register these visuals with actual evidence and embed them before saving as ready.`,
                    400,
                );
        }
        if (
            requirements?.requireChart &&
            draft.status === 'ready' &&
            !draft.visuals.some(
                visual =>
                    changedVisualIds.includes(visual.id) &&
                    visual.chart &&
                    (!requirements.chartType || visual.chart.type === requirements.chartType) &&
                    draft.markdown.includes(`dory://visual/${visual.id}`),
            )
        )
            throw new DatabaseError('The requested chart must be embedded in the report before saving it as ready.', 400);
    }
    const scope = input.scope ?? existing.scope;
    if (input.source === 'agent' && !input.requestId && existing.status === 'ready' && draft.status === 'draft' && !parsed.diagnostics.length) {
        throw new DatabaseError('The update is incomplete. The previous report is preserved. Explain the missing sources in chat, then retry.', 409);
    }
    let references: ReturnType<typeof referencedEvidence>;
    try {
        references = parsed.diagnostics.length
            ? { ids: existing.content.evidence.map(item => item.artifactId), visuals: draft.visuals }
            : referencedEvidence(draft.markdown, draft.visuals, evidenceGroups, layouts);
    } catch (error) {
        throw new DatabaseError(error instanceof Error ? error.message : 'Invalid references.', 400);
    }
    const { ids, visuals } = references;
    if (reportSourceRunId && draft.status === 'ready') {
        const results = (await db.artifacts.listByWork({ ...input, workId: reportSourceRunId })).filter(item => item.sourceResultSetId);
        if (results.length && !results.some(result => ids.includes(result.id)))
            throw new DatabaseError('Cite a saved result from the source Agent Run before finishing this report.', 400);
    }
    const newGroupReferences = evidenceGroups
        .flatMap(group => group.references)
        .filter(reference => !existing.content.evidence.some(item => item.artifactId === reference.artifactId));
    if (newGroupReferences.length) {
        const workIds = [...new Set([existing.content.sourceWorkId, input.runId].filter((id): id is string => Boolean(id)))];
        const candidates = (await Promise.all(workIds.map(workId => db.artifacts.listByWork({ organizationId: input.organizationId, userId: input.userId, workId })))).flat();
        if (newGroupReferences.some(reference => !candidates.some(candidate => candidate.id === reference.artifactId)))
            throw new DatabaseError('Choose evidence from this report or its current Work.', 403);
    }
    if (
        input.source === 'agent' &&
        input.runId &&
        draft.status === 'ready' &&
        !ids.length &&
        (existing.content.evidence.length || (await db.artifacts.listByWork({ ...input, workId: input.runId })).length)
    ) {
        throw new DatabaseError(
            'Query evidence is required in this report. Cite the relevant returned Artifact with [Source](dory://evidence/ARTIFACT_ID), or embed a table visual using that Artifact. Plain copied statistics are not a saved evidence link.',
            400,
        );
    }
    const runUsages = new Map<string, Promise<ReturnType<typeof appliedFromEvents>>>();
    function loadUsages(workId: string) {
        const existing = runUsages.get(workId);
        if (existing) return existing;
        const load = db.works.listEvents({ organizationId: input.organizationId, userId: input.userId, workId }).then(events => appliedFromEvents(events, workId));
        runUsages.set(workId, load);
        return load;
    }
    const evidence: WorkEvidence[] = await Promise.all(
        ids.map(async artifactId => {
            const saved = existing.content.evidence.find(item => item.artifactId === artifactId);
            if (saved) return saved;
            const artifact = await db.artifacts.get({ organizationId: input.organizationId, userId: input.userId, artifactId });
            if (input.source === 'agent' && scope.projectId && (artifact.workId ?? artifact.agentRunId) !== input.runId && !scope.projectArtifactIds?.includes(artifactId))
                throw new DatabaseError('Reference the result in the project before using it as evidence.', 403);
            const attachment = artifact.resultSet?.attachmentSource;
            if (!canReadAttachmentSource(attachment, input.userId, existing.chatId)) throw new DatabaseError('Attachment evidence belongs to another conversation.', 403);
            if (!attachment && (!artifact.connectionId || !scope.connectionIds.includes(artifact.connectionId)))
                throw new DatabaseError('Evidence is outside the selected analysis scope.', 403);
            if (!attachment) {
                const access = await resolveOrganizationAccess(input.organizationId, input.userId);
                if (!access?.permissions.connection.read || (artifact.resultSet?.pluginSource && (!access.permissions.artifact?.read || !access.permissions.data.read)))
                    throw new DatabaseError('Data source read access required.', 403);
            }
            if (artifact.workId) {
                if (!(await db.works.getById({ ...input, workId: artifact.workId }))) throw new DatabaseError('Evidence is unavailable.', 403);
            }
            if (!artifact.resultSet) throw new DatabaseError('Evidence has no query result.', 400);
            if (!attachment && artifact.connectionId && !isAnalysisDatabaseAllowed(scope, artifact.connectionId, artifact.resultSet.sourceDatabaseName))
                throw new DatabaseError('Evidence is outside the selected database.', 403);
            const result = await db.resultSets.readRows({
                organizationId: input.organizationId,
                userId: input.userId,
                resultSetId: artifact.resultSet.id,
                limit: REPORT_SNAPSHOT_ROW_LIMIT,
            });
            if (result.dataAvailability === 'none' || ((result.rowCount ?? 0) > 0 && !result.rows.length))
                throw new DatabaseError('Evidence data is no longer available. Re-run the query.', 409);
            const rows = result.rows;
            const resultId = artifact.resultSet.id;
            const appliedKnowledge =
                artifact.workId && scope.knowledgeMode !== 'none' && !attachment
                    ? (await loadUsages(artifact.workId)).filter(
                          item => item.artifactId === artifactId && item.resultSetId === resultId && projectKnowledgeAllowed(scope, item.ref),
                      )
                    : [];
            return {
                artifactId,
                ...(appliedKnowledge.length ? { appliedKnowledge } : {}),
                attachmentSource: attachment ?? undefined,
                title: artifact.title,
                connectionId: artifact.connectionId,
                connectionName: artifact.connectionName,
                sourceDatabaseName: artifact.resultSet.sourceDatabaseName,
                sql: artifact.resultSet.sql,
                ...(artifact.resultSet.pluginSource ? { pluginSource: artifact.resultSet.pluginSource } : {}),
                capturedAt: new Date(artifact.createdAt).toISOString(),
                columns: result.columns.map(column => column.name),
                columnTypes: result.columns.map(column => ({ name: column.name, type: String(column.databaseType ?? column.logicalType ?? 'unknown') })),
                rows,
                rowCount: result.rowCount ?? artifact.rowCount,
                truncated:
                    Boolean(artifact.resultSet.limited || result.limited || artifact.resultSet.pluginSource?.scope === 'partial') ||
                    result.dataAvailability === 'preview-only' ||
                    (result.rowCount ?? artifact.rowCount ?? rows.length) > rows.length,
                runId: artifact.workId,
            };
        }),
    );
    for (const visual of parsed.diagnostics.length ? [] : visuals) {
        const snapshot = evidence.find(item => item.artifactId === visual.evidenceId);
        if (visual.simulation && snapshot) {
            try {
                validateSimulationColumns(visual.simulation, snapshot.columns);
            } catch {
                throw new DatabaseError('Check the scenario formula and referenced data fields.', 400);
            }
        }
        const retainedSnapshot = existing.content.visuals.some(
            prior =>
                prior.id === visual.id &&
                prior.evidenceId === visual.evidenceId &&
                prior.type === visual.type &&
                canonicalValue(prior.chart && { ...prior.chart, seriesLayout: undefined }) === canonicalValue(visual.chart && { ...visual.chart, seriesLayout: undefined }) &&
                JSON.stringify(prior.metric) === JSON.stringify(visual.metric),
        );
        if (draft.format && snapshot?.truncated && !visual.allowSubset && !retainedSnapshot)
            throw new DatabaseError('Result exceeds the report snapshot range. Aggregate the query or explicitly select allowSubset.', 400);
        if (visual.metric) {
            for (const cell of [visual.metric, ...(visual.metric.items ?? []), ...(visual.metric.comparison ? [visual.metric.comparison] : [])]) {
                if (!snapshot?.columns.includes(cell.column) || !snapshot.rows[cell.rowIndex]) throw new DatabaseError('Metric cell does not exist in its evidence.', 400);
            }
        }
        if (visual.chart) {
            const source = evidence.find(item => item.artifactId === visual.evidenceId);
            const chatChart = chatCharts?.charts.get(visual.id);
            if (
                source &&
                chatChart &&
                [visual.chart.xKey, ...(visual.chart.yKeys?.map(series => series.key) ?? [visual.chart.yKey])].some(key => !key || !source.columns.includes(key))
            ) {
                const axes = reportChatChartAxes(chatChart, source);
                if (!axes)
                    throw new DatabaseError(
                        `WORK_REFERENCE_INVALID: This automatic chat chart cannot be represented by the original evidence columns without changing its data. ${JSON.stringify({ visualId: visual.id, evidenceId: visual.evidenceId, availableColumns: source.columns })} Re-run the query with the chart's grouping, buckets and numeric values computed in SQL or a source-side aggregation, then use the returned Artifact and its exact columns in the report visual.`,
                        400,
                    );
                visual.chart = axes;
            }
            const yKeys = visual.chart.yKeys ? visual.chart.yKeys.map(series => series.key) : [visual.chart.yKey];
            const missingKeys = [visual.chart.xKey, ...yKeys].filter(key => !source?.columns.includes(key));
            if (!source || missingKeys.length)
                throw new DatabaseError(
                    `WORK_REFERENCE_INVALID: Chart columns do not match its evidence. ${JSON.stringify({
                        visualId: visual.id,
                        evidenceId: visual.evidenceId,
                        missingKeys: [...new Set(missingKeys)],
                        availableColumns: source?.columns ?? [],
                    })} Use exact column names from this evidence for xKey and yKey/yKeys; labels are display text only. If the required data is absent, rerun the query and use its returned artifactId.`,
                    400,
                );
            if (source.rows.some(row => yKeys.some(key => row[key] != null && row[key] !== '' && reportNumber(row[key]) === null)))
                throw new DatabaseError('Chart series must contain numeric values or null.', 400);
            if (visual.chart.type === 'pie') {
                const key = yKeys[0];
                if (
                    yKeys.length !== 1 ||
                    source.rows.some(
                        row => row[key] === null || row[key] === undefined || String(row[key]).trim() === '' || !Number.isFinite(Number(row[key])) || Number(row[key]) < 0,
                    ) ||
                    source.rows.reduce((sum, row) => sum + Number(row[key]), 0) <= 0
                )
                    throw new DatabaseError('A pie requires one non-negative numeric series with a positive total.', 400);
                if (source.truncated || source.pluginSource?.scope === 'topK')
                    throw new DatabaseError('A pie requires a complete aggregate result. Re-run the query grouped by category.', 400);
            }
        }
    }
    for (const visual of parsed.diagnostics.length ? [] : visuals) {
        const source = evidence.find(item => item.artifactId === visual.evidenceId);
        if (visual.metric && (!source?.columns.includes(visual.metric.column) || !source.rows[visual.metric.rowIndex]))
            throw new DatabaseError('Metric cell does not exist in its evidence.', 400);
    }
    // A read elsewhere in this Work is not evidence that a query adopted the definition.
    const knowledge: WorkDocumentContent['knowledge'] = existing.content.knowledge.filter(item => !item.sourceVersion);
    for (const item of evidence.flatMap(row => row.appliedKnowledge ?? [])) {
        if (!knowledge.some(previous => previous.ref === item.ref && previous.sourceVersion === item.sourceVersion)) {
            knowledge.push({ ref: item.ref, title: item.title, revision: item.revision, sourceVersion: item.sourceVersion, content: JSON.stringify({ deepLink: item.deepLink }) });
        }
    }
    const content: WorkDocumentContent = {
        sourceWorkId: existing.content.sourceWorkId ?? input.runId,
        format: 'restricted-mdx',
        schemaVersion: 1,
        body,
        embeds: reportEmbeds(visuals, evidence),
        diagnostics: parsed.diagnostics,
        markdown: draft.markdown,
        visuals,
        evidence,
        evidenceGroups,
        knowledge,
        ...(input.source === 'agent' && input.requestId
            ? {
                  agentWrite: {
                      requestId: input.requestId,
                      revision: input.expectedRevision + 1,
                      visualIds: changedVisualIds,
                      writeKey: input.writeKey,
                  },
              }
            : {}),
    };
    if (input.source === 'agent' && draft.status === 'ready') await checkReportClaims(content, existing.status === 'ready' ? existing.content : emptyWorkContent());
    if (layouts) content.layouts = reconcileLayouts(existing.content, content, layouts);
    requireReportContentWrite(existing.content, content, input.organizationId);
    if (Buffer.byteLength(JSON.stringify(content), 'utf8') > 4_000_000) throw new DatabaseError('Report snapshot is too large. Use smaller aggregated results.', 400);
    const update = {
        ...input,
        title: draft.title,
        content,
        scope: scope.connectionMode === 'auto' ? { ...scope, connectionIds: [...new Set(evidence.flatMap(item => (item.connectionId ? [item.connectionId] : [])))] } : scope,
        status: draft.status,
    };
    return { update, sourceChatId };
}

/** Explicit promotion of a historical run; old runs are never migrated automatically. */
export async function patchWorkDocument(
    db: DBService,
    input: Owner & {
        documentId: string;
        expectedRevision: number;
        patch: z.infer<typeof workPatchSchema>;
        runId: string;
        requestId?: string;
        scope: AnalysisScope;
        locale?: Locale;
        chatMessages?: readonly unknown[];
    },
) {
    await assertDocumentWrite(input);
    const existing = input.requestId ? await db.workDocuments.agentView({ ...input, requestId: input.requestId }) : await db.workDocuments.get(input);
    const writeKey = createHash('sha256')
        .update(JSON.stringify([input.expectedRevision, input.patch]))
        .digest('hex');
    if (
        input.requestId &&
        existing.content.agentWrite?.requestId === input.requestId &&
        existing.content.agentWrite.writeKey === writeKey &&
        existing.revision === input.expectedRevision + 1
    )
        return existing;
    if (existing.revision !== input.expectedRevision) throw new DatabaseError('Report changed. Read the latest version before editing.', 409);
    const patch = workPatchSchema.parse(input.patch);
    let markdown: string;
    try {
        const edited = applyReportTextPatch(existing.content, patch);
        markdown = edited.markdown;
        patch.format = edited.format;
    } catch (error) {
        throw new DatabaseError(error instanceof Error ? error.message : 'Invalid edit.', 409);
    }
    const visuals = new Map(existing.content.visuals.map(visual => [visual.id, visual]));
    if (patch.visuals && new Set(patch.visuals.map(visual => visual.id)).size !== patch.visuals.length) throw new DatabaseError('Visual IDs must be unique.', 400);
    for (const visual of patch.visuals ?? []) visuals.set(visual.id, visual);
    const newVisualIds = (patch.visuals ?? []).filter(visual => !existing.content.visuals.some(prior => prior.id === visual.id)).map(visual => visual.id);
    // Ready reports append missing new visuals in saveWorkDraft after resolving any chat aliases.
    const deferNew = patch.status === 'ready' && markdown.includes('dory://chart/');
    for (const id of new Set([...(patch.embedVisualIds ?? []), ...newVisualIds])) {
        if (!visuals.has(id)) throw new DatabaseError('The visual to embed does not exist in this report. Supply its visual configuration.', 400);
        if (deferNew && newVisualIds.includes(id)) continue;
        if (patch.format) {
            if (!parseReport(markdown, [...visuals.values()]).components.some(item => item.visualId === id)) markdown += `\n\n${reportTagSource(visuals.get(id)!)}`;
        } else if (!markdown.includes(`dory://visual/${id}`))
            markdown += `\n\n![${translate(input.locale ?? routing.defaultLocale, 'WorkDocuments.Works.Types.chart')}](dory://visual/${id})`;
    }
    return saveWorkDraft(db, {
        ...input,
        source: 'agent',
        writeKey,
        draft: {
            title: patch.title ?? existing.title,
            format: patch.format,
            body: patch.format ? markdown : undefined,
            markdown,
            visuals: [...visuals.values()],
            evidenceGroups: patch.evidenceGroups,
            status: patch.status,
        },
    });
}

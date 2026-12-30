import { createHash, randomUUID } from 'node:crypto';
import { unifiedReportWritesEnabled, requireWorkReportStage, requireReportContentWrite } from '@/lib/server/work-report-rollout';
import type { ActionContext } from '@dory/actions';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import { reportWorkspaceRunId, reportUpdateResults } from '@dory/shared/types/report-updates';
import type { ReportUpdateContext, ReportResultPointer, ReportSqlPreview, ReportSqlUpdateResponse, ReportSqlSelection } from '@dory/shared/types/report-updates';
import type { ReportWorkingDraft } from '@dory/shared/types/report-workspace';
import type { WorkEvidence, WorkDocumentView } from '@dory/shared/types/work-document';
import { isAnalysisDatabaseAllowed } from '@dory/shared/utils/analysis-scope';
import { mergeReportDraftContent } from '@/lib/server/report-agent-draft';
import { reconcileLayouts } from '@/lib/work-documents/report-layout';
import { verifiedResult } from '@/lib/server/verified-sql-result';
import { z } from 'zod';
import { editableReport, parseReport } from '@/lib/work-documents/report-core';
import { recoverTabUpdates, defaultSqlSelections, reportUpdateSources, updateReady } from '@/lib/work-documents/report-updates';
import { referencedEvidence } from '@/lib/work-documents/markdown';
import { reportQueryImpact } from '@/lib/work-documents/report-query-impact';
import { canonicalValue, chartFields } from '@/lib/work-documents/workspace-presentation';
import { withReportCanvas } from '@/lib/work-documents/report-canvas';
import { decideReportSqlUpdate, checkedSqlSuggestions, citedSqlParagraphs, reviewSqlProse, type ReportSqlResult } from '@/lib/server/report-sql-update';
import { changeReportDraft, initialWorkingState, materializeWorkingContent, upgradeWorkingState, validateWorkingVisual } from '@/lib/work-documents/working-draft';
import { REPORT_SNAPSHOT_ROW_LIMIT } from '@/lib/work-documents/evidence-preview';
import { optionalArtifact } from '@/lib/server/report-workspace-context';
import { defineWebAction } from '../../define-web-action';
import { readReport, writeReport } from '../../policies';
import type { WebActionServices } from '../../types';

type Context = ActionContext<WebActionServices>;
const id = z.string().min(1).max(300);
const revision = z.number().int().positive();
const key = z.object({ documentId: id, workId: id, revision });
const edit = key.extend({ draftId: id.optional(), baseRevision: revision, expectedDraftRevision: revision });
const resultSchema = z.object({
    tabId: id,
    sessionId: id,
    setIndex: z.number().int().nonnegative(),
    resultSetId: id,
    sql: z.string().max(100000),
    rowCount: z.number().nonnegative(),
    connectionId: id,
    database: z.string().nullable(),
});
const itemSchema = z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
    tabId: id,
    sourceTabId: id,
    sourceArtifactId: id.optional(),
    title: z.string().trim().min(1).max(300),
    sql: z.string().max(100000),
    originalSql: z.string().max(100000).nullable(),
    executedSql: z.string().max(100000).optional(),
    results: z.array(resultSchema).max(200),
    needsReview: z.boolean().optional(),
});
const owner = (ctx: Context) => ({ organizationId: ctx.organizationId, userId: ctx.userId });

type Source = Pick<WorkDocumentView, 'id' | 'scope' | 'content'>;

async function authorizedOrigin(ctx: Context, document: Source, evidence: WorkEvidence, workId: string) {
    const db = ctx.services.db;
    const artifact = await optionalArtifact(ctx, evidence.artifactId, { reportSource: true });
    const origin = artifact?.workspaceTarget;
    if (!artifact?.sourceResultSetId || !origin || !artifact.resultSet || artifact.resultSet.attachmentSource) return null;
    const database = artifact.resultSet.sourceDatabaseName ?? evidence.sourceDatabaseName ?? null;
    if (
        !ctx.access.permissions.connection.read ||
        origin.connectionId !== evidence.connectionId ||
        !isAnalysisDatabaseAllowed(document.scope, origin.connectionId, database) ||
        (ctx.access.sourceScope && !ctx.access.sourceScope.read.includes(origin.connectionId))
    )
        return null;
    // Only a result already adopted into this personal report may originate in a different Work.
    // Never use the requested run or connection as proof of ownership.
    if (origin.mode === 'agent' && origin.workId !== workId) {
        if (!ctx.access.permissions.work?.read || !ctx.access.permissions.artifact?.read || !ctx.access.permissions.sql?.read || evidence.runId !== origin.workId) return null;
        const run = await db.works.getById({ ...owner(ctx), workId: origin.workId });
        if (
            !run ||
            run.archivedAt ||
            run.userId !== ctx.userId ||
            run.organizationId !== ctx.organizationId ||
            run.metadata?.source !== 'internal_chat' ||
            typeof run.metadata.chatId !== 'string'
        )
            return null;
        const session = await db.chat.readSession({ ...owner(ctx), sessionId: run.metadata.chatId });
        if (!session || session.archivedAt || (session.projectId ?? null) !== (document.scope.projectId ?? null)) return null;
        if (document.scope.projectId) {
            const { assertProjectArtifact } = await import('@/lib/server/work-project-context');
            const { resolveWorkProject } = await import('@/lib/server/work-projects');
            const { scope } = await resolveWorkProject(db, owner(ctx), document.scope.projectId, session.metadata?.projectSelection, document.scope.projectRevision);
            await assertProjectArtifact(db, owner(ctx), scope, artifact);
        }
        if (!(await db.connections.getById(ctx.organizationId, origin.connectionId))) return null;
    }
    return {
        tabId: origin.tabId,
        sessionId: origin.sessionId,
        setIndex: origin.setIndex,
        resultSetId: artifact.sourceResultSetId,
        sql: origin.sql ?? '',
        rowCount: evidence.rowCount ?? evidence.rows.length,
        connectionId: origin.connectionId,
        database,
    };
}

async function sourceReport(ctx: Context, input: z.infer<typeof key> & { historical?: boolean }) {
    const db = ctx.services.db;
    const target = { ...owner(ctx), documentId: input.documentId };
    const current = await db.workDocuments.get(target);
    const document = current.revision === input.revision ? current : await db.workDocuments.getVersion({ ...target, revision: input.revision });
    const runs = new Set(document.content.evidence.flatMap(e => (e.runId ? [e.runId] : [])));
    const workId = document.content.sourceWorkId ?? (runs.size === 1 ? [...runs][0] : null);
    const original = workId ? await db.works.getById({ ...target, workId }) : null;
    const scope = structuredClone(document.scope);
    const automatic = scope.connectionMode === 'auto' || (!scope.connectionMode && !scope.connectionIds.length);
    // An initially text-only report can gain its first chart before a version is saved.
    // Extend the execution scope only to the exact sources of server-owned draft evidence.
    if (automatic && !input.historical && ctx.access.permissions.report?.write !== false && current.revision === input.revision) {
        const active = await db.workDocuments.currentWorkingDraft({ ...target, revision: input.revision });
        const added = new Map<string, Set<string>>();
        for (const evidence of active?.state.content.evidence ?? []) {
            const id = evidence.connectionId;
            if (!id || scope.connectionIds.includes(id)) continue;
            const binding = await authorizedOrigin(ctx, document, evidence, input.workId);
            if (!binding || !(await db.connections.getById(ctx.organizationId, id))) continue;
            const databases = added.get(id) ?? new Set<string>();
            if (binding.database != null) databases.add(binding.database);
            added.set(id, databases);
        }
        for (const [id, databases] of added) {
            scope.connectionIds.push(id);
            if (databases.size) scope.databasesByConnection = { ...scope.databasesByConnection, [id]: [...databases] };
        }
    }
    const fallback = input.workId === reportWorkspaceRunId(document.id) && scope.connectionIds.length && (!original || !document.scope.connectionIds.length);
    if (fallback) await db.works.ensureReportWorkspace({ ...target, title: document.title, connectionId: scope.connectionIds[0] });
    else if (!original || original.workId !== input.workId) throw new DatabaseError('The report workspace is unavailable.', 403);
    return { target, current: { ...current, scope }, document: { ...document, scope } };
}
async function reportBindings(ctx: Context, document: Source, workId: string) {
    const bindings: Record<string, ReportResultPointer> = {};
    await Promise.all(
        document.content.evidence.map(async evidence => {
            if (!evidence.connectionId || !document.scope.connectionIds.includes(evidence.connectionId)) return;
            const binding = await authorizedOrigin(ctx, document, evidence, workId);
            if (binding) bindings[evidence.artifactId] = binding;
        }),
    );
    return bindings;
}

const load = defineWebAction({
    id: 'report.updates.get',
    domain: 'report',
    kind: 'query',
    risk: 'read',
    scopes: ['query:read'],
    permissions: readReport,
    actors: ['user'],
    inputSchema: key.extend({ historical: z.boolean().optional() }),
    outputSchema: z.custom<ReportUpdateContext>(),
    handler: async (ctx, input) => {
        const { target, current, document } = await sourceReport(ctx, input);
        const content = editableReport(document.content);
        const draft =
            current.revision === input.revision && !input.historical && ctx.access.permissions.report?.write !== false
                ? await ctx.services.db.workDocuments.initializeWorkingDraft({
                      requireCurrent: true,
                      ...target,
                      baseRevision: document.revision,
                      recoverUpdates: true,
                      state: {
                          ...initialWorkingState(document.title, content),
                          baseline: { revision: document.revision, version: document.version, title: document.title, content },
                      },
                  })
                : null;
        const working = draft ? upgradeWorkingState(draft, content).content : content;
        const bindings = await reportBindings(ctx, { ...document, content: working }, input.workId);
        return {
            document: { id: document.id, title: draft?.state.title ?? document.title, revision: document.revision, version: document.version, content: working },
            latestRevision: current.revision,
            userId: ctx.userId,
            draftId: draft?.id,
            baseRevision: draft?.baseRevision ?? document.revision,
            draftRevision: draft?.revision ?? 0,
            bindings,
            items: recoverTabUpdates(draft?.state.updates ?? [], bindings),
        };
    },
});
async function readCurrent(ctx: Context, input: z.infer<typeof edit>, replay?: { requestId: string; fingerprint: string }) {
    const { target, current } = await sourceReport(ctx, input);
    const draft = await ctx.services.db.workDocuments.workingDraft({ ...target, baseRevision: input.baseRevision });
    if (draft?.state.content.layouts?.unified && !unifiedReportWritesEnabled(ctx.organizationId)) throw new DatabaseError('Unified report editing is paused.', 409);
    if (input.draftId && input.draftId !== draft?.id) throw new DatabaseError('Report draft changed. Reopen the report.', 409);
    const receipt = draft?.state.sqlUpdateReceipt;
    if (draft && receipt && receipt.requestId === replay?.requestId) {
        if (receipt.fingerprint !== replay.fingerprint) throw new DatabaseError('This request was already used for another update.', 409);
        return { target, current, draft, receipt };
    }
    if (!draft || draft.revision !== input.expectedDraftRevision || current.revision !== input.revision || draft.expectedReportRevision !== current.revision)
        throw new DatabaseError('The report or workspace changed. Reload the current report to review your updates.', 409);
    return { target, current: { ...current, content: draft.state.content }, draft, receipt: undefined };
}
const save = defineWebAction({
    id: 'report.updates.save',
    domain: 'report',
    kind: 'command',
    risk: 'write',
    requiresConfirmation: false,
    scopes: ['query:write'],
    permissions: writeReport,
    actors: ['user'],
    inputSchema: edit.extend({ items: z.array(itemSchema).max(200) }),
    outputSchema: z.object({ draftRevision: revision }),
    handler: async (ctx, input) => {
        requireWorkReportStage('P1');
        const { target, draft, current } = await readCurrent(ctx, input);
        if (new Set(input.items.map(item => item.id)).size !== input.items.length || Buffer.byteLength(JSON.stringify(input.items)) > 2 * 1024 * 1024)
            throw new DatabaseError('Invalid update list.', 400);
        if (new Set(input.items.map(item => item.tabId)).size !== input.items.length) throw new DatabaseError('Duplicate SQL tab.', 400);
        const known = new Set((draft.state.updates ?? []).flatMap(reportUpdateResults).map(result => JSON.stringify(result)));
        for (const result of input.items.flatMap(item => item.results)) {
            if (!known.has(JSON.stringify(result))) await verifiedResult(ctx.services.db, owner(ctx), ctx.access.permissions.connection.read, current, input.workId, result);
        }
        const next = await ctx.services.db.workDocuments.saveWorkingDraft({ ...target, ...input, state: { ...draft.state, updates: input.items } });
        return { draftRevision: next.revision };
    },
});
async function verifiedEvidence(ctx: Context, document: Pick<WorkDocumentView, 'id' | 'scope' | 'content'>, workId: string, result: ReportResultPointer): Promise<WorkEvidence> {
    const { artifact, origin, set } = await verifiedResult(ctx.services.db, owner(ctx), ctx.access.permissions.connection.read, document, workId, result);
    const rows = await ctx.services.db.resultSets.readRows({ ...owner(ctx), resultSetId: set.id, limit: REPORT_SNAPSHOT_ROW_LIMIT });
    if (rows.dataAvailability !== 'full') throw new DatabaseError('Run the query again to restore the complete result.', 409);
    return {
        artifactId: artifact.id,
        title: artifact.title,
        sql: set.sql,
        connectionId: origin.connectionId,
        connectionName: artifact.connectionName,
        sourceDatabaseName: set.sourceDatabaseName,
        runId: workId,
        capturedAt: new Date(artifact.createdAt).toISOString(),
        rows: rows.rows,
        rowCount: rows.rowCount,
        columns: rows.columns.map(c => c.name),
        columnTypes: rows.columns.map(c => ({ name: c.name, type: String(c.databaseType ?? c.logicalType ?? 'unknown') })),
        truncated: false,
    } satisfies WorkEvidence;
}

const selectionSchema = z.object({
    resultSetId: id,
    sourceArtifactId: id.optional(),
    visualIds: z.array(id).max(200),
    fieldMappings: z.record(id, z.record(id, id)).optional(),
    insert: z.boolean().optional(),
});
const command = edit.extend({
    requestId: z.string().uuid(),
    mode: z.enum(['preview', 'suggest', 'apply']).optional(),
    selections: z.array(selectionSchema).max(200).optional(),
    accepted: z
        .array(z.object({ blockId: id, before: z.string().max(200000), text: z.string().trim().min(1).max(200000), artifactIds: z.array(id).min(1).max(200) }))
        .max(200)
        .optional(),
});

type Candidate = { preview: ReportSqlPreview; result: ReportSqlResult; tabId: string };

function previewBuilder(content: WorkDocumentView['content']) {
    const parsed = parseReport(content.body ?? '', content.visuals);
    if (parsed.diagnostics.length) throw new DatabaseError(parsed.diagnostics[0].message, 400);
    const visuals = referencedEvidence(parsed.presentation, content.visuals, content.evidenceGroups, content.layouts).visuals;
    const paragraphs = citedSqlParagraphs(content);
    return (result: ReportSqlResult, ambiguous: boolean): ReportSqlPreview => {
        const sourceArtifactId = result.replaces[0];
        const previous = content.evidence.find(item => item.artifactId === sourceArtifactId);
        const { columns, rowCount } = result.evidence;
        const targets = visuals
            .filter(visual => visual.evidenceId === sourceArtifactId)
            .map(visual => {
                const { components } = reportQueryImpact(content, visual, result.evidence);
                const linked = components.filter(item => item.linked);
                const fields = chartFields(visual);
                const missing = fields.filter(field => !columns.includes(field));
                const invalid = linked.filter(item => item.missing.some(field => item.id !== visual.id || !missing.includes(field)));
                let blocked = invalid.length ? invalid.map(item => item.title + ' (' + item.missing.join(', ') + ')').join(', ') : undefined;
                if (!missing.length && !blocked) {
                    try {
                        validateWorkingVisual(visual, result.evidence);
                    } catch (error) {
                        if (!(error instanceof DatabaseError)) throw error;
                        blocked = error.message;
                    }
                }
                return {
                    id: visual.id,
                    title: visual.title,
                    occurrences: Math.max(1, parsed.components.filter(component => component.visualId === visual.id).length),
                    missing,
                    blocked,
                    dependencies: linked.filter(item => item.id !== visual.id).map(item => item.title),
                };
            });
        return {
            resultSetId: result.resultSetId,
            sourceArtifactId,
            ambiguous,
            title: previous?.title ?? result.tabTitle,
            rowCount: rowCount ?? result.evidence.rows.length,
            columns,
            added: columns.filter(column => !previous?.columns.includes(column)),
            removed: previous?.columns.filter(column => !columns.includes(column)) ?? [],
            targets,
            review: paragraphs.filter(block => block.sources.includes(sourceArtifactId)).map(block => block.title),
        };
    };
}

/** Verify the entire originating run, even when only one result or component was chosen. */
async function collectTabResults(ctx: Context, input: z.infer<typeof command>, current: Pick<WorkDocumentView, 'id' | 'scope' | 'content'>, draft: ReportWorkingDraft) {
    const db = ctx.services.db;
    const bindings = await reportBindings(ctx, current, input.workId);
    const items = recoverTabUpdates(draft.state.updates ?? [], bindings);
    const selected = input.selections && new Set(input.selections.map(item => item.resultSetId));
    const buildPreview = previewBuilder(current.content);
    const candidates: Candidate[] = [];
    const unavailable: string[] = [];
    for (const item of items) {
        if (selected && !item.results.some(result => selected.has(result.resultSetId))) continue;
        if (!updateReady(item)) {
            if (!input.mode) throw new DatabaseError('Run every changed SQL tab before updating the report.', 409);
            continue;
        }
        try {
            const first = item.results[0];
            const tab = await db.tabState.loadTabState(item.tabId, ctx.userId, first.connectionId, input.workId);
            if (tab?.content !== item.sql) throw new DatabaseError('The saved tab SQL changed. Run the current query again.', 409);
            const session = await db.resultSets.getQuerySession({ ...owner(ctx), sessionId: first.sessionId });
            if (
                session?.status !== 'success' ||
                session.resultSetCount !== item.results.length ||
                new Set(item.results.map(result => result.setIndex)).size !== item.results.length
            )
                throw new DatabaseError('Run the complete SQL tab again.', 409);
            const batch: Candidate[] = [];
            for (const { result, sources } of reportUpdateSources(item, bindings)) {
                if (
                    result.tabId !== item.tabId ||
                    result.connectionId !== first.connectionId ||
                    result.sessionId !== first.sessionId ||
                    !(await db.resultSets.matchesExecutedBatch({ ...owner(ctx), resultSetId: result.resultSetId, sql: item.sql }))
                )
                    throw new DatabaseError('The result does not match this SQL execution.', 409);
                const evidence = await verifiedEvidence(ctx, current, input.workId, result);
                if (selected && !selected.has(result.resultSetId)) continue;
                const sourceIds = sources.length ? sources.map(([id]) => id) : [undefined];
                for (const sourceId of sourceIds) {
                    const previous = current.content.evidence.find(e => e.artifactId === sourceId);
                    const entry: ReportSqlResult = {
                        resultSetId: result.resultSetId,
                        evidence: { ...evidence, sourceSchemaName: previous?.sourceSchemaName },
                        replaces: sourceId ? [sourceId] : [],
                        tabTitle: item.title,
                        originalSql: item.originalSql,
                    };
                    batch.push({ result: entry, preview: buildPreview(entry, sources.length > 1), tabId: item.tabId });
                }
            }
            candidates.push(...batch);
        } catch (error) {
            if (input.mode !== 'preview' || !(error instanceof DatabaseError && [404, 409, 410].includes(error.code))) throw error;
            unavailable.push(item.title);
        }
    }
    return { candidates, unavailable, items };
}

function selectedCandidates(candidates: Candidate[], selections: ReportSqlSelection[]) {
    const seen = new Set<string>(),
        seenSources = new Set<string>();
    return selections.map(selection => {
        const candidate = candidates.find(({ preview }) => preview.sourceArtifactId === selection.sourceArtifactId && preview.resultSetId === selection.resultSetId);
        if (!candidate || seen.has(selection.resultSetId) || (selection.sourceArtifactId && seenSources.has(selection.sourceArtifactId)))
            throw new DatabaseError('The selected query binding changed. Preview the update again.', 409);
        seen.add(selection.resultSetId);
        if (selection.sourceArtifactId) seenSources.add(selection.sourceArtifactId);
        if (selection.insert ? candidate.preview.targets.length || selection.visualIds.length : !selection.visualIds.length)
            throw new DatabaseError('Select a component or insert an unlinked table.', 400);
        for (const id of selection.visualIds) {
            const target = candidate.preview.targets.find(target => target.id === id);
            if (!target || target.blocked) throw new DatabaseError('The selected component is unavailable or has incompatible fields.', 409);
            const fields = selection.fieldMappings?.[id] ?? {};
            if (Object.keys(fields).some(key => !target.missing.includes(key)) || target.missing.some(key => !candidate.preview.columns.includes(fields[key])))
                throw new DatabaseError('Choose a replacement for each missing field.', 400);
        }
        return { ...candidate, selection };
    });
}

function commitAction(decide: typeof decideReportSqlUpdate) {
    return defineWebAction({
        id: 'report.updates.commit',
        domain: 'report',
        kind: 'command',
        risk: 'write',
        requiresConfirmation: false,
        scopes: ['query:write', 'analysis:run'],
        permissions: writeReport,
        actors: ['user'],
        inputSchema: command,
        outputSchema: z.custom<ReportSqlUpdateResponse>(),
        handler: async (ctx, input): Promise<ReportSqlUpdateResponse> => {
            requireWorkReportStage('P1');
            const fingerprint = createHash('sha256').update(canonicalValue(input)).digest('hex');
            const { target, current, draft, receipt } = await readCurrent(ctx, input, { requestId: input.requestId, fingerprint });
            if (receipt) return { revision: input.revision, draftRevision: receipt.draftRevision };
            const working: ReportWorkingDraft = { ...draft, state: withReportCanvas(upgradeWorkingState(draft, current.content)), results: { ...draft.results } };
            const { candidates, unavailable, items } = await collectTabResults(ctx, input, { ...current, content: working.state.content }, working);
            const previews = candidates.map(candidate => candidate.preview);
            const response = { revision: current.revision, draftRevision: draft.revision };
            if (input.mode === 'preview') return { ...response, previews, unavailable };
            // Legacy callers lack a component list. Keep the old request shape, but never create a report version.
            const selections = input.selections ?? (!input.mode ? defaultSqlSelections(previews).filter(selection => selection.visualIds.length) : []);
            if (!selections.length) {
                if (!input.mode) return { ...response, unchanged: true };
                throw new DatabaseError('Select at least one component.', 400);
            }
            const chosen = selectedCandidates(candidates, selections);
            const replacements = new Map(chosen.flatMap(({ result, selection }) => (selection.insert ? [] : result.replaces.map(id => [id, result.evidence.artifactId] as const))));
            if (input.mode === 'suggest') {
                const decision = await decide({
                    title: working.state.title,
                    content: working.state.content,
                    results: chosen.filter(item => !item.selection.insert).map(item => item.result),
                    context: { ...owner(ctx), req: ctx.services.req, locale: ctx.locale ?? undefined },
                });
                return { ...response, suggestions: checkedSqlSuggestions(working.state.content, replacements, decision.edits) };
            }
            const before = working.state;
            for (const { result, selection } of chosen) {
                const { resultSetId, evidence } = result;
                working.results[resultSetId] = { sourceArtifactId: selection.sourceArtifactId ?? '', evidence };
                working.state = changeReportDraft(
                    working,
                    selection.insert
                        ? { type: 'insert', resultId: resultSetId, anchorId: 'root', position: 'end', visual: { id: randomUUID(), type: 'table', title: result.tabTitle } }
                        : { type: 'replace', resultId: resultSetId, blockIds: selection.visualIds, fieldMappings: selection.fieldMappings },
                );
                for (const visual of working.state.content.visuals) {
                    if (!visual.chartSpec || !selection.visualIds.includes(visual.id)) continue;
                    visual.chartData = await ctx.services.db.resultSets.readChart({ ...owner(ctx), resultSetId, ...visual.chartSpec });
                }
            }
            const state = working.state;
            reviewSqlProse(state.content, replacements, input.accepted ?? []);
            state.content = { ...materializeWorkingContent(state, working.results, true), sourceWorkId: input.workId, agentWrite: undefined, reviewedEvidenceGroupIds: undefined };
            if (input.accepted?.length) state.content.layouts = reconcileLayouts(before.content, state.content, before.content.layouts);
            state.proseNeedsReview =
                before.proseNeedsReview || reportHasProse(before.content) || citedSqlParagraphs(before.content).some(block => block.sources.some(id => replacements.has(id)));
            const consumed = new Set(chosen.map(item => item.tabId));
            state.updates = items.filter(item => !consumed.has(item.tabId));
            const prepared = mergeReportDraftContent({ ...before, updates: state.updates }, state.content, state.title);
            prepared.proseNeedsReview = state.proseNeedsReview;
            prepared.sqlUpdateReceipt = { requestId: input.requestId, fingerprint, draftRevision: draft.revision + 1 };
            requireReportContentWrite(before.content, prepared.content, ctx.organizationId);
            if (Buffer.byteLength(JSON.stringify(prepared)) > 4 * 1024 * 1024) throw new DatabaseError('The working report exceeds 4 MiB. Reduce the result range.', 400);
            const next = await ctx.services.db.workDocuments.saveWorkingDraft({
                ...target,
                baseRevision: draft.baseRevision,
                expectedDraftRevision: draft.revision,
                revision: current.revision,
                state: prepared,
            });
            return { ...response, draftRevision: next.revision };
        },
    });
}
function reportHasProse(content: WorkDocumentView['content']) {
    return parseReport(content.body ?? '', content.visuals).tree?.children.some(node => node.type === 'paragraph' && node.children.some(child => child.type !== 'image')) ?? false;
}
export function createReportUpdateActions(decide: typeof decideReportSqlUpdate = decideReportSqlUpdate) {
    return [load, save, commitAction(decide)];
}
export const reportUpdateActions = createReportUpdateActions();

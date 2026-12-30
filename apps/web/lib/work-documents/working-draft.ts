import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { ReportApplyTarget, ReportQueryTab, ReportWorkingDraft, ReportWorkingState } from '@dory/shared/types/report-workspace';
import type { WorkDocumentContent, WorkEvidence, WorkVisual } from '@dory/shared/types/work-document';

import { withReportCanvas, movedCanvasBlocks } from './report-canvas';
import { reportEvidenceParagraphs } from './evidence-groups';
import { canonicalValue } from './workspace-presentation';
import { reportNumber } from './format';
import { remapChartFields, resultUsedBy } from './workspace-presentation';
import { referencedEvidence } from './markdown';
import { validateReportReplacement } from './report-query-impact';
import { validateSimulationColumns } from './report-simulation';
import { editableReport, parseReport, reportEmbeds, reportOutline, reportTagSource } from './report-core';

function reportSourceTabs(content: WorkDocumentContent) {
    const groups = new Map<string, ReportQueryTab>();
    for (const evidence of content.evidence) {
        const key = evidence.snapshotId ?? evidence.artifactId;
        const componentIds = content.visuals.filter(visual => visual.evidenceId === evidence.artifactId).map(visual => visual.id);
        const prior = groups.get(key);
        if (prior) prior.componentIds.push(...componentIds);
        else
            groups.set(key, {
                id: `query_${groups.size + 1}`,
                title: evidence.title,
                sourceArtifactId: evidence.artifactId,
                snapshotArtifactId: evidence.artifactId,
                sql: evidence.sql ?? '',
                hidden: false,
                componentIds,
            });
    }
    return [...groups.values()];
}

export function initialWorkingState(title: string, raw: WorkDocumentContent): ReportWorkingState {
    const content = editableReport(raw);
    const tabs = reportSourceTabs(content);
    return {
        title,
        content,
        tabs,
        activeTabId: tabs[0]?.id ?? null,
        proseNeedsReview: false,
        bindingVersion: 2,
        charts: [],
        baseline: { revision: 1, title, content: structuredClone(content) },
    };
}

/** Keep SQL edits and candidates when a report edit removes the last reference to a draft-only snapshot. */
export function reconcileReportSources(state: ReportWorkingState, content: WorkDocumentContent, results: ReportWorkingDraft['results'] = {}) {
    const retained = new Set(content.evidence.map(item => item.artifactId));
    const baseline = new Set(state.baseline?.content.evidence.map(item => item.artifactId));
    const executions = Object.values(results);
    const tabs: ReportQueryTab[] = [];
    for (const tab of state.tabs) {
        const componentIds = tab.componentIds.filter(id =>
            content.visuals.some(item => item.id === id && item.evidenceId === state.content.visuals.find(previous => previous.id === id)?.evidenceId),
        );
        if (!tab.snapshotArtifactId || retained.has(tab.snapshotArtifactId)) {
            tabs.push({ ...tab, componentIds });
            continue;
        }
        const previous = state.content.evidence.find(item => item.artifactId === tab.snapshotArtifactId);
        const untouched =
            previous &&
            !baseline.has(previous.artifactId) &&
            tab.sourceArtifactId === previous.artifactId &&
            !tab.copiedFromId &&
            tab.sql === (previous.sql ?? '') &&
            tab.title === previous.title;
        if (untouched && !componentIds.length && !tab.resultIds?.length && !tab.candidateId && !tab.appliedId && !executions.some(item => item.tabId === tab.id)) continue;
        tabs.push({ ...tab, componentIds, snapshotArtifactId: undefined, selectedResultId: tab.selectedResultId === 'snapshot' ? undefined : tab.selectedResultId });
    }
    const assigned = new Set(tabs.flatMap(tab => tab.componentIds));
    for (const source of reportSourceTabs(content)) {
        const result = executions.find(item => item.evidence.artifactId === source.sourceArtifactId);
        const tab =
            (result?.tabId && tabs.find(item => item.id === result.tabId)) ||
            tabs.find(item => item.snapshotArtifactId === source.snapshotArtifactId || item.sourceArtifactId === source.sourceArtifactId);
        const ids = source.componentIds.filter(id => !assigned.has(id));
        if (tab) {
            tab.componentIds.push(...ids);
            if (!tab.snapshotArtifactId && tab.sourceArtifactId === source.sourceArtifactId && !result) tab.snapshotArtifactId = source.snapshotArtifactId;
        } else if (ids.length || !state.content.evidence.some(item => item.artifactId === source.sourceArtifactId)) {
            tabs.push({ ...source, id: 'query_' + crypto.randomUUID(), componentIds: ids });
        }
    }
    const activeTabId = tabs.some(tab => tab.id === state.activeTabId) ? state.activeTabId : (tabs.find(tab => !tab.hidden)?.id ?? null);
    const charts = state.charts?.filter(
        chart =>
            results[chart.resultSetId] ||
            retained.has('artifact_' + chart.resultSetId) ||
            !state.content.evidence.some(item => item.artifactId === 'artifact_' + chart.resultSetId),
    );
    const target = state.applyTarget;
    const applyTarget =
        target &&
        (content.visuals.some(item => item.id === target.componentId && item.evidenceId === target.artifactId) ||
            content.evidenceGroups?.some(group => group.id === target.groupId && group.references.some(reference => reference.artifactId === target.artifactId)))
            ? target
            : undefined;
    return { tabs, activeTabId, charts, applyTarget };
}

export function validateWorkingVisual(visual: WorkVisual, evidence: WorkEvidence) {
    if (evidence.truncated && !visual.allowSubset) throw new DatabaseError(`“${visual.title}”: explicitly allow partial results or rerun an aggregate query.`, 400);
    if (visual.simulation) {
        try {
            validateSimulationColumns(visual.simulation, evidence.columns);
        } catch {
            throw new DatabaseError('“' + visual.title + '”: the formula references unavailable fields.', 400);
        }
    }
    if (evidence.pluginSource?.scope === 'topK' && (visual.chart?.type === 'pie' || visual.chartSpec?.chartType === 'pie'))
        throw new DatabaseError('A pie requires a complete aggregate result.', 400);
    if (visual.chartSpec) {
        const spec = visual.chartSpec;
        const keys = [
            spec.xKey,
            ...(spec.groupKey && spec.groupKey !== '__none__' ? [spec.groupKey] : []),
            ...(spec.filters ?? []).map(filter => filter.col),
            ...(spec.search?.columns ?? []),
        ];
        // Metric keys encode aggregate operations, e.g. sum:duration; count has no column.
        if (spec.yKey !== 'count' && !/^(sum|avg|min|max|count_distinct|count_true):.+$/.test(spec.yKey))
            throw new DatabaseError('Unsupported chart aggregation. Update its configuration.', 400);
        const metricColumn = spec.yKey.includes(':') ? spec.yKey.slice(spec.yKey.indexOf(':') + 1) : spec.yKey;
        if (spec.yKey !== 'count') keys.push(metricColumn);
        if (keys.some(key => !evidence.columns.includes(key))) throw new DatabaseError(`“${visual.title}”: chart fields changed. Update its configuration.`, 400);
        const numericColumns = [...(/^(sum|avg|min|max):/.test(spec.yKey) ? [metricColumn] : []), ...(['scatter', 'histogram'].includes(spec.chartType) ? [spec.xKey] : [])];
        for (const key of numericColumns) {
            const type = evidence.columnTypes?.find(column => column.name === key)?.type ?? '';
            if (
                /(^|[^a-z])(string|varchar|char|text|json|uuid|boolean|bool|date|timestamp|datetime)([^a-z]|$)/i.test(type) ||
                evidence.rows.some(row => row[key] != null && row[key] !== '' && reportNumber(row[key]) === null)
            )
                throw new DatabaseError(`“${visual.title}”: chart field “${key}” is no longer numeric. Update its configuration.`, 400);
        }
    }
    if (visual.metric) {
        for (const cell of [visual.metric, ...(visual.metric.items ?? []), ...(visual.metric.comparison ? [visual.metric.comparison] : [])]) {
            if (!evidence.columns.includes(cell.column) || !evidence.rows[cell.rowIndex])
                throw new DatabaseError(`“${visual.title}”: metric column or row no longer exists. Update its configuration.`, 400);
        }
    }
    if (visual.chart) {
        const keys = visual.chart.yKeys?.map(item => item.key) ?? [visual.chart.yKey!];
        if ([visual.chart.xKey, ...keys].some(key => !evidence.columns.includes(key)))
            throw new DatabaseError(`“${visual.title}”: chart fields changed. Update its configuration.`, 400);
        if (evidence.rows.some(row => keys.some(key => row[key] != null && row[key] !== '' && reportNumber(row[key]) === null)))
            throw new DatabaseError('Chart series must be numeric.', 400);
        if (
            visual.chart.type === 'pie' &&
            (evidence.truncated ||
                keys.length !== 1 ||
                evidence.rows.some(row => row[keys[0]] == null || !Number.isFinite(Number(row[keys[0]])) || Number(row[keys[0]]) < 0) ||
                evidence.rows.reduce((sum, row) => sum + Number(row[keys[0]]), 0) <= 0)
        )
            throw new DatabaseError('A pie requires a complete, non-negative series with a positive total.', 400);
    }
}

/** Materialize only server-owned evidence. Client bindings/configuration contain no rows or provenance. */
export function materializeWorkingContent(state: ReportWorkingState, results: ReportWorkingDraft['results'], validate = false): WorkDocumentContent {
    if (state.bindingVersion === 2) {
        const trusted = new Map([...Object.values(results).map(result => result.evidence), ...state.content.evidence].map(evidence => [evidence.artifactId, evidence]));
        const ids = new Set<string>();
        for (const visual of state.content.visuals) {
            if (ids.has(visual.id)) throw new DatabaseError('Duplicate component ID.', 400);
            ids.add(visual.id);
            const evidence = trusted.get(visual.evidenceId);
            if (!evidence) throw new DatabaseError('The selected result is unavailable.', 409);
            if (validate) validateWorkingVisual(visual, evidence);
        }
        const parsed = parseReport(state.content.body ?? '', state.content.visuals);
        if (validate && parsed.diagnostics.length) throw new DatabaseError(parsed.diagnostics[0].message, 400);
        const referenced = referencedEvidence(parsed.presentation, state.content.visuals, state.content.evidenceGroups, state.content.layouts);
        const evidence = referenced.ids.map(id => {
            const value = trusted.get(id);
            if (!value) throw new DatabaseError('Report evidence is unavailable.', 409);
            return value;
        });
        return { ...state.content, evidence, embeds: reportEmbeds(state.content.visuals, evidence), markdown: parsed.presentation, diagnostics: parsed.diagnostics };
    }
    const seen = new Set<string>();
    const visuals = state.content.visuals.map(visual => {
        const owners = state.tabs.filter(tab => tab.componentIds.includes(visual.id));
        if (owners.length !== 1) throw new DatabaseError('Every component must belong to exactly one query.', 400);
        const tab = owners[0];
        const evidence = tab.appliedId ? results[tab.appliedId]?.evidence : state.content.evidence.find(item => item.artifactId === tab.snapshotArtifactId);
        if (!evidence) throw new DatabaseError('Apply a successful query result before adding it to the report.', 400);
        const next = { ...visual, evidenceId: evidence.artifactId };
        if (validate) validateWorkingVisual(next, evidence);
        if (seen.has(visual.id)) throw new DatabaseError('Duplicate component ID.', 400);
        seen.add(visual.id);
        return next;
    });
    const all = [...state.content.evidence, ...state.tabs.flatMap(tab => (tab.appliedId && results[tab.appliedId] ? [results[tab.appliedId].evidence] : []))];
    const evidence = [...new Map(all.map(item => [item.artifactId, item])).values()];
    const parsed = parseReport(state.content.body ?? '', visuals);
    if (validate && (parsed.diagnostics.length || !state.content.body?.trim())) throw new DatabaseError(parsed.diagnostics[0]?.message ?? 'Report text is empty.', 400);
    return { ...state.content, visuals, evidence, embeds: reportEmbeds(visuals, evidence), markdown: parsed.presentation, diagnostics: parsed.diagnostics };
}

export function versionContent(draft: ReportWorkingDraft) {
    const content = materializeWorkingContent(draft.state, draft.results, true);
    const referenced = referencedEvidence(content.markdown, content.visuals, content.evidenceGroups, content.layouts);
    const evidence = content.evidence.filter(item => referenced.ids.includes(item.artifactId));
    return { ...content, visuals: referenced.visuals, evidence, embeds: reportEmbeds(referenced.visuals, evidence), agentWrite: undefined };
}

/** An execution is a candidate until a single, still-current report reference is selected. */
export function applyWorkingResult(draft: ReportWorkingDraft, tabId: string, resultId: string, target: ReportApplyTarget, newTabId: string): ReportWorkingState {
    const tab = draft.state.tabs.find(item => item.id === tabId);
    const result = draft.results[resultId];
    if (!tab || !result || result.sourceArtifactId !== tab.sourceArtifactId) throw new DatabaseError('Query result unavailable.', 403);
    if (Boolean(target.componentId) === Boolean(target.groupId)) throw new DatabaseError('Select one report component or evidence reference.', 400);
    const state = structuredClone(draft.state);
    if (target.componentId) {
        const visual = state.content.visuals.find(item => item.id === target.componentId);
        const owner = state.tabs.find(item => item.componentIds.includes(target.componentId!));
        if (!visual || visual.evidenceId !== target.artifactId || !owner || owner.sourceArtifactId !== tab.sourceArtifactId)
            throw new DatabaseError('The report target changed. Select the target again.', 409);
        validateWorkingVisual(visual, result.evidence);
        validateReportReplacement(draft.state.content, visual, result.evidence);
        if (owner.id === tabId && owner.componentIds.length === 1) owner.appliedId = resultId;
        else {
            if (state.tabs.length >= 100 || state.tabs.some(item => item.id === newTabId))
                throw new DatabaseError('Too many query tabs. Close unused queries before applying.', 400);
            owner.componentIds = owner.componentIds.filter(id => id !== visual.id);
            state.tabs.push({ ...tab, id: newTabId, copiedFromId: tab.id, title: visual.title, componentIds: [visual.id], appliedId: resultId, hidden: false });
            state.activeTabId = newTabId;
        }
    } else {
        const group = state.content.evidenceGroups?.find(item => item.id === target.groupId);
        const source = state.content.evidence.find(item => item.artifactId === target.artifactId);
        const belongs =
            target.artifactId === tab.sourceArtifactId ||
            Object.values(draft.results).some(item => item.sourceArtifactId === tab.sourceArtifactId && item.evidence.artifactId === target.artifactId);
        if (!group || !source || !belongs || !group.references.some(item => item.artifactId === target.artifactId))
            throw new DatabaseError('The conclusion reference changed. Select the target again.', 409);
        if (group.references.some(item => item.artifactId !== target.artifactId && item.artifactId === result.evidence.artifactId))
            throw new DatabaseError('This result is already linked to the conclusion.', 400);
        group.references = group.references.map(item => (item.artifactId === target.artifactId ? { ...item, artifactId: result.evidence.artifactId } : item));
        group.needsReview = true;
        if (!state.content.evidence.some(item => item.artifactId === result.evidence.artifactId)) state.content.evidence.push(result.evidence);
    }
    state.content = materializeWorkingContent(state, draft.results, true);
    state.proseNeedsReview = true;
    return state;
}

/** Upgrade once, preserving already applied legacy bindings and their result records. */
export function upgradeWorkingState(draft: ReportWorkingDraft, baseline: WorkDocumentContent): ReportWorkingState {
    if (draft.state.bindingVersion === 2) return draft.state;
    const content = materializeWorkingContent(draft.state, draft.results);
    return {
        ...draft.state,
        content,
        bindingVersion: 2,
        charts: [],
        baseline: { revision: draft.expectedReportRevision, title: draft.state.title, content: editableReport(baseline) },
    };
}

export type ReportDraftOperation =
    | { type: 'replace'; resultId: string; blockIds: string[]; chartSpec?: WorkVisual['chartSpec']; fieldMappings?: Record<string, Record<string, string>> }
    | { type: 'insert'; resultId: string; visual: Pick<WorkVisual, 'id' | 'type' | 'title' | 'chartSpec'>; anchorId: string; position: 'before' | 'after' | 'end' }
    | { type: 'move'; blockId: string; anchorId: string; position: 'before' | 'after' }
    | { type: 'rename'; blockId: string; title: string }
    | { type: 'undo' }
    | { type: 'remove' | 'revert'; blockId: string };

export function changeReportDraft(draft: ReportWorkingDraft, operation: ReportDraftOperation): ReportWorkingState {
    const state = withReportCanvas(structuredClone(draft.state));
    const before = { content: structuredClone(state.content), blocks: structuredClone(state.canvas.blocks), proseNeedsReview: state.proseNeedsReview };
    if (operation.type === 'undo') {
        if (!state.canvas.undo) return state;
        const undo = state.canvas.undo;
        Object.assign(state, reconcileReportSources(state, undo.content, draft.results));
        state.title = undo.title ?? state.title;
        state.content = undo.content;
        state.proseNeedsReview = undo.proseNeedsReview;
        state.canvas = { ...state.canvas, blocks: undo.blocks, undo: undefined };
        return withReportCanvas(state);
    }
    if (state.bindingVersion !== 2) throw new DatabaseError('Reopen the workspace to upgrade this draft.', 409);
    const content = state.content;
    const body = content.body ?? '';
    const outline = reportOutline(body, content.visuals);
    if (operation.type === 'replace' || operation.type === 'insert') {
        const snapshot = operation.resultId.startsWith('snapshot:')
            ? [...state.content.evidence, ...(state.baseline?.content.evidence ?? [])].find(item => item.artifactId === operation.resultId.slice(9))
            : undefined;
        const result = draft.results[operation.resultId] ?? (snapshot ? { evidence: snapshot } : undefined);
        if (!result) throw new DatabaseError('Result unavailable. Run the query again.', 409);
        if (!content.evidence.some(item => item.artifactId === result.evidence.artifactId)) content.evidence.push(result.evidence);
        if (operation.type === 'replace') {
            if (!operation.blockIds.length || new Set(operation.blockIds).size !== operation.blockIds.length) throw new DatabaseError('Select report blocks.', 400);
            const active = referencedEvidence(parseReport(body, content.visuals).presentation, content.visuals, content.evidenceGroups, content.layouts).visuals;
            for (const id of operation.blockIds) {
                const visual = active.find(item => item.id === id) ?? (outline.some(item => item.visualId === id) ? content.visuals.find(item => item.id === id) : undefined);
                if (!visual) throw new DatabaseError('The target changed. Select it again.', 409);
                if (operation.chartSpec && visual.type !== 'chart') throw new DatabaseError('Select a chart target.', 400);
                if (!Object.keys(operation.fieldMappings?.[id] ?? {}).length && resultUsedBy([visual], result.evidence, operation.chartSpec).length) continue;
                visual.evidenceId = result.evidence.artifactId;
                if (operation.chartSpec) {
                    visual.chartSpec = structuredClone(operation.chartSpec);
                    delete visual.chart;
                }
                if (operation.fieldMappings?.[id]) Object.assign(visual, remapChartFields(visual, operation.fieldMappings[id]));
                delete visual.chartData;
                validateWorkingVisual(visual, result.evidence);
                validateReportReplacement(draft.state.content, visual, result.evidence);
            }
        } else {
            if (!['chart', 'table'].includes(operation.visual.type) || content.visuals.some(item => item.id === operation.visual.id))
                throw new DatabaseError('Invalid report block.', 400);
            const visual: WorkVisual = { ...operation.visual, evidenceId: result.evidence.artifactId };
            if (visual.type === 'chart' && !visual.chartSpec) throw new DatabaseError('Choose a chart configuration.', 400);
            validateWorkingVisual(visual, result.evidence);
            const blockIndex = state.canvas.blocks.findIndex(item => item.id === operation.anchorId);
            const anchor = blockIndex >= 0 ? outline[blockIndex + 1] : outline.find(item => item.id === operation.anchorId);
            if (!anchor) throw new DatabaseError('The insertion position changed. Select it again.', 409);
            const offset = operation.position === 'before' ? anchor.start : operation.position === 'after' ? anchor.end : anchor.sectionEnd;
            content.body = body.slice(0, offset) + '\n\n' + reportTagSource(visual) + '\n\n' + body.slice(offset);
            content.visuals.push(visual);
        }
    } else {
        const blocks = state.canvas.blocks;
        const index = blocks.findIndex(item => item.id === operation.blockId);
        const block = blocks[index];
        if (operation.type === 'rename') {
            const visual = content.visuals.find(item => item.id === block?.visualId);
            if (!visual || !operation.title.trim()) throw new DatabaseError('Choose a data block and a title.', 400);
            visual.title = operation.title.trim();
        } else if (operation.type === 'move') {
            const target = blocks.find(item => item.id === operation.anchorId);
            if (!block || !target) throw new DatabaseError('The target changed. Select it again.', 409);
            if (block.id === target.id) return state;
            blocks.splice(index, 1);
            blocks.splice(blocks.indexOf(target) + (operation.position === 'after' ? 1 : 0), 0, block);
            content.body = blocks.map(item => item.source).join('\n\n');
        } else if (operation.type === 'remove') {
            if (!block) throw new DatabaseError('The block is no longer present.', 409);
            blocks.splice(index, 1);
            content.body = blocks.map(item => item.source).join('\n\n');
            content.visuals = content.visuals.filter(item => item.id !== block.visualId);
        } else {
            const baseline = state.baseline?.content;
            const originalIndex = state.canvas.baselineBlocks.findIndex(item => item.id === operation.blockId);
            const original = state.canvas.baselineBlocks[originalIndex];
            if (index >= 0) blocks.splice(index, 1);
            if (original && baseline) {
                const after = state.canvas.baselineBlocks.slice(originalIndex + 1).find(item => blocks.some(current => current.id === item.id));
                blocks.splice(after ? blocks.findIndex(item => item.id === after.id) : blocks.length, 0, structuredClone(original));
                if (original.visualId) {
                    const restored = structuredClone(baseline.visuals.find(item => item.id === original.visualId)!);
                    const existing = content.visuals.findIndex(item => item.id === original.visualId);
                    if (existing >= 0) content.visuals[existing] = restored;
                    else
                        content.visuals.splice(
                            Math.min(
                                baseline.visuals.findIndex(item => item.id === original.visualId),
                                content.visuals.length,
                            ),
                            0,
                            restored,
                        );
                }
                for (const evidence of baseline.evidence)
                    if (!content.evidence.some(item => item.artifactId === evidence.artifactId)) content.evidence.push(structuredClone(evidence));
                for (const group of baseline.evidenceGroups ?? [])
                    if (!content.evidenceGroups?.some(item => item.id === group.id)) (content.evidenceGroups ??= []).push(structuredClone(group));
            } else if (block?.visualId) content.visuals = content.visuals.filter(item => item.id !== block.visualId);
            content.body = blocks.map(item => item.source).join('\n\n');
        }
        const liveGroups = new Set(reportEvidenceParagraphs(content.body ?? '').flatMap(item => (item.groupId ? [item.groupId] : [])));
        content.evidenceGroups = content.evidenceGroups?.filter(item => liveGroups.has(item.id));
    }
    state.content = materializeWorkingContent(state, draft.results, true);
    if (operation.type === 'remove' || operation.type === 'revert') Object.assign(state, reconcileReportSources(draft.state, state.content, draft.results));
    state.proseNeedsReview = true;
    const next = withReportCanvas(state);
    // Compare parsed blocks, not whitespace introduced by MDX splicing.
    if (
        canonicalValue(before.blocks.map(item => [item.id, item.source])) !== canonicalValue(next.canvas.blocks.map(item => [item.id, item.source])) ||
        canonicalValue(before.content.visuals) !== canonicalValue(next.content.visuals)
    )
        next.canvas.undo = before;
    return next;
}

export function reportDraftChanges(raw: ReportWorkingState) {
    const state = withReportCanvas(raw);
    const before = state.canvas.baselineBlocks;
    const after = state.canvas.blocks;
    const moved = movedCanvasBlocks(
        before.map(item => item.id),
        after.map(item => item.id),
    );
    return [...new Set([...before, ...after].map(item => item.id))].flatMap(id => {
        const oldBlock = before.find(item => item.id === id);
        const block = after.find(item => item.id === id);
        const original = state.baseline?.content.visuals.find(item => item.id === oldBlock?.visualId);
        const current = state.content.visuals.find(item => item.id === block?.visualId);
        const changedVisual = canonicalValue(original) !== canonicalValue(current);
        const renamedOnly = original && current && original.title !== current.title && canonicalValue({ ...original, title: current.title }) === canonicalValue(current);
        const type = !oldBlock
            ? ('insert' as const)
            : !block
              ? ('remove' as const)
              : changedVisual
                ? renamedOnly
                    ? ('rename' as const)
                    : ('replace' as const)
                : moved.has(id)
                  ? ('move' as const)
                  : undefined;
        return type ? [{ id, title: (current ?? original)?.title ?? (block ?? oldBlock)!.title, type }] : [];
    });
}

import type { ReportSqlPreview, ReportSqlSelection, ReportUpdateContext, ReportUpdateItem, StoredReportUpdate } from '@dory/shared/types/report-updates';

export function sameReportSql(left: string | null | undefined, right: string | null | undefined) {
    return typeof left === 'string' && typeof right === 'string' && left.trim().replace(/;+$/, '').trimEnd() === right.trim().replace(/;+$/, '').trimEnd();
}

export function updateReady(item: ReportUpdateItem) {
    return !item.needsReview && item.results.length > 0 && item.executedSql === item.sql;
}

// Older drafts staged individual results. Recover their SQL and require a fresh full-tab run.
export function recoverTabUpdates(stored: StoredReportUpdate[], bindings: ReportUpdateContext['bindings']) {
    const tabs = new Map<string, ReportUpdateItem>();
    for (const item of stored) {
        // The active draft comes first, followed by older drafts in descending order.
        if (tabs.has(item.tabId)) continue;
        if ('results' in item) {
            tabs.set(item.tabId, item);
            continue;
        }
        const source = bindings[item.originalArtifactId ?? ''];
        if (item.sql === source?.sql || !item.sql.trim()) continue;
        tabs.set(item.tabId, {
            id: item.id,
            tabId: item.tabId,
            sourceTabId: source?.tabId ?? item.tabId,
            sourceArtifactId: item.originalArtifactId,
            title: item.title,
            originalSql: source?.sql ?? null,
            sql: item.sql,
            results: [],
        });
    }
    return [...tabs.values()];
}

export type ReportUpdateCache = { draftId?: string; revision: number; reportRevision: number; items: StoredReportUpdate[] };

/** A superseded cache is a source of copyable SQL, never a replacement for the server queue. */
export function recoverLocalTabUpdates(initial: ReportUpdateContext, local: ReportUpdateCache) {
    const items = recoverTabUpdates(local.items, initial.bindings);
    if (initial.draftId && initial.draftId === local.draftId && initial.draftRevision === local.revision && initial.document.revision === local.reportRevision) {
        return { pending: items, conflicts: [] };
    }
    const saved = new Map(initial.items.map(item => [item.tabId, item.sql]));
    const conflicts = items.filter(item => saved.get(item.tabId) !== item.sql);
    return { pending: undefined, conflicts };
}

/** Prefer an exact statement match across reordered batches. A split tab can have
 * several snapshots for the same result position. Never infer a unique one then. */
export function reportUpdateSources(item: ReportUpdateItem, bindings: ReportUpdateContext['bindings']) {
    const sources = Object.entries(bindings).filter(([, source]) => source.tabId === item.sourceTabId);
    return item.results.map(result => {
        const candidates = sources.filter(([, source]) => source.connectionId === result.connectionId && source.database === result.database);
        if (item.sourceArtifactId && item.results.length === 1) return { result, sources: candidates.filter(([id]) => id === item.sourceArtifactId) };
        const matching = candidates.filter(([, source]) => sameReportSql(source.sql, result.sql));
        const positional = candidates.filter(([, source]) => source.setIndex === result.setIndex && !item.results.some(other => sameReportSql(source.sql, other.sql)));
        const linked = matching.length ? matching : positional;
        const origin = linked.find(([id]) => id === item.sourceArtifactId);
        return { result, sources: origin ? [origin] : linked };
    });
}

export function defaultSqlSelections(previews: ReportSqlPreview[]): ReportSqlSelection[] {
    return previews.map(({ sourceArtifactId, resultSetId, targets, ambiguous }) => ({
        sourceArtifactId,
        resultSetId,
        visualIds: ambiguous ? [] : targets.map(target => target.id),
    }));
}

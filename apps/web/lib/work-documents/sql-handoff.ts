import type { ReportResultPointer, ReportUpdateItem } from '@dory/shared/types/report-updates';
import { sameReportSql } from './report-updates';

// Neither selection offsets nor the focused tab identify an original after a batch is reordered.
export function reportHandoffChoices(item: ReportUpdateItem, bindings: Record<string, ReportResultPointer>, selections: Record<string, string> = {}) {
    const execution = item.executedSql;
    if (item.needsReview || !execution?.trim() || !item.sql.includes(execution) || !item.originalSql?.trim()) return [];
    return item.results.flatMap(result => {
        const candidates = Object.entries(bindings).filter(
            ([, source]) => source.tabId === item.sourceTabId && source.connectionId === result.connectionId && source.database === result.database,
        );
        if (!candidates.length || candidates.some(([, source]) => sameReportSql(source.sql, result.sql))) return [];
        const sourceArtifactId = candidates.length === 1 ? candidates[0][0] : candidates.find(([id]) => id === selections[result.resultSetId])?.[0];
        return [{ candidates, sourceArtifactId, result, executedSql: execution }];
    });
}

export function reportHandoffOptions(item: ReportUpdateItem, bindings: Record<string, ReportResultPointer>) {
    return reportHandoffChoices(item, bindings).flatMap(({ sourceArtifactId, result, executedSql }) => (sourceArtifactId ? [{ sourceArtifactId, result, executedSql }] : []));
}

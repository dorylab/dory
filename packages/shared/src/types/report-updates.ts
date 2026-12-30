import type { WorkDocumentView } from './work-document';
import type { WorkspaceChartSpec } from './workspace-chart';

export type ReportResultPointer = {
    tabId: string;
    sessionId: string;
    setIndex: number;
    resultSetId: string;
    sql: string;
    rowCount: number;
    connectionId: string;
    database: string | null;
};

export type LegacyReportUpdateItem = {
    id: string;
    tabId: string;
    setIndex: number;
    title: string;
    sql: string;
    originalArtifactId?: string;
    result?: ReportResultPointer;
    // Full editor text at execution time; result.sql is the individual statement.
    executedSql?: string;
    chart?: WorkspaceChartSpec;
    insertSection?: string;
    selected: boolean;
    needsReview?: boolean;
    locations: string[];
    eligibleLocations?: string[];
};

export type ReportUpdateItem = {
    id: string;
    tabId: string;
    sourceTabId: string;
    /** The originating snapshot, even when several reports/results came from the same SQL tab. */
    sourceArtifactId?: string;
    title: string;
    originalSql: string | null;
    sql: string;
    executedSql?: string;
    results: ReportResultPointer[];
    needsReview?: boolean;
};

export type ReportSqlTarget = {
    id: string;
    title: string;
    occurrences: number;
    missing: string[];
    dependencies: string[];
    blocked?: string;
};
export type ReportSqlPreview = {
    resultSetId: string;
    sourceArtifactId?: string;
    title: string;
    rowCount: number;
    columns: string[];
    added: string[];
    removed: string[];
    targets: ReportSqlTarget[];
    review: string[];
    ambiguous: boolean;
};
export type ReportSqlSelection = {
    resultSetId: string;
    sourceArtifactId?: string;
    visualIds: string[];
    fieldMappings?: Record<string, Record<string, string>>;
    insert?: boolean;
};
export type ReportSqlSuggestion = { blockId: string; before: string; text: string; artifactIds: string[] };
export type ReportSqlUpdateReceipt = { requestId: string; fingerprint: string; draftRevision: number };
export type ReportSqlUpdateResponse = {
    revision: number;
    draftRevision: number;
    previews?: ReportSqlPreview[];
    suggestions?: ReportSqlSuggestion[];
    unavailable?: string[];
    unchanged?: boolean;
    reason?: string;
};

export type StoredReportUpdate = ReportUpdateItem | LegacyReportUpdateItem;

export function reportUpdateResults(item: StoredReportUpdate) {
    return 'results' in item ? item.results : item.result ? [item.result] : [];
}

export type ReportUpdateContext = {
    document: Pick<WorkDocumentView, 'id' | 'title' | 'revision' | 'version' | 'content'>;
    latestRevision: number;
    baseRevision: number;
    draftRevision: number;
    draftId?: string;
    userId: string;
    bindings: Record<string, ReportResultPointer>;
    items: ReportUpdateItem[];
};

export const reportWorkspaceRunId = (documentId: string) => 'report_' + documentId;

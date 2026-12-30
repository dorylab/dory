import { projectDashboardVisual } from '@/lib/work-documents/report-dashboard';
import { DatabaseError } from '@dory/shared/errors/DatabaseError';
import type { WorkDocumentView } from '@dory/shared/types/work-document';

import type { ReportTarget } from '@/lib/chat-context/report-target';
import { selectReportEvidence } from '@/lib/work-documents/workspace-evidence';

/** Resolve only saved fields and rows. A visual label supplied by a client is never authoritative. */
export function reportVisualContext(document: Pick<WorkDocumentView, 'id' | 'chatId' | 'revision' | 'content'>, reference: ReportTarget, userId: string, canReadSql: boolean) {
    if (!reference.visualMode && !reference.visualId) return undefined;
    if (!reference.visualMode || !reference.revision || (!reference.visualId && reference.visualMode === 'edit')) {
        throw new DatabaseError('Choose a report version and a visual to edit.', 400);
    }
    if (document.id !== reference.id || document.revision !== reference.revision) {
        throw new DatabaseError('Report changed. Select the target again.', 409);
    }
    if (!reference.visualId) return undefined;
    const visual = document.content.visuals.find(item => item.id === reference.visualId);
    if (!visual) throw new DatabaseError('Report visual no longer exists. Select the target again.', 409);
    const selection = reference.selection;
    const placement = document.content.layouts?.dashboard?.find(
        item => item.id === selection?.placementId && /^v_\d+_/.test(item.id) && item.id.replace(/^v_\d+_/, '') === visual.id,
    );
    const sourceId = placement?.binding?.sourceVisualId ?? visual.id;
    const source = document.content.visuals.find(item => item.id === sourceId);
    if (!source) throw new DatabaseError('Report source changed. Select the visual again.', 409);
    const evidence = selectReportEvidence(
        document,
        {
            documentId: document.id,
            revision: document.revision,
            componentId: source.id,
            artifactId: source.evidenceId,
            snapshotId: document.content.embeds?.[source.id]?.snapshotId,
        },
        userId,
    );
    const filters = selection?.filters ?? [];
    if (filters.some(item => !evidence.columns.includes(item.column))) throw new DatabaseError('Report filter changed. Select the visual again.', 409);
    // The UI has already mapped filter IDs to the source columns. Recompute values from the saved rows.
    const filtered = projectDashboardVisual(
        visual,
        evidence,
        { metric: placement?.binding?.metric },
        filters.map(({ column }) => ({ id: column, label: column, column, kind: 'category' })),
        filters,
    );
    const available = filtered.status === 'filtered' || filtered.status === 'original';
    const visibleRows = available ? filtered.source.rows : [];
    const metric = available ? filtered.visual.metric : undefined;
    const point = selection?.point;
    const selectedRows = point
        ? visibleRows.filter(
              row =>
                  Object.hasOwn(row, point.column) &&
                  (Object.is(row[point.column], point.value) || (typeof point.value === 'string' && row[point.column] !== null && String(row[point.column]) === point.value)),
          )
        : [];
    if (point && (!evidence.columns.includes(point.column) || (!selectedRows.length && available && !evidence.truncated && !visual.chartSpec)))
        throw new DatabaseError('Report point changed. Select the visual again.', 409);
    return {
        id: visual.id,
        ...(selection
            ? {
                  filters,
                  filterStatus: filtered.status,
                  pageId: document.content.layouts?.dashboardPages?.find(page => page.id === selection.pageId)?.id,
                  selectedPoint: selectedRows.length ? point : undefined,
                  selectedPointUnavailable: Boolean(point && !selectedRows.length),
                  selectedRows: selectedRows.length ? JSON.stringify(selectedRows.slice(0, 10)).slice(0, 4000) : undefined,
              }
            : {}),
        title: visual.title,
        type: visual.type,
        metric,
        metricValues: metric
            ? [metric, ...(metric.items ?? []), ...(metric.comparison ? [metric.comparison] : [])].map(({ column, rowIndex }) => ({
                  column,
                  rowIndex,
                  value: visibleRows[rowIndex]?.[column],
              }))
            : undefined,
        chart: visual.chart,
        chartSpec: visual.chartSpec,
        evidenceId: source.evidenceId,
        snapshotId: evidence.snapshotId,
        capturedAt: evidence.capturedAt,
        columns: filtered.source.columns,
        sql: canReadSql ? evidence.sql?.slice(0, 6000) : undefined,
        rowCount: available ? filtered.source.rowCount : null,
        preview: JSON.stringify(visibleRows.slice(0, 20)).slice(0, 8000),
        previewOnly: true,
    };
}

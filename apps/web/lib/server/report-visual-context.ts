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
    const evidence = selectReportEvidence(
        document,
        {
            documentId: document.id,
            revision: document.revision,
            componentId: visual.id,
            artifactId: visual.evidenceId,
            snapshotId: document.content.embeds?.[visual.id]?.snapshotId,
        },
        userId,
    );
    return {
        id: visual.id,
        title: visual.title,
        type: visual.type,
        metric: visual.metric,
        metricValues: visual.metric
            ? [visual.metric, ...(visual.metric.items ?? []), ...(visual.metric.comparison ? [visual.metric.comparison] : [])].map(({ column, rowIndex }) => ({
                  column,
                  rowIndex,
                  value: evidence.rows[rowIndex]?.[column],
              }))
            : undefined,
        chart: visual.chart,
        chartSpec: visual.chartSpec,
        evidenceId: visual.evidenceId,
        snapshotId: evidence.snapshotId,
        capturedAt: evidence.capturedAt,
        columns: evidence.columns,
        sql: canReadSql ? evidence.sql?.slice(0, 6000) : undefined,
        rowCount: evidence.rowCount,
        preview: JSON.stringify(evidence.rows.slice(0, 20)).slice(0, 8000),
        previewOnly: true,
    };
}

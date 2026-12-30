'use client';

import { useMemo } from 'react';
import type { WorkEvidence, WorkVisual } from '@dory/shared/types/work-document';
import { useQuery } from '@tanstack/react-query';

import { executeActionClient } from '@/lib/actions/client';
import { ChartResultCard } from '@/components/@dory/ui/ai/charts-result';
import { SqlResultChartPane } from '@/components/sql-workspace/sql-result-view';
import { useWorkspaceChartSource } from '@/components/sql-workspace/workspace-result';
import { useOrganizationId } from '@/app/(app)/[organization]/components/organization-context';
import { useSnapshotSeries } from './report-snapshot-context';

export default function ReportChart({ placementId, visual, evidence, onPointSelect }: { placementId?: string; visual: WorkVisual; evidence: WorkEvidence; onPointSelect?: (value: string) => void }) {
    const visibility = useSnapshotSeries(placementId);
    if (visual.chartSpec) return <WorkspaceReportChart visual={visual} evidence={evidence} />;
    const chart = visual.chart!;
    const series = chart.yKeys ?? [{ key: chart.yKey!, label: chart.yKey! }];
    const separate = series.length > 1 && chart.seriesLayout !== 'combined';
    const panels = separate ? series.map(item => [item]) : [series];
    return (
        <div className="space-y-3" data-report-shared-title={separate ? undefined : true}>
            {panels.map(items => (
                <ChartResultCard
                    key={separate ? `series:${items[0].key}` : 'combined'}
                    variant="bare"
                    onPointSelect={onPointSelect}
                    seriesVisibility={visibility && { isHidden: index => visibility.hidden.includes(items[index].key), toggle: index => visibility.toggle(items[index].key) }}
                    result={{
                        type: 'chart',
                        chartType: chart.type,
                        title: separate ? (items[0].label ?? items[0].key) : visual.title,
                        data: evidence.rows,
                        xKey: chart.xKey,
                        categoryKey: chart.xKey,
                        valueKey: items[0].key,
                        yKeys: items,
                        options: chart.options,
                        source: {
                            artifactId: evidence.artifactId,
                            sql: evidence.sql ?? undefined,
                            database: evidence.sourceDatabaseName ?? undefined,
                            rowCount: evidence.rowCount ?? undefined,
                            truncated: evidence.truncated,
                            columns: evidence.columns,
                        },
                    }}
                />
            ))}
        </div>
    );
}

function WorkspaceReportChart({ visual, evidence }: { visual: WorkVisual; evidence: WorkEvidence }) {
    const organizationId = useOrganizationId();
    const artifact = useQuery({
        queryKey: ['report-chart-source', organizationId, evidence.artifactId],
        enabled: !visual.chartData,
        queryFn: ({ signal }) => executeActionClient<{ sourceResultSetId: string | null }>('artifact.get', { artifactId: evidence.artifactId }, { organizationId, signal }),
        retry: false,
    });
    const liveSource = useWorkspaceChartSource(artifact.data?.sourceResultSetId ?? undefined, visual.chartSpec);
    const source = useMemo(
        () => (visual.chartData ? { cacheKey: JSON.stringify([visual.chartSpec, visual.chartData]), readChart: async () => visual.chartData! } : liveSource),
        [visual.chartData, visual.chartSpec, liveSource],
    );
    const rows = useMemo(() => evidence.rows.map(rowData => ({ rowData })), [evidence.rows]);
    if (artifact.error) return <p role="alert">{artifact.error.message}</p>;
    if (!source) return <div role="status" className="h-64 animate-pulse rounded bg-muted" />;
    return (
        <div className="flex h-96 flex-col">
            <SqlResultChartPane
                visible
                rows={rows}
                columnsRaw={evidence.columnTypes ?? evidence.columns.map(name => ({ name }))}
                initialState={visual.chartSpec}
                remoteSource={source}
                presentationOnly
                stateSyncEnabled={false}
            />
        </div>
    );
}

'use client';

import type { WorkspaceChartSpec } from '@dory/shared/types/workspace-chart';
import { BarChart3 } from 'lucide-react';

export type ChartType = WorkspaceChartSpec['chartType'];
export type ChartRow = { rowData: Record<string, unknown> };

export type ChartSeries = {
    key: string;
    label: string;
};

export type AggregatedChartData = {
    data: Array<Record<string, unknown>>;
    series: ChartSeries[];
    bucketHint?: string | null;
};

export type ChartState = Omit<WorkspaceChartSpec, 'version' | 'filters' | 'search'>;

export const NONE_VALUE = '__none__';
export const ALL_SERIES_KEY = '__value__';
export { CHART_COLOR_PRESETS } from '@dory/shared/types/workspace-chart';

export function ChartEmptyState({ message }: { message: string }) {
    return (
        <div className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
            <BarChart3 className="h-5 w-5" />
            <div>{message}</div>
        </div>
    );
}

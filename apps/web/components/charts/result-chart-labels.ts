import type { ResultAutoChartMetricOption, getAutoChartEmptyReason } from '@dory/analysis/core/result-chart-profile';

type ChartTranslator = (key: string, values?: Record<string, string | number>) => string;

export function localizeChartMetric(metric: ResultAutoChartMetricOption, t: ChartTranslator) {
    const aggregation = metric.kind === 'count' ? t('Count') : t(`Aggregations.${metric.kind}`);
    const label = metric.column === undefined ? aggregation : t('MetricWithColumn', { aggregation, column: metric.column });
    return { ...metric, aggregation, label };
}

export type LocalizedChartMetric = ReturnType<typeof localizeChartMetric>;

const emptyMessageKeys = {
    'No columns available for charting.': 'NoColumns',
    'Choose chart dimensions to preview.': 'ChooseDimensions',
    'No chartable values for the current selection.': 'NoChartableValues',
} satisfies Record<NonNullable<ReturnType<typeof getAutoChartEmptyReason>>, string>;

export function chartEmptyMessage(reason: ReturnType<typeof getAutoChartEmptyReason>, t: ChartTranslator) {
    return reason && t(emptyMessageKeys[reason]);
}

// Plot hints are also returned by remote result sets and retained in saved charts.
const bucketHints: Record<string, string> = {
    'Auto-bucketed into up to 20 ranges': 'BucketRanges',
    'Limited to first 1,000 points': 'FirstPoints',
    'Limited to top 500 groups': 'TopGroups',
    'Limited to top 500 grouped points': 'TopGroupedPoints',
};

export function chartBucketHint(hint: string | null | undefined, t: ChartTranslator) {
    if (!hint) return t('BucketDisabled');
    const groups = /^Auto-bucketed to (\d+) groups$/.exec(hint);
    if (groups) return t('BucketGroups', { count: Number(groups[1]) });
    return Object.hasOwn(bucketHints, hint) ? t(bucketHints[hint]) : hint;
}

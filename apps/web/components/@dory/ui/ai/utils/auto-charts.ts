import { buildResultAutoChartProfile, toChartResultPart } from '@dory/analysis/core/result-chart-profile';
import { getClientLocale } from '@dory/i18n/client';
import { translate } from '@dory/i18n/translate';

import { ChartResultPart } from '../charts-result';
import { SqlResultPart } from '../sql-result/type';

type AutoChartOptions = {
    title?: string;
    description?: string;
};

export function buildAutoChartFromSql(sqlResult: SqlResultPart, options?: AutoChartOptions): ChartResultPart | null {
    const rows = Array.isArray(sqlResult.previewRows) ? sqlResult.previewRows : [];
    if (!rows.length || (sqlResult.plugin && sqlResult.truncated)) return null;

    const profile = buildResultAutoChartProfile({
        rows,
        columns: sqlResult.columns,
    });
    const result = toChartResultPart(profile, {
        title: options?.title ?? translate(getClientLocale(), 'DoryUI.SqlResult.AutoChart.Title'),
        description: options?.description ?? translate(getClientLocale(), 'DoryUI.SqlResult.AutoChart.Description'),
    });

    if (!result) return null;
    if (!sqlResult.plugin) {
        if (sqlResult.truncated && result.chartType === 'pie') return null;
        return { ...result, source: { artifactId: sqlResult.artifactId, rowCount: sqlResult.rowCount, truncated: sqlResult.truncated } };
    }
    if (result.chartType === 'pie' && sqlResult.plugin.source.scope === 'topK') return null;
    return { ...result, source: { artifactId: sqlResult.plugin.artifactId, pluginSource: sqlResult.plugin.source, rowCount: sqlResult.rowCount } };
}

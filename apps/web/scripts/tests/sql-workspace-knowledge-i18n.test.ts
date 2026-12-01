import assert from 'node:assert/strict';
import test from 'node:test';
import { translate } from '@dory/i18n/translate';
import { routing } from '@dory/i18n/routing';
import { localizeConnectorError } from '../../app/(app)/[organization]/knowledge/use-connector-error';
import { localizeChartMetric, chartBucketHint } from '../../components/charts/result-chart-labels';
import { copilotErrorMessage } from '../../lib/copilot/action/server/copilot-error-message';

for (const locale of routing.locales) {
    test(`SQL chart and connector messages in ${locale}`, () => {
        const chart = (key: string, values?: Record<string, string | number>) => translate(locale, `DoryUI.ChartResult.${key}`, values);
        const error = (key: string, values?: Record<string, string>) => translate(locale, `Knowledge.Connections.Errors.${key}`, values);
        const column = '商品{price}';
        const metric = { key: `sum:${column}`, label: `Sum(${column})`, kind: 'sum' as const, column };
        const localized = localizeChartMetric(metric, chart);
        assert.equal(localized.key, metric.key);
        assert.equal(localized.column, column);
        assert.ok(localized.label.includes(column) && localized.label.includes(chart('Aggregations.sum')));
        assert.equal(chartBucketHint('Auto-bucketed to 2 groups', chart), chart('BucketGroups', { count: 2 }));

        assert.equal(localizeConnectorError('A selected GitHub item is unavailable. Reopen the picker.', error), error('GitHubReopen'));
        assert.equal(localizeConnectorError('Google Drive request failed (403). Check access to the selected folder.', error), error('DriveHttp', { status: '403' }));
        const path = 'docs/四半期\n{売上}.md';
        assert.equal(localizeConnectorError(`${path} exceeds the 10 MB knowledge-source limit.`, error), error('FileSizeLimit', { path }));
        assert.equal(localizeConnectorError(`GitHub returned an unsupported encoding for ${path}.`, error), error('GitHubEncoding', { path }));
        const diagnostic = 'provider: invalid grant (request 17)';
        assert.equal(localizeConnectorError(diagnostic, error), diagnostic);
        assert.equal(copilotErrorMessage(new Error(diagnostic), locale), diagnostic);
        assert.equal(copilotErrorMessage(new Error(' '), locale), translate(locale, 'ErrorCodes.Unknown'));
    });
}

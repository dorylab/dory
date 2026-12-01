import assert from 'node:assert/strict';
import test from 'node:test';

import { buildResultAutoChartProfile } from '@dory/analysis/core/result-chart-profile';

test('auto-buckets dense time columns', () => {
    const rows = Array.from({ length: 72 }, (_, index) => ({
        created_at: new Date(Date.UTC(2026, 0, 1, index, 0, 0)).toISOString(),
        value: index + 1,
    }));

    const profile = buildResultAutoChartProfile({
        rows,
        columns: [
            { name: 'created_at', normalizedType: 'datetime', semanticRole: 'time' },
            { name: 'value', normalizedType: 'number', semanticRole: 'measure' },
        ],
    });

    assert.equal(profile.chartState.chartType, 'line');
    assert.match(profile.aggregated.bucketHint ?? '', /^Auto-bucketed to \d+ groups$/);
    assert.ok(profile.aggregated.data.length <= 30);
});

test('auto-buckets dense numeric columns into bins', () => {
    const rows = Array.from({ length: 80 }, (_, index) => ({
        amount: index,
    }));

    const profile = buildResultAutoChartProfile({
        rows,
        columns: [{ name: 'amount', normalizedType: 'number', semanticRole: 'measure' }],
    });

    assert.equal(profile.chartState.chartType, 'histogram');
    assert.equal(profile.aggregated.bucketHint, 'Auto-bucketed to 20 groups');
    assert.equal(profile.aggregated.data.length, 20);
});

test('keeps top category buckets and groups the long tail', () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({
        segment: `segment_${index}`,
        total: 100 - index,
    }));

    const profile = buildResultAutoChartProfile({
        rows,
        columns: [
            { name: 'segment', normalizedType: 'string', semanticRole: 'dimension' },
            { name: 'total', normalizedType: 'number', semanticRole: 'measure' },
        ],
    });

    assert.equal(profile.chartState.chartType, 'bar');
    assert.equal(profile.aggregated.bucketHint, 'Auto-bucketed to 21 groups');
    assert.equal(profile.aggregated.data.length, 21);
    assert.ok(profile.aggregated.data.some(row => row.xLabel === 'Others'));
});

test('recommends expected chart states from column profile', () => {
    const timeProfile = buildResultAutoChartProfile({
        rows: [
            { created_at: '2026-01-01', total: 10 },
            { created_at: '2026-01-02', total: 12 },
        ],
        columns: [
            { name: 'created_at', normalizedType: 'date', semanticRole: 'time' },
            { name: 'total', normalizedType: 'number', semanticRole: 'measure' },
        ],
    });
    assert.equal(timeProfile.chartState.chartType, 'line');

    const dimensionProfile = buildResultAutoChartProfile({
        rows: [
            { status: 'paid', total: 10 },
            { status: 'trial', total: 3 },
        ],
        columns: [
            { name: 'status', normalizedType: 'string', semanticRole: 'dimension' },
            { name: 'total', normalizedType: 'number', semanticRole: 'measure' },
        ],
    });
    assert.equal(dimensionProfile.chartState.chartType, 'bar');

    const measureProfile = buildResultAutoChartProfile({
        rows: [{ amount: 1 }, { amount: 2 }],
        columns: [{ name: 'amount', normalizedType: 'number', semanticRole: 'measure' }],
    });
    assert.equal(measureProfile.chartState.chartType, 'histogram');
});

test('falls back when explicit overrides reference missing columns', () => {
    const profile = buildResultAutoChartProfile({
        rows: [
            { status: 'paid', total: 10 },
            { status: 'trial', total: 3 },
        ],
        columns: [
            { name: 'status', normalizedType: 'string', semanticRole: 'dimension' },
            { name: 'total', normalizedType: 'number', semanticRole: 'measure' },
        ],
        overrides: {
            xKey: 'missing_dimension',
            yKey: 'sum:missing_metric',
        },
    });

    assert.equal(profile.chartState.xKey, 'status');
    assert.equal(profile.chartState.yKey, 'sum:total');
});

test('maps raw yKey overrides to canonical metric keys', () => {
    const profile = buildResultAutoChartProfile({
        rows: [
            { status: 'paid', total: 10 },
            { status: 'paid', total: 3 },
        ],
        columns: [
            { name: 'status', normalizedType: 'string', semanticRole: 'dimension' },
            { name: 'total', normalizedType: 'number', semanticRole: 'measure' },
        ],
        overrides: {
            xKey: 'status',
            yKeys: [{ key: 'total' }],
        },
    });

    assert.equal(profile.chartState.yKey, 'sum:total');
    assert.equal(profile.aggregated.data[0]?.__value__, 13);
});

test('log trends average durations, exclude identifiers, and fall back to counts', () => {
    const rows = [
        { id: 1, timestamp: '2026-03-01', duration_ms: 10 },
        { id: 2, timestamp: '2026-03-01', duration_ms: 20 },
    ];
    const profile = buildResultAutoChartProfile({ rows, stats: { summary: { recommendedChart: 'line', primaryTimeColumn: 'timestamp', primaryMeasureColumns: ['id'] } } });
    assert.deepEqual(profile.chartState, { chartType: 'line', xKey: 'timestamp', yKey: 'avg:duration_ms', groupKey: '__none__' });
    assert.equal(profile.aggregated.data[0].__value__, 15);
    assert.equal(buildResultAutoChartProfile({ rows: rows.map(({ id, timestamp }) => ({ id, timestamp })) }).chartState.yKey, 'count');
    assert.deepEqual(buildResultAutoChartProfile({ rows: [] }).aggregated.data, []);
});

test('preview time buckets cover both ends of a multi-year result', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ timestamp: new Date(Date.UTC(2010, i)).toISOString() }));
    const { aggregated } = buildResultAutoChartProfile({ rows });
    assert.ok(aggregated.data.length <= 30);
    assert.equal(
        aggregated.data.reduce((sum, row) => sum + Number(row.__value__), 0),
        rows.length,
    );
    const lastRange = aggregated.data.at(-1)?.__xFilter as { from: string; to: string };
    assert.ok(lastRange.from <= rows.at(-1)!.timestamp && lastRange.to > rows.at(-1)!.timestamp);
});

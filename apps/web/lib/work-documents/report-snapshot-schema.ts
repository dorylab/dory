import { routing } from '@dory/i18n/routing';
import { CHART_TYPES } from '@dory/shared/types/chat-chart';
import type { ReportShareSnapshotV1, ReportSnapshotSelection } from '@dory/shared/types/report-snapshot';
import { z } from 'zod';

import { chartOptionsSchema } from '@/lib/charts/schema';
import { selectedFilterSchema } from './report-dashboard';

const ids = z.array(z.string().min(1).max(256)).refine(values => values.length === new Set(values).size);
const column = z.string().min(1).max(1_024);
// Category options are matched literally in the reader. Trimming would select different rows.
const exactFilter = selectedFilterSchema.safeExtend({ values: z.array(z.string().min(1).max(128)).max(100) });
const tableSelection = z.strictObject({
    id: z.string().min(1).max(256),
    search: z.string().max(2_000),
    sorting: z.array(z.strictObject({ id: column, desc: z.boolean() })).max(256),
    hidden: z.array(column).max(256),
});

export const snapshotSelectionSchema = z.strictObject({
    itemIds: ids.min(1).max(50).optional(),
    batch: z.iso.datetime().optional(),
    presentationPageId: z
        .string()
        .regex(/^[A-Za-z0-9_-]{1,100}$/)
        .optional(),
    filters: z.array(exactFilter).max(20).optional(),
    tables: z.array(tableSelection).max(100).optional(),
    charts: z
        .array(z.strictObject({ id: z.string().min(1).max(256), hidden: z.array(column).max(40) }))
        .max(100)
        .optional(),
    unavailableIds: ids.max(500).optional(),
}) satisfies z.ZodType<ReportSnapshotSelection>;

const label = z.string().max(1_024);
const cell = z.string().max(200_000);
const position = {
    page: z.int().min(1).max(500),
    width: z.int().min(3).max(12),
    rowStart: z.boolean().optional(),
};
const block = z.discriminatedUnion('kind', [
    z.strictObject({
        ...position,
        kind: z.literal('text'),
        style: z.enum(['paragraph', 'heading', 'code', 'quote', 'divider']),
        text: cell,
    }),
    z.strictObject({
        ...position,
        kind: z.literal('metric'),
        title: label,
        items: z
            .array(z.strictObject({ label, value: label, comparison: label.optional() }))
            .min(1)
            .max(13),
    }),
    z
        .strictObject({
            ...position,
            kind: z.literal('table'),
            title: label,
            columns: z.array(label).min(1).max(256),
            rows: z.array(z.array(cell).max(256)).max(5_000),
        })
        .refine(table => table.rows.every(row => row.length === table.columns.length)),
    z
        .strictObject({
            ...position,
            kind: z.literal('chart'),
            title: label,
            chartType: z.enum(CHART_TYPES),
            presentation: z.enum(['combined', 'separate', 'workspace']),
            options: chartOptionsSchema.optional(),
            series: z.array(label).min(1).max(40),
            points: z
                .array(z.strictObject({ label, values: z.array(z.number().finite().nullable()).max(40) }))
                .min(1)
                .max(10_000),
        })
        .refine(
            chart =>
                (chart.presentation === 'workspace' || ['bar', 'line', 'area', 'pie'].includes(chart.chartType)) &&
                chart.points.length * chart.series.length <= 30_000 &&
                chart.points.every(point => point.values.length === chart.series.length) &&
                (chart.chartType !== 'pie' ||
                    (chart.series.length === 1 && chart.points.every(p => p.values[0] !== null && p.values[0] >= 0) && chart.points.some(p => (p.values[0] ?? 0) > 0))),
        ),
]);

/** Validate at the host even when the author has already previewed this snapshot locally. */
export const reportSnapshotSchema = z.strictObject({
    schemaVersion: z.literal(1),
    title: z.string().trim().min(1).max(160),
    version: z.int().positive(),
    layout: z.enum(['document', 'dashboard', 'slides']),
    locale: z.enum(routing.locales),
    blocks: z.array(block).min(1).max(50),
}) satisfies z.ZodType<ReportShareSnapshotV1>;

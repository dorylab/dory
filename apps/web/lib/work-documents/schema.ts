import { isPluginConnection } from '@getdory/app-protocol';
import { z } from 'zod';

import { dashboardPagesSchema, dashboardFiltersSchema, dashboardBindingSchema } from './report-dashboard';
import { reportSimulationSchema } from './report-simulation';
import { chartOptionsSchema, workspaceChartFields } from '@/lib/charts/schema';

export const databaseSelectionsSchema = z.record(z.string().min(1), z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]));

export const analysisScopeSchema = z
    .object({
        connectionIds: z.array(z.string().min(1)),
        connectionMode: z.enum(['auto', 'manual', 'none']).optional(),
        knowledgeMode: z.enum(['auto', 'manual', 'none']).optional(),
        knowledgeModelId: z.string().min(1).nullable().optional(),
        knowledgeModelIds: z.array(z.string().min(1)).optional(),
        databasesByConnection: databaseSelectionsSchema.optional(),
    })
    .refine(scope => scope.connectionMode !== 'none' || scope.connectionIds.length === 0, {
        message: 'Disabled data sources require an empty connection list.',
    })
    .refine(scope => scope.connectionMode === 'auto' || (scope.connectionIds.length <= 12 && (scope.connectionMode !== 'manual' || scope.connectionIds.length > 0)), {
        message: 'Select between 1 and 12 data sources in manual mode.',
    })
    .refine(scope => Object.keys(scope.databasesByConnection ?? {}).every(id => scope.connectionIds.includes(id)), {
        message: 'Database selections must belong to the selected data sources.',
        path: ['databasesByConnection'],
    })
    .refine(scope => !Object.keys(scope.databasesByConnection ?? {}).some(isPluginConnection), {
        message: 'Plugin data sources can only be selected as a whole connection.',
        path: ['databasesByConnection'],
    });
export const workspaceChartSpecSchema = z.object({
    version: z.literal(1),
    ...workspaceChartFields,
    xKey: z.string().min(1),
    yKey: z.string().min(1),
    filters: z
        .array(
            z.object({
                col: z.string(),
                kind: z.enum(['string', 'number', 'range']),
                op: z.enum(['contains', 'equals', 'startsWith', 'endsWith', 'empty', 'notEmpty', 'regex', 'eq', 'ne', 'gt', 'ge', 'lt', 'le', 'range']),
                value: z.string().optional(),
                valueTo: z.string().optional(),
                rangeValueType: z.enum(['number', 'date']).optional(),
                caseSensitive: z.boolean().optional(),
            }),
        )
        .max(100)
        .optional(),
    search: z.object({ text: z.string().max(1000), columns: z.array(z.string()).optional() }).optional(),
});
const chartAxes = {
    type: z.enum(['bar', 'line', 'area', 'pie']),
    xKey: z.string().min(1),
    options: chartOptionsSchema.optional(),
    seriesLayout: z.enum(['combined', 'separate']).optional(),
};
const workChartSchema = z.union([
    z.object({ ...chartAxes, yKey: z.string().min(1) }).strict(),
    z
        .object({
            ...chartAxes,
            yKeys: z
                .array(z.object({ key: z.string().min(1), label: z.string().max(300).optional() }).strict())
                .min(1)
                .max(10),
        })
        .strict(),
]);

export const workVisualSchema = z
    .object({
        id: z
            .string()
            .regex(/^[a-zA-Z0-9_-]+$/)
            .max(100),
        type: z.enum(['metric', 'chart', 'table']),
        title: z.string().max(300),
        evidenceId: z.string().min(1),
        simulation: reportSimulationSchema.optional(),
        chartSpec: workspaceChartSpecSchema.optional(),
        chartData: z
            .object({
                data: z.array(z.record(z.string(), z.unknown())).max(100000),
                series: z.array(z.object({ key: z.string(), label: z.string() })),
                bucketHint: z.string().nullable().optional(),
            })
            .optional(),
        chart: workChartSchema
            .optional()
            .describe(
                'Required for chart. Use xKey and either yKey for one metric or yKeys:[{key,label?}] for multiple metrics. Every key must be an exact evidence column. Multiple metrics render separately by default. Set seriesLayout:"combined" to share one chart and Y-axis. Omit for table.',
            ),
        allowSubset: z.boolean().optional(),
        metric: z
            .object({
                column: z.string(),
                rowIndex: z.number().int().min(0).max(499),
                format: z.enum(['number', 'percent', 'currency']).optional(),
                precision: z.number().int().min(0).max(12).optional(),
                currency: z
                    .string()
                    .regex(/^[A-Z]{3}$/)
                    .optional(),
                percentScale: z.enum(['ratio', 'whole']).optional(),
                unit: z.string().max(40).optional(),
                comparison: z.object({ column: z.string(), rowIndex: z.number().int().min(0).max(499) }).optional(),
                items: z
                    .array(z.object({ column: z.string(), rowIndex: z.number().int().min(0).max(499), label: z.string().max(160) }))
                    .max(12)
                    .optional(),
            })
            .strict()
            .optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
        if (value.chart && value.chartSpec) ctx.addIssue({ code: 'custom', message: 'Choose one chart configuration format.' });
        if (value.chartData && !value.chartSpec) ctx.addIssue({ code: 'custom', message: 'Chart projections require a workspace chart configuration.' });
        if (value.type !== 'chart' && (value.chart || value.chartSpec)) ctx.addIssue({ code: 'custom', message: 'Chart configuration is only allowed for charts.' });
        if (value.type !== 'metric' && value.metric) ctx.addIssue({ code: 'custom', message: 'Metric configuration is only allowed for metrics.' });
        if (value.type === 'chart' && !value.chart && !value.chartSpec) ctx.addIssue({ code: 'custom', message: 'Chart configuration is required.' });
        if (value.chart?.type === 'pie' && 'yKeys' in value.chart && value.chart.yKeys && value.chart.yKeys.length !== 1)
            ctx.addIssue({ code: 'custom', message: 'A pie chart requires exactly one numeric series.' });
        if (value.type === 'metric' && !value.metric) ctx.addIssue({ code: 'custom', message: 'Metric must reference an evidence cell.' });
    });
export const reportEvidenceGroupSchema = z
    .object({
        id: z
            .string()
            .regex(/^[a-zA-Z0-9_-]+$/)
            .max(100),
        references: z
            .array(
                z
                    .object({
                        artifactId: z.string().min(1),
                        explanation: z.string().trim().max(1000).optional(),
                    })
                    .strict(),
            )
            .min(1)
            .max(20),
    })
    .strict();
export const reportEvidenceGroupsSchema = z.array(reportEvidenceGroupSchema).max(100);
export const reviewedEvidenceGroupIdsSchema = z
    .array(
        z
            .string()
            .regex(/^[a-zA-Z0-9_-]+$/)
            .max(100),
    )
    .max(100);

const placementList = z
    .array(
        z
            .object({
                id: z
                    .string()
                    .regex(/^[a-zA-Z0-9_-]+$/)
                    .max(128),
                span: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
                columns: z.number().int().min(3).max(12).optional(),
                rowStart: z.boolean().optional(),
                hidden: z.boolean().optional(),
                breakBefore: z.boolean().optional(),
                binding: dashboardBindingSchema.optional(),
                pageId: z
                    .string()
                    .regex(/^[A-Za-z0-9_-]{1,100}$/)
                    .optional(),
                scenario: z
                    .object({ revenue: z.string().min(1).max(512), cost: z.string().min(1).max(512), costType: z.enum(['cost', 'profit']) })
                    .strict()
                    .optional(),
            })
            .strict(),
    )
    .max(2000)
    .refine(items => new Set(items.map(item => item.id)).size === items.length, 'Duplicate layout item.');
export const reportLayoutsSchema = z
    .object({
        version: z.literal(1),
        unified: z.literal(true).optional(),
        defaultLayout: z.enum(['document', 'dashboard', 'slides']),
        document: placementList.optional(),
        dashboard: placementList.optional(),
        dashboardPages: dashboardPagesSchema.optional(),
        dashboardFilters: dashboardFiltersSchema.optional(),
        textBlocks: z
            .array(z.object({ id: z.string().regex(/^prose_[a-zA-Z0-9_-]{1,122}$/), anchor: z.string().regex(/^prose_[a-zA-Z0-9_-]{1,122}$/) }).strict())
            .max(2000)
            .optional(),
        slides: placementList.optional(),
    })
    .strict()
    .refine(layouts => !layouts.unified || (layouts.defaultLayout === 'dashboard' && !layouts.document && !layouts.slides), 'Unified reports have a single placement list.');
const draftFields = z
    .object({
        title: z.string().trim().min(1).max(160),
        markdown: z.string().max(200000),
        format: z.literal('restricted-mdx').optional(),
        body: z.string().max(200000).optional(),
        visuals: z.array(workVisualSchema).max(100),
        evidenceGroups: reportEvidenceGroupsSchema.optional(),
        reviewedEvidenceGroupIds: reviewedEvidenceGroupIdsSchema.optional(),
        status: z.enum(['draft', 'ready']),
    })
    .strict();
const readyBody = (value: { status: string; markdown: string }) => value.status !== 'ready' || value.markdown.trim().length > 0;
const readyIssue = { message: 'A completed report must have a Markdown body.', path: ['markdown'] };
export const workAgentDraftSchema = draftFields.refine(readyBody, readyIssue);
export const workDraftSchema = draftFields.extend({ layouts: reportLayoutsSchema.optional() }).refine(readyBody, readyIssue);
export const workPatchSchema = z
    .object({
        title: z.string().trim().min(1).max(160).optional(),
        evidenceGroups: reportEvidenceGroupsSchema
            .optional()
            .describe(
                'Complete evidence group list for paragraph links [Evidence](dory://evidence-group/GROUP_ID). Each group contains id and references:[{artifactId,explanation?}]. Omit to preserve groups; removing the paragraph link removes its group.',
            ),
        format: z.literal('restricted-mdx').optional(),
        edits: z
            .array(z.object({ oldText: z.string().max(200000), newText: z.string().max(200000) }))
            .max(100)
            .default([])
            .describe(
                'Exact replacements in the editTarget field returned by readWorkReport. For adding sections, use edits:[] and appendText instead of matching a previous ending.',
            ),
        appendText: z
            .string()
            .max(200000)
            .optional()
            .describe('Append new prose after the existing body, without an oldText anchor. Uses the stored format and expectedRevision. Use embedVisualIds for charts.'),
        visuals: z
            .array(workVisualSchema)
            .max(100)
            .optional()
            .describe('Upsert only changed visual configurations by ID. Existing visuals are retained; remove their Markdown references to delete them.'),
        embedVisualIds: z
            .array(z.string().regex(/^[a-zA-Z0-9_-]+$/))
            .max(100)
            .optional()
            .describe('Append Markdown embeds for these visual IDs, only if not already embedded. Use with edits:[] and visuals to add charts without copying the report body.'),
        status: z.enum(['draft', 'ready']),
    })
    .strict();

export function applyMarkdownEdits(markdown: string, edits: z.infer<typeof workPatchSchema>['edits']): string {
    for (const [editIndex, { oldText, newText }] of edits.entries()) {
        if (!oldText) {
            if (markdown) throw new Error('An empty anchor is only allowed for an empty document. Read the latest report.');
            markdown = newText;
        } else {
            const index = markdown.indexOf(oldText);
            if (index < 0 || markdown.indexOf(oldText, index + 1) >= 0)
                throw new Error(
                    `Edit anchor must match exactly once. Edit ${editIndex + 1}: ${index < 0 ? 'anchor not found' : 'anchor matches multiple locations'}. Read the latest report and copy a unique anchor from its editTarget field. To add sections use edits:[] and appendText; to add charts use embedVisualIds.`,
                );
            markdown = markdown.slice(0, index) + newText + markdown.slice(index + oldText.length);
        }
    }
    return markdown;
}

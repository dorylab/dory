import { z } from 'zod';

const identifier = z
    .string()
    .min(1)
    .max(64)
    .refine(value => !value.includes('\0'));
const endpoint = z.object({ connectionId: z.string().min(1).max(200), database: identifier, table: identifier }).strict();
export const compareEndpoints = z.object({ source: endpoint, target: endpoint }).strict();
export const MAX_SCAN_ROWS = 10_000;
export const MAX_DETAILS = 100;
export const MAX_COLUMNS = 24;
export const dataCompareInput = compareEndpoints.extend({
    columns: z
        .array(identifier)
        .max(MAX_COLUMNS)
        .refine(columns => new Set(columns).size === columns.length),
    limit: z.number().int().min(1).max(MAX_SCAN_ROWS),
});

export const dataComparePlan = z.object({
    primaryKey: z.array(z.string()),
    columns: z.array(z.object({ name: z.string(), supported: z.boolean() })),
});

const cell = z.object({ value: z.string().nullable(), truncated: z.boolean() });
const count = z.number().int().nonnegative();
export const dataCompareResult = z.object({
    coverage: z.enum(['full', 'limited']),
    primaryKey: z.array(z.string()),
    excludedColumns: z.array(z.string()),
    scannedSource: count,
    scannedTarget: count,
    sourceOnly: count,
    targetOnly: count,
    changed: count,
    detailLimit: count,
    details: z.array(
        z.object({
            kind: z.enum(['sourceOnly', 'targetOnly', 'changed']),
            key: z.array(cell),
            fields: z.array(z.object({ name: z.string(), source: cell, target: cell })),
        }),
    ),
});

export type DataCompareEndpoint = z.infer<typeof endpoint>;
export type DataCompareInput = z.infer<typeof dataCompareInput>;
export type DataComparePlan = z.infer<typeof dataComparePlan>;
export type DataCompareResult = z.infer<typeof dataCompareResult>;

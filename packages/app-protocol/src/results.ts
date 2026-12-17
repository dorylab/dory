import { z } from 'zod';

// Only tabular values cross the iframe boundary. Destination and paths belong to the host.
const name = z
    .string()
    .min(1)
    .max(128)
    .refine(value => !!value.trim() && !/[\p{Cc}\p{Bidi_Control}]/u.test(value) && !['__proto__', 'constructor', 'prototype'].includes(value));
const cell = z.union([z.string(), z.number().finite(), z.boolean(), z.null()]);
export const resultSetSchema = z
    .strictObject({
        name,
        columns: z.array(name).min(1).max(512),
        rows: z.array(z.record(name, cell)).min(1).max(10000),
    })
    .refine(({ columns, rows }) => {
        const names = new Set(columns);
        return names.size === columns.length && rows.every(row => Object.keys(row).every(key => names.has(key)));
    });
export type ResultSet = z.infer<typeof resultSetSchema>;
export const resultType = z.enum(['string', 'int64', 'float64', 'boolean']);
export type ResultType = z.infer<typeof resultType>;
export const resultFileSchema = z
    .strictObject({
        result: resultSetSchema,
        format: z.enum(['csv', 'json', 'sqlite', 'duckdb']),
        table: name,
        fields: z.array(z.strictObject({ name, type: resultType })).max(512),
    })
    .refine(({ result, fields, format }) =>
        format === 'csv' || format === 'json'
            ? !fields.length
            : fields.length === result.columns.length && new Set(fields.map(field => field.name.toLowerCase())).size === fields.length,
    );
export type ResultFile = z.infer<typeof resultFileSchema>;

import { z } from 'zod';

export const connectionEngine = z.enum(['clickhouse', 'doris', 'duckdb', 'starrocks']);
export const connectionTarget = z.strictObject({
    drivers: z
        .array(connectionEngine)
        .min(1)
        .max(connectionEngine.options.length)
        .refine(items => new Set(items).size === items.length),
});
export const connectionPermission = z.enum(['schema.read', 'data.read', 'data.aggregate', 'views.manage', 'workspace.openSqlConsole']);
export type ConnectionPermission = z.infer<typeof connectionPermission>;
const identifier = z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\0]+$/);
const namespace = z.strictObject({ database: identifier, schema: identifier.optional() });
export const tableRef = namespace.extend({ table: identifier });
const optionalField = identifier.optional();
export const viewConfig = z.strictObject({
    source: tableRef,
    timeField: identifier,
    timeUnit: z.enum(['native', 's', 'ms', 'us', 'ns']),
    message: identifier,
    severity: optionalField,
    service: optionalField,
    host: optionalField,
    traceId: optionalField,
    spanId: optionalField,
    attributes: z.array(identifier).max(32).optional(),
    uniqueId: optionalField,
});
const fieldPath = z.array(identifier).min(1).max(16);
const scalar = z.union([z.string().max(8192), z.number(), z.boolean()]);
const filter = z
    .strictObject({
        field: fieldPath,
        op: z.enum(['eq', 'neq', 'contains', 'notContains', 'gt', 'gte', 'lt', 'lte', 'exists', 'notExists', 'in']),
        value: z.union([scalar, z.array(scalar).min(1).max(100)]).optional(),
    })
    .refine(({ op, value }) => (op === 'exists' || op === 'notExists' ? value === undefined : op === 'in' ? Array.isArray(value) : value !== undefined && !Array.isArray(value)));
const viewId = z.uuid();
const instant = z.int().min(-8640000000000000).max(8640000000000000);
const shape = {
    viewId,
    from: instant,
    to: instant,
    keyword: z.string().max(2048).optional(),
    filters: z.array(filter).max(64).optional(),
    columns: z.array(fieldPath).min(1).max(512).optional(),
    order: z.enum(['asc', 'desc']).optional(),
    limit: z.int().positive().max(200).optional(),
    cursor: z.string().min(1).max(8192).optional(),
    anchor: z.strictObject({ time: z.string().regex(/^-?\d{1,24}$/), id: z.string().max(2048).optional() }).optional(),
};
function validRange(q: { from: number; to: number }) {
    return q.from < q.to;
}
export const appQuery = z.strictObject(shape).refine(validRange);
export const appAggregate = z
    .discriminatedUnion('kind', [
        z.strictObject({ ...shape, kind: z.literal('histogram'), intervalMs: z.int().positive().optional() }),
        z.strictObject({ ...shape, kind: z.literal('top'), field: fieldPath }),
    ])
    .refine(validRange);
const identity = z.strictObject({ id: viewId, version: z.int().positive() });
const view = z.strictObject({ name: z.string().trim().min(1).max(120), config: viewConfig });
const update = view.extend(identity.shape);
export const viewStateSchema = z.record(z.string(), z.unknown()).refine(obj => new TextEncoder().encode(JSON.stringify(obj)).length <= 65536);
const stateKey = z.strictObject({ viewId: viewId.optional() });
const call = <M extends string, P extends z.ZodType>(method: M, params: P) => z.strictObject({ method: z.literal(method), params });
export const connectionCall = z.discriminatedUnion('method', [
    call('listDatabases', z.strictObject({})),
    call('listTables', namespace),
    call('describeTable', tableRef),
    call('preview', tableRef),
    call('query', appQuery),
    call('aggregate', appAggregate),
    call('explainQuery', appQuery),
    call('openSqlConsole', appQuery),
    call('listViews', z.strictObject({})),
    call('createView', view),
    call('updateView', update),
    call('removeView', identity),
    call('getViewState', stateKey),
    call('saveViewState', stateKey.extend({ state: viewStateSchema })),
]);
export type ConnectionCall = z.infer<typeof connectionCall>;
export type TableRef = z.infer<typeof tableRef>;
export type AppViewConfig = z.infer<typeof viewConfig>;
export type ConnectionAppView = z.infer<typeof update>;
export type FieldPath = z.infer<typeof fieldPath>;
export type AppFilter = z.infer<typeof filter>;
export type AppQuery = z.infer<typeof appQuery>;
export type AppAggregate = z.infer<typeof appAggregate>;
export type AppPage = { rows: Record<string, unknown>[]; nextCursor?: string; hasMore: boolean };
export type AppBuckets = { buckets: { time: number; level?: string; count: number }[]; intervalMs: number };
export type AppTop = { values: { value: string; count: number }[] };

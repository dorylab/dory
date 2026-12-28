import { z } from 'zod';
export const studioDriver = z.enum(['elasticsearch', 'mongodb', 'lancedb']);
export type StudioDriver = z.infer<typeof studioDriver>;
export function isStudio(app: { appId: string; driverId: string }) {
    return studioDriver.safeParse(app.driverId).success && app.appId === 'dory.' + app.driverId + '-studio';
}
export function supportsStudioWrites(work?: readonly { method: string }[]) {
    return ['insert', 'update', 'delete'].every(operation => work?.some(entry => entry.method === 'workWrite_' + operation));
}
export const studioSource = z.object({
    id: z.string().startsWith('app_').max(160),
    name: z.string().min(1),
    type: studioDriver,
    configVersion: z.int().positive(),
    version: z.string(),
    writable: z.boolean().default(false),
});
export type StudioSource = z.infer<typeof studioSource>;
const field = z.string().regex(/^(?!__proto__$|constructor$|prototype$|_rowid$)[a-zA-Z_@][a-zA-Z0-9_@-]{0,127}$/);
const scalar = z.union([z.string().max(4096), z.number().finite(), z.boolean()]);
const target = {
    connectionId: studioSource.shape.id,
    driver: studioDriver,
};
const table = z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,126}(?:\.[a-zA-Z0-9][a-zA-Z0-9_-]{0,126})*$/)
    .describe('Existing index, database.collection for MongoDB, or LanceDB table.');
const id = z.union([z.string().min(1).max(256), z.int()]).describe('Exact document _id or LanceDB numeric rowId string from the selected version.');
const elasticVersion = z.strictObject({ seqNo: z.int().nonnegative(), primaryTerm: z.int().positive() });
const mongoVersion = z.string().regex(/^[a-f0-9]{64}$/);
export const studioRead = z
    .strictObject({
        ...target,
        operation: z.enum(['list_tables', 'describe', 'query', 'get_document']),
        id: id.optional(),
        table: table.optional(),
        filter: z.record(field, scalar).optional().describe('Equality filters combined with AND. Use exact keyword fields in Elasticsearch.'),
        columns: z.array(field).min(1).max(8).optional(),
        limit: z.int().min(1).max(20).default(10),
    })
    .refine(v => (v.operation === 'list_tables' ? !v.table : !!v.table), 'Specify a table for describe, query or get_document.')
    .refine(
        v => (v.operation === 'get_document' ? v.driver !== 'lancedb' && v.id !== undefined : v.id === undefined),
        'Only get_document accepts an exact Elasticsearch or MongoDB id.',
    )
    .refine(v => v.operation === 'query' || (!v.filter && !v.columns), 'Only query accepts filters or projection.')
    .refine(v => Object.keys(v.filter ?? {}).length <= 8);
export type StudioRead = z.infer<typeof studioRead>;
const values = z
    .record(field, z.union([scalar, z.null(), z.array(z.number().finite()).min(1).max(4096)]))
    .refine(v => Object.keys(v).length > 0 && Object.keys(v).length <= 64 && !('_id' in v));
const change = {
    ...target,
    table,
    version: z
        .union([z.int().positive(), elasticVersion, mongoVersion])
        .optional()
        .describe('LanceDB table version, or version from get_document for Elasticsearch and MongoDB updates and deletes.'),
};
export const studioChange = z
    .discriminatedUnion('operation', [
        z.strictObject({ ...change, operation: z.literal('insert'), id: id.optional(), values }),
        z.strictObject({ ...change, operation: z.literal('update'), id, values }),
        z.strictObject({ ...change, operation: z.literal('delete'), id }),
    ])
    .refine(v => {
        if (v.driver === 'lancedb') return typeof v.version === 'number' && (v.operation === 'insert' ? v.id === undefined : typeof v.id === 'string' && /^\d{1,20}$/.test(v.id));
        if (v.id === undefined) return false;
        if (v.operation === 'insert' ? v.version !== undefined : !(v.driver === 'mongodb' ? mongoVersion : elasticVersion).safeParse(v.version).success) return false;
        if (v.driver === 'mongodb') return v.table.includes('.') && !v.table.split('.')[1].startsWith('system') && !['admin', 'local', 'config'].includes(v.table.split('.')[0]);
        return typeof v.id === 'string' && /^[A-Za-z0-9_-]+$/.test(v.id) && v.table === v.table.toLowerCase();
    }, 'Supply an exact ID and the version from get_document for document updates/deletes. LanceDB requires a table version and a rowId except on insert.');
export type StudioChange = z.infer<typeof studioChange>;

export function documentTarget(driver: 'elasticsearch' | 'mongodb', table: string, id: StudioChange['id']) {
    if (driver === 'elasticsearch') return { index: table, id };
    const [database, ...collection] = table.split('.');
    if (!collection.length) throw Error('INVALID_REQUEST');
    return { database, collection: collection.join('.'), id };
}

export function studioWriteCall(input: StudioChange) {
    const { driver, table, id, operation, version } = input;
    const target = driver === 'lancedb' ? { table, version, ...(id !== undefined && { rowId: id }) } : documentTarget(driver, table, id);
    const args =
        operation === 'insert'
            ? { ...target, [driver === 'lancedb' ? 'row' : 'document']: input.values }
            : { ...target, version, ...(operation === 'update' && { patch: input.values }) };
    return { method: 'invoke' as const, params: { method: 'workWrite_' + operation, args } };
}

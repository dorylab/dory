import { tableContinuationSchema, tableMetadata, tableResult, type DriverOperations } from '@getdory/app-protocol/driver';
import { z } from 'zod';

export const snapshot = z.strictObject({ version: z.int().positive(), januaryChange: z.int(), discount: z.boolean() });
const table = z.literal('orders');
const month = z.string().regex(/^2025-(0[1-9]|1[0-2])$/);
const status = z.enum(['valid', 'cancelled']);
const amount = { name: 'amount', type: 'INTEGER' };
const store = { name: 'store', type: 'TEXT' };
const fields = [{ name: 'id', type: 'TEXT' }, store, { name: 'month', type: 'TEXT' }, amount, { name: 'status', type: 'TEXT' }];
const labels = Array.from({ length: 12 }, (_, i) => '2025-' + String(i + 1).padStart(2, '0'));

// A deterministic 2,880-order data source for testing a newly installed driver.
export function orders(state: z.infer<typeof snapshot>): DriverOperations {
    const columns = state.discount ? [...fields, { name: 'discount_amount', type: 'INTEGER' }] : fields;
    const all = labels.flatMap((month) =>
        Array.from({ length: 120 }, (_, index) => {
            const store = 'shop-' + (index + 1);
            return status.options.map((status) => ({
                id: [month, store, status].join('-'),
                store,
                month,
                amount: 100 + (month === '2025-01' && !index && status === 'valid' ? state.januaryChange : 0),
                status,
                ...(state.discount && { discount_amount: 0 }),
            }));
        }).flat(),
    );
    return {
        listTables: () => ['orders'],
        describeTable(input) {
            table.parse(input.table);
            return columns;
        },
        scan(input) {
            table.parse(input.table);
            const { offset, limit, columns: selected } = input;
            if (selected?.some((name) => !columns.some((field) => field.name === name))) throw Error('INVALID_REQUEST');
            const rows = all
                .slice(offset, offset + limit)
                .map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !selected || selected.includes(key))));
            const nextOffset = offset + rows.length;
            return { rows, nextOffset, total: all.length, hasMore: nextOffset < all.length };
        },
        query(input) {
            table.parse(input.table);
            const filters = Object.entries(input.filter ?? {});
            if (filters.some(([key]) => !columns.some((field) => field.name === key))) throw Error('INVALID_REQUEST');
            const result = all.filter(
                (row) =>
                    (input.id === undefined || input.id === row.id) &&
                    filters.every(([key, value]) => Object.hasOwn(row, key) && Reflect.get(row, key) === value),
            );
            return {
                rows: result.slice(0, input.limit).map((values) => ({ id: values.id, values })),
                hasMore: result.length > input.limit,
            };
        },
        invoke({ method, args }) {
            const version = state.version;
            if (method === 'describeMetadata') {
                z.strictObject({ table }).parse(args);
                return tableMetadata({ columns, coverage: 'complete', origin: 'declared' });
            }
            if (method === 'monthly') {
                const where = z.strictObject({ table, status: status.optional() }).parse(args);
                const rows = labels.map((month) => ({
                    month,
                    amount: all.reduce(
                        (sum, row) => (row.month === month && (!where.status || where.status === row.status) ? sum + row.amount : sum),
                        0,
                    ),
                }));
                return tableResult({
                    columns: [{ name: 'month', type: 'TEXT' }, amount],
                    rows,
                    scope: 'complete',
                    version,
                    replayable: true,
                });
            }
            if (method === 'stores') {
                const where = z.strictObject({ table, month, doryPage: tableContinuationSchema.optional() }).parse(args);
                const cursor = (offset: number) => where.month + '/' + offset;
                const stores = all.filter((row) => row.month === where.month && row.status === 'valid');
                let offset = 0;
                if (where.doryPage) {
                    const { cursor: token, version: requested } = where.doryPage;
                    offset = Number(token.split('/')[1]);
                    if (requested !== version || !(offset > 0 && offset < stores.length) || offset % 50 !== 0 || token !== cursor(offset)) {
                        throw Error('CURSOR_EXPIRED');
                    }
                }
                const rows = stores.slice(offset, offset + 50).map(({ store, amount }) => ({ store, amount }));
                const next = offset + rows.length;
                return tableResult({
                    columns: [store, amount],
                    rows,
                    scope: 'partial',
                    version,
                    page: { offset, total: stores.length, rowKey: 'store', ...(next < stores.length && { nextCursor: cursor(next) }) },
                    replayable: true,
                });
            }
            if (method === 'search') {
                const { topK } = z.strictObject({ table, topK: z.int().positive() }).parse(args);
                const rows = all
                    .filter((row) => row.month === '2025-01' && row.status === 'valid')
                    .slice(0, Math.min(20, topK))
                    .map(({ store }, index) => ({ store, rank: index + 1 }));
                return tableResult({
                    columns: [store, { name: 'rank', type: 'INTEGER' }],
                    rows,
                    scope: 'topK',
                    topK,
                    approximate: false,
                    version,
                });
            }
            throw Error('INVALID_REQUEST');
        },
        close() {},
    };
}

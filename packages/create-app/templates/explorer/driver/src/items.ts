import type { DriverOperations } from '@getdory/app-protocol/driver';
import { z } from 'zod';

// The SDK validates protocol fields. These constraints belong to the example database.
const identifier = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const name = z.string().trim().min(1).max(100);
export const item = z.strictObject({ id: identifier, name });
export type Item = z.infer<typeof item>;
const filter = item.partial();
const column = item.keyof();
const tableName = z.literal('items');

// This tiny example fits in memory. Push filters, projection and pagination
// down to the database when replacing these operations with a real client.
export function items(store: {
    read(signal: AbortSignal): Promise<Item[]>;
    insert(row: Item, signal: AbortSignal): Promise<void>;
    close(): void | Promise<void>;
}): DriverOperations {
    return {
        listTables: () => ['items'],
        describeTable({ table }) {
            tableName.parse(table);
            return column.options.map((name) => ({ name, type: 'TEXT', nullable: false }));
        },
        async scan({ table, offset, limit, columns }, signal) {
            tableName.parse(table);
            const fields = columns ? column.array().parse(columns) : column.options;
            const all = await store.read(signal);
            const rows = all.slice(offset, offset + limit).map((row) => Object.fromEntries(fields.map((key) => [key, row[key]])));
            const nextOffset = offset + rows.length;
            return { rows, nextOffset, total: all.length, hasMore: nextOffset < all.length };
        },
        async query({ table, id, filter: input, limit }, signal) {
            tableName.parse(table);
            const where = filter.parse(id === undefined ? (input ?? {}) : { id });
            const matches = (await store.read(signal)).filter(
                (row) => (where.id === undefined || where.id === row.id) && (where.name === undefined || where.name === row.name),
            );
            return { rows: matches.slice(0, limit).map((values) => ({ id: values.id, values })), hasMore: matches.length > limit };
        },
        async insert({ table, id, values }, signal) {
            tableName.parse(table);
            if ('id' in values && values.id !== id) throw Error('INVALID_REQUEST');
            await store.insert(item.parse({ ...values, id }), signal);
            return { affected: 1 };
        },
        close: () => store.close(),
    };
}

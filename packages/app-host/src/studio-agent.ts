import { z } from 'zod';
import type { DriverCall } from '@getdory/app-protocol';
import { readLance } from '@dory/app-host/lance-agent';

import { documentTarget, studioChange, studioRead, studioSource, type StudioRead } from '@dory/drivers/studio';
export * from '@dory/drivers/studio';
export { verifyStudio } from '@dory/app-host/studio-verification';
export const studioRequest = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('sources') }),
    z.strictObject({ kind: z.literal('read'), input: studioRead }),
    z.strictObject({ kind: z.literal('verify'), source: studioSource, input: studioChange }),
    z.strictObject({ kind: z.literal('change'), source: studioSource, input: studioChange }),
]);
export type StudioRequest = z.infer<typeof studioRequest>;

export async function readStudio(input: StudioRead, call: (call: DriverCall) => Promise<unknown>): Promise<Record<string, unknown>> {
    const { driver, operation, columns, limit, table, filter = {} } = input;
    if (operation === 'get_document') {
        if (driver === 'lancedb' || !table) throw Error('INVALID_REQUEST');
        const params = { method: 'getDocument', args: documentTarget(driver, table, input.id) };
        return z.object({ document: z.record(z.string(), z.unknown()), version: z.unknown() }).parse(await call({ method: 'invoke', params }));
    }
    if (driver === 'lancedb') {
        const result = await readLance(
            { workId: 'studio', operation, table, columns, limit, filter: Object.entries(filter).map(([column, value]) => ({ column, op: 'eq', value: String(value) })) },
            call,
        );
        return result.data;
    }
    if (operation === 'list_tables') {
        const tables = z.array(z.string()).parse(await call({ method: 'listTables', params: {} }));
        return { tables: tables.slice(0, 200), total: tables.length };
    }
    if (!table) throw Error('INVALID_REQUEST');
    if (operation === 'describe') return { table, columns: await call({ method: 'describeTable', params: { table } }) };
    const [database, ...collection] = table.split('.');
    if (driver === 'mongodb' && !collection.length) throw Error('INVALID_REQUEST');
    const params =
        driver === 'mongodb'
            ? {
                  method: 'find',
                  args: {
                      database,
                      collection: collection.join('.'),
                      body: { filter, limit: limit + 1, ...(columns && { projection: Object.fromEntries(columns.map(k => [k, 1])) }) },
                  },
              }
            : {
                  method: 'search',
                  args: {
                      index: table,
                      body: {
                          size: limit,
                          track_total_hits: true,
                          ...(columns && { _source: columns }),
                          query: { bool: { filter: Object.entries(filter).map(([k, v]) => ({ term: { [k]: v } })) } },
                      },
                  },
              };
    const page = z
        .object({
            rows: z.array(z.record(z.string(), z.unknown())),
            cursor: z.string().optional(),
            total: z.object({ value: z.int(), relation: z.string() }).optional(),
            timedOut: z.boolean().optional(),
            shards: z.object({ failed: z.int() }).optional(),
        })
        .parse(await call({ method: 'invoke', params }));
    if (page.timedOut || page.shards?.failed) throw Error('DRIVER_ERROR');
    const rows = page.rows.slice(0, limit);
    return {
        table,
        rows,
        rowCount: rows.length,
        hasMore: !!page.cursor || page.rows.length > limit || !!(page.total && page.total.value > rows.length),
        ...(page.total && { total: page.total }),
    };
}

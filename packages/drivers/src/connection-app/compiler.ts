import type { AppAggregate, AppQuery, AppViewConfig, FieldPath, TableRef } from '@getdory/app-protocol';
import { appAggregate, appQuery, tableRef, viewConfig } from '@getdory/app-protocol';
import type { TableColumnInfo } from '@dory/drivers/types';

import { AppDialect } from './dialect';
import { AppQueryError } from './errors';

export const OFFSET_LIMIT = 10_000;
type ResultShape =
    | { kind: 'histogram'; start: number; intervalMs: number }
    | { kind: 'top' }
    | { kind: 'rows'; keys: string[]; limit: number; offset: number; cursor: boolean; preview: boolean };
export type AppStatement = ReturnType<AppDialect['render']> & { driver: AppDialect['driver']; result: ResultShape; database: string };

function statement(dialect: AppDialect, source: TableRef, template: string, result: ResultShape): AppStatement {
    return { ...dialect.render(template), driver: dialect.driver, database: source.database, result };
}

function projection(dialect: AppDialect, columns?: FieldPath[]) {
    const selected = columns ?? Array.from(dialect.fields.keys(), name => [name]);
    const keys = selected.map(path => (path.length === 1 ? path[0] : JSON.stringify(path)));
    if (new Set(keys).size !== keys.length) throw new AppQueryError('Ambiguous app projection');
    const fields = selected.map((path, i) => `${dialect.field(path)} AS __dory_c${i}`);
    return { keys, fields };
}

export function compileAppPreview(driver: string, source: TableRef, columns: TableColumnInfo[]): AppStatement {
    const dialect = new AppDialect(driver, tableRef.parse(source), columns);
    const { keys, fields } = projection(dialect);
    return statement(dialect, source, `SELECT ${fields.join(', ')} FROM ${dialect.relation} LIMIT 3`, { kind: 'rows', keys, limit: 3, offset: 0, cursor: false, preview: true });
}

function readCursor(encoded: string): { time: string; id: string } | { offset: number } {
    const data: unknown = JSON.parse(Buffer.from(encoded, 'base64url').toString());
    if (data && typeof data === 'object') {
        if ('offset' in data && typeof data.offset === 'number' && Number.isSafeInteger(data.offset) && data.offset > 0 && data.offset < OFFSET_LIMIT)
            return { offset: data.offset };
        if ('time' in data && typeof data.time === 'string' && /^-?\d{1,20}$/.test(data.time) && 'id' in data && typeof data.id === 'string' && data.id.length <= 2048)
            return { time: data.time, id: data.id };
    }
    throw new AppQueryError('Invalid app query cursor');
}

function selectTemplate(dialect: AppDialect, conditions: string[], fields: string[]) {
    return `SELECT ${fields.join(', ')}\nFROM ${dialect.relation}\nWHERE ${conditions.join('\n  AND ')}`;
}

function aggregate(dialect: AppDialect, config: AppViewConfig, input: AppAggregate, conditions: string[], ns: string, start: string) {
    if (input.kind === 'top') {
        const value = dialect.asText(dialect.field(input.field));
        const select = selectTemplate(dialect, [...conditions, `${value} IS NOT NULL`], [`${value} AS __dory_value`, 'count(*) AS __dory_count']);
        return statement(dialect, config.source, select + '\nGROUP BY __dory_value ORDER BY __dory_count DESC, __dory_value ASC LIMIT 10', { kind: 'top' });
    }
    const width = input.to - input.from;
    const intervalMs = input.intervalMs ?? Math.ceil(width / 80);
    if (Math.ceil(width / intervalMs) > 1000) throw new AppQueryError('Too many app histogram buckets');
    const bucket = dialect.bucket(ns, start, dialect.int64(BigInt(intervalMs) * BigInt(1_000_000)));
    const level = config.severity ? dialect.asText(dialect.column(config.severity)) : "''";
    const select = selectTemplate(dialect, conditions, [`${bucket} AS __dory_bucket`, `${level} AS __dory_level`, 'count(*) AS __dory_count']);
    return statement(dialect, config.source, select + '\nGROUP BY __dory_bucket, __dory_level ORDER BY __dory_bucket ASC, __dory_level ASC LIMIT 10000', {
        kind: 'histogram',
        start: input.from,
        intervalMs,
    });
}

// The request contains a view ID only. Table identity and fields are supplied by
// the trusted host after resolving that view and checking current metadata.
export function compileAppQuery(driver: string, config: AppViewConfig, columns: TableColumnInfo[], request: AppQuery | AppAggregate): AppStatement {
    const aggregation = 'kind' in request ? appAggregate.parse(request) : null;
    const input = aggregation ?? appQuery.parse(request);
    const dialect = new AppDialect(driver, config.source, columns, viewConfig.parse(config));
    const ns = dialect.time(config);
    const start = dialect.int64(BigInt(input.from) * BigInt(1_000_000));
    const end = dialect.int64(BigInt(input.to) * BigInt(1_000_000));
    const conditions = [`${ns} >= ${start}`, `${ns} < ${end}`];
    if (input.keyword) conditions.push(dialect.filter({ field: [config.message], op: 'contains', value: input.keyword }));
    for (const filter of input.filters ?? []) conditions.push(dialect.filter(filter));
    if (aggregation) {
        if (input.cursor || input.anchor) throw new AppQueryError('Cannot page an aggregate');
        return aggregate(dialect, config, aggregation, conditions, ns, start);
    }
    const dir = input.order === 'asc' ? 'ASC' : 'DESC';
    const op = dir === 'ASC' ? '>' : '<';
    const { keys, fields } = projection(dialect, input.columns);
    fields.push(`${dialect.asText(ns)} AS __dory_time`);
    const order = [`${ns} ${dir}`];
    const cursor = input.cursor ? readCursor(input.cursor) : undefined;
    const anchor = cursor && 'time' in cursor ? cursor : input.anchor;
    const offset = cursor && 'offset' in cursor ? cursor.offset : 0;
    if (cursor && Boolean(config.uniqueId) !== Object.hasOwn(cursor, 'time')) throw new AppQueryError('App query cursor does not match view');
    const anchorTime = anchor && dialect.int64(BigInt(anchor.time));
    if (config.uniqueId) {
        const key = dialect.asText(dialect.column(config.uniqueId));
        fields.push(`${key} AS __dory_id`);
        order.push(`${key} ${dir}`);
        if (anchor) {
            if (anchor.id === undefined) throw new AppQueryError('Missing app anchor identity');
            conditions.push(`(${ns} ${op} ${anchorTime} OR (${ns} = ${anchorTime} AND ${key} ${op} ${dialect.bind(anchor.id)}))`);
        }
    } else {
        // Deterministic for a static dataset; identical records are indistinguishable.
        for (const field of dialect.fields.keys()) {
            if (field !== config.timeField) order.push(`${dialect.asText(dialect.field([field]))} ${dir}`);
        }
        if (anchorTime) conditions.push(`${ns} ${op} ${anchorTime}`);
    }
    const limit = Math.min(input.limit ?? 100, OFFSET_LIMIT - offset);
    const select = selectTemplate(dialect, conditions, fields);
    const sql = `${select}\nORDER BY ${order.join(', ')} LIMIT ${limit + 1}` + (offset ? ` OFFSET ${offset}` : '');
    return statement(dialect, config.source, sql, { kind: 'rows', keys, offset, limit, cursor: Boolean(config.uniqueId), preview: false });
}

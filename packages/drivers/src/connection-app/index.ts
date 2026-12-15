import { randomUUID } from 'node:crypto';
import { MAX_MESSAGE, type AppBuckets, type AppPage, type AppTop } from '@getdory/app-protocol';
import type { BaseConnection } from '@dory/drivers/core';

import { OFFSET_LIMIT, type AppStatement } from './compiler';
import { AppQueryError } from './errors';

export { AppQueryError };
export { compileAppPreview, compileAppQuery, type AppStatement } from './compiler';

const TIMEOUT_MS = 30_000;
const PAYLOAD_LIMIT = MAX_MESSAGE - 16_384; // cursor and wire envelope
type Row = Record<string, unknown>;

function jsonValue(value: unknown): unknown {
    if (typeof value === 'bigint') return String(value);
    if (value instanceof Uint8Array) return Buffer.from(value).toString('base64');
    return value;
}

function page(result: Extract<AppStatement['result'], { kind: 'rows' }>, data: Row[]): AppPage {
    const rows: Row[] = [];
    let bytes = 0;
    for (const item of data.slice(0, result.limit)) {
        const row: Row = Object.fromEntries(result.keys.map((name, i) => [name, jsonValue(item['__dory_c' + i])]));
        if (!result.preview) row.__dory_time = String(item.__dory_time);
        bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
        if (bytes > PAYLOAD_LIMIT) {
            if (!rows.length) throw new AppQueryError('One result row exceeds the app payload limit. Select fewer fields.', 'APP_QUERY_TOO_LARGE');
            break;
        }
        if (result.cursor && item.__dory_id == null) throw new AppQueryError('The unique identifier contains NULL values');
        rows.push(row);
    }
    const offset = result.offset + rows.length;
    if (result.preview || rows.length >= data.length || (!result.cursor && offset >= OFFSET_LIMIT)) return { rows, hasMore: false };
    const last = data[rows.length - 1];
    const id = String(last.__dory_id);
    if (result.cursor && id.length > 2048) throw new AppQueryError('App view identifier too long');
    const cursor = result.cursor ? { time: String(last.__dory_time), id } : { offset };
    const nextCursor = Buffer.from(JSON.stringify(cursor)).toString('base64url');
    if (nextCursor.length > 8192) throw new AppQueryError('App cursor too long');
    return { rows, hasMore: true, nextCursor };
}

function shape(result: AppStatement['result'], data: Row[]): AppPage | AppBuckets | AppTop {
    if (result.kind === 'rows') return page(result, data);
    if (data.length >= 10000 || Buffer.byteLength(JSON.stringify(data)) > PAYLOAD_LIMIT)
        throw new AppQueryError('App aggregation too large. Narrow the time range or select another level field.', 'APP_QUERY_TOO_LARGE');
    if (result.kind === 'top') return { values: data.map(row => ({ value: String(row.__dory_value), count: Number(row.__dory_count) })) };
    return {
        intervalMs: result.intervalMs,
        buckets: data.map(row => ({
            time: result.start + Number(row.__dory_bucket) * result.intervalMs,
            level: row.__dory_level == null ? undefined : String(row.__dory_level),
            count: Number(row.__dory_count),
        })),
    };
}

export async function executeAppQuery(connection: BaseConnection, statement: AppStatement, signal?: AbortSignal): Promise<AppPage | AppBuckets | AppTop> {
    if (connection.config.type !== statement.driver) throw new AppQueryError('App query driver mismatch');
    const deadline = AbortSignal.timeout(TIMEOUT_MS);
    const execution = signal ? AbortSignal.any([signal, deadline]) : deadline;
    execution.throwIfAborted();
    const queryId = randomUUID();
    let abort = () => {};
    const cancelled = new Promise<never>((_, reject) => {
        abort = () => {
            if (statement.driver !== 'duckdb') void connection.cancelQuery(queryId).catch(() => undefined);
            reject(execution.reason);
        };
    });
    execution.addEventListener('abort', abort, { once: true });
    try {
        const operation = connection.queryWithContext<Row>(statement.sql, {
            params: statement.params,
            queryId,
            statementTimeoutMs: TIMEOUT_MS,
            signal: execution,
        });
        const { rows } = await Promise.race([operation, cancelled]);
        execution.throwIfAborted();
        return shape(statement.result, rows);
    } catch (error) {
        execution.throwIfAborted();
        if (
            error instanceof Error &&
            /(?:unknown|not found|not find|does not exist|no matching|not support|can not found|unrecognized).{0,48}(?:function|variant)|function.{0,64}(?:not exist|not found)/i.test(
                error.message,
            )
        ) {
            throw new AppQueryError('Database version does not support the selected time or JSON/VARIANT expression.', 'APP_EXPRESSION_UNSUPPORTED', { cause: error });
        }
        throw error;
    } finally {
        execution.removeEventListener('abort', abort);
    }
}

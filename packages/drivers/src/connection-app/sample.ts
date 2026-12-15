import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DuckDbDatasource } from '../database/duckdb/datasource';

// Never attach sample events to a pooled connection or a user database.
export async function createAppSample() {
    const directory = await mkdtemp(path.join(tmpdir(), 'dory-app-sample-'));
    const connection = new DuckDbDatasource({
        id: randomUUID(),
        host: '127.0.0.1',
        type: 'duckdb',
        path: path.join(directory, 'sample.duckdb'),
        options: { createIfMissing: true },
    });
    async function dispose() {
        try {
            await connection.close();
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    }
    try {
        await connection.init();
        await connection.command(`CREATE TABLE events AS SELECT
            i::INTEGER AS id,
            (current_timestamp - ((i // 20) + 1) * interval '1 second') AS "timestamp",
            CASE WHEN i % 10 = 0 THEN 'ERROR' WHEN i % 7 = 0 THEN 'WARN' ELSE 'INFO' END AS severity,
            ['gateway', 'orders', 'worker'][1 + (i % 3)] AS service,
            CASE WHEN i % 10 = 0 THEN 'Request timeout 请求超时' ELSE 'Processed request ' || i END AS message,
            'trace-' || (i // 50) AS trace_id,
            json_object('http.route', '/orders', 'http', json_object('route', '/gateway'), 'status.code', IF(i % 10 = 0, 500, 200)) AS attributes
            FROM range(10000) r(i)`);
        return { connection, dispose };
    } catch (error) {
        await dispose();
        throw error;
    }
}

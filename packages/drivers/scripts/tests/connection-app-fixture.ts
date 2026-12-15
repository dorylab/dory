import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';

import type { AppViewConfig } from '@getdory/app-protocol';
import type { BaseConnection } from '@dory/drivers/core';
import { ClickhouseDatasource } from '../../src/database/clickhouse/datasource';
import { DuckDbDatasource } from '../../src/database/duckdb/datasource';
import { MySqlDatasource } from '../../src/database/mysql/datasource';

export const drivers = ['duckdb', 'clickhouse', 'doris', 'starrocks'] as const;
type Driver = (typeof drivers)[number];
export const start = Date.UTC(2026, 11, 15, 0, 0);
export const events = Array.from({ length: 10_000 }, (_, i) => ({
    id: i,
    ms: start + Math.floor(i / 4) * 1000,
    message: i % 10 === 0 ? '中文 timeout 100% _ ?' : `call ${i}`,
    service: ['api', 'orders', 'agent', 'jobs'][i % 4],
    severity: ['ERROR', 'WARN', 'INFO'][i % 3],
    trace_id: i % 5 === 0 ? null : `trace-${Math.floor(i / 10)}`,
    attributes: { 'http.route': '/orders', http: { route: '/users' }, 'status.code': i % 2 ? 200 : 500, user: { id: i % 20 }, optional: i % 2 ? null : 'value' },
}));

function createTable(driver: Driver, table: string) {
    const cols = 'message STRING, service STRING, severity STRING, trace_id STRING';
    if (driver === 'clickhouse')
        return `CREATE TABLE ${table} (id Int32, ms Int64, observed DateTime64(6,'UTC'), message String, service String, severity String, trace_id Nullable(String), attributes String) ENGINE = MergeTree ORDER BY id`;
    if (driver === 'duckdb') return `CREATE TABLE ${table} (id INTEGER, ms BIGINT, observed TIMESTAMP, ${cols}, attributes JSON, metadata VARIANT)`;
    const extra = driver === 'doris' ? 'observed DATETIME(6), ' + cols + ',attributes JSON,metadata VARIANT' : 'observed DATETIME, ' + cols + ',attributes JSON';
    return `CREATE TABLE ${table} (id INT, ms BIGINT, ${extra}) DUPLICATE KEY(id) DISTRIBUTED BY HASH(id) BUCKETS 1 PROPERTIES ("replication_num"="1")`;
}

function tuple(driver: Driver, event: (typeof events)[number]) {
    const { id, ms, message, service, severity, trace_id, attributes } = event;
    const instant = new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
    const json = "'" + JSON.stringify(attributes) + "'";
    const value = driver === 'starrocks' ? `parse_json(${json})` : driver === 'doris' ? `cast(${json} AS JSON)` : json;
    const variant = "'" + JSON.stringify({ 'http.route': '/orders', user: attributes.user }) + "'";
    const extra = driver === 'doris' ? ',cast(' + variant + ' AS VARIANT)' : driver === 'duckdb' ? ',cast(cast(' + variant + ' AS JSON) AS VARIANT)' : '';
    return `(${id},${ms},'${instant}','${message}','${service}','${severity}',${trace_id === null ? 'NULL' : "'" + trace_id + "'"},${value}${extra})`;
}

// Non-DuckDB suites are opt-in: connect only to a disposable service on
// localhost, use a fresh random database, and never reuse an existing name.
export async function fixture(t: TestContext, driver: Driver, port?: number) {
    const id = randomUUID();
    const db = 'disc_' + id.replaceAll('-', '');
    const common = { id, host: '127.0.0.1', port };
    let connection: BaseConnection;
    if (driver === 'duckdb') {
        const dir = await mkdtemp(path.join(tmpdir(), 'dory-log-'));
        t.after(() => rm(dir, { recursive: true, force: true }));
        connection = new DuckDbDatasource({
            ...common,
            type: driver,
            path: path.join(dir, db + '.duckdb'),
            options: { createIfMissing: true, instanceOptions: { storage_compatibility_version: 'v1.5.0' } },
        });
    } else if (driver === 'clickhouse') connection = new ClickhouseDatasource({ ...common, type: driver });
    else connection = new MySqlDatasource({ ...common, type: driver, username: 'root' });

    await connection.init();
    if (driver !== 'duckdb') await connection.command('CREATE DATABASE ' + db);
    t.after(async () => {
        try {
            if (driver !== 'duckdb') await connection.command('DROP DATABASE ' + db);
        } finally {
            await connection.close();
        }
    });
    const table = db + (driver === 'duckdb' ? '.main.' : '.') + 'events';
    await connection.command(createTable(driver, table));
    const chunkSize = driver === 'doris' ? 250 : 1000;
    for (let i = 0; i < events.length; i += chunkSize) {
        const values = events.slice(i, i + chunkSize).map(event => tuple(driver, event));
        await connection.command(`INSERT INTO ${table} VALUES ${values.join(',')}`);
    }
    const config: AppViewConfig = {
        source: { database: db, table: 'events' },
        timeField: 'ms',
        timeUnit: 'ms',
        message: 'message',
        service: 'service',
        severity: 'severity',
        traceId: 'trace_id',
        uniqueId: 'id',
        attributes: driver === 'duckdb' || driver === 'doris' ? ['attributes', 'metadata'] : ['attributes'],
    };
    const columns = await connection.describeTable(db, 'events');
    return { connection, config, columns };
}

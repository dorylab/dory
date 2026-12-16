import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DuckDbDatasource } from '../../src/database/duckdb/datasource';

test('DuckDB getSchema returns ordered table and view columns for the requested catalog and dataset', async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-duckdb-schema-'));
    const config = { id: 'schema-test', type: 'duckdb' as const, host: '', path: path.join(directory, 'workspace.duckdb') };
    const datasource = new DuckDbDatasource({ ...config, options: { createIfMissing: true } });
    t.after(async () => {
        await datasource.close();
        await rm(directory, { recursive: true, force: true });
    });
    await datasource.init();
    assert.deepEqual(await datasource.getSchema(), {});

    await datasource.command('CREATE TABLE orders (id INTEGER, amount INTEGER)');
    await datasource.command('CREATE SCHEMA reporting');
    await datasource.command('CREATE VIEW reporting.orders AS SELECT amount AS "total amount", id FROM main.orders');
    await datasource.command("ATTACH ':memory:' AS secondary");
    await datasource.command('CREATE TABLE secondary.orders (status VARCHAR)');

    const expected = { orders: ['id', 'amount'], 'reporting.orders': ['total amount', 'id'] };
    assert.deepEqual(await datasource.getSchema('  secondary  '), { orders: ['status'] });
    assert.deepEqual(await datasource.getSchema(), expected);
    assert.deepEqual(await datasource.getSchema('workspace'), expected);

    await datasource.command('CREATE TABLE reporting.events (ts TIMESTAMP, message VARCHAR)');
    const tables = await datasource.listTablesOnly('workspace');
    assert.equal(tables.find(table => table.name === 'orders')?.schema, 'main');
    assert.equal(tables.find(table => table.name === 'reporting.events')?.schema, 'reporting');
    await datasource.command('DROP TABLE reporting.events');

    const dataset = new DuckDbDatasource({ ...config, options: { managedBy: 'local-files', mode: 'localFilesDataset', schemaName: 'reporting' } });
    await dataset.init();
    try {
        assert.deepEqual(await dataset.getSchema(), { 'reporting.orders': ['total amount', 'id'] });
    } finally {
        await dataset.close();
    }
});

test('native VARIANT survives materialized queries, parameters, cursor and single-column sampling', async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-duckdb-variant-'));
    const datasource = new DuckDbDatasource({ id: 'variant', type: 'duckdb', host: '', path: path.join(directory, 'workspace.duckdb'), options: { createIfMissing: true } });
    t.after(async () => {
        await datasource.close();
        await rm(directory, { recursive: true, force: true });
    });
    await datasource.init();
    await datasource.command(`CREATE VIEW mixed AS SELECT * FROM (VALUES
       (1, {'x': [1,2]}::VARIANT), (2, '123'::VARIANT), (3, from_hex('00FF5C')::VARIANT),
       (4, 123::VARIANT), (5, NULL::VARIANT)) t(id,"a""b")`);
    const sql = '-- comment\nSELECT * FROM mixed ORDER BY id; -- end';
    const result = await datasource.query(sql);
    assert.equal(result.columns?.[1].type, 'VARIANT');
    assert.deepEqual(
        result.rows.map(r => r['a"b']),
        ['{"x":[1,2]}', '"123"', 'data:application/octet-stream;base64,AP9c', '123', null],
    );
    const cursor = await datasource.openRowCursorWithContext(sql);
    assert.equal(cursor.columns?.[1].type, 'VARIANT');
    const rows = [];
    for await (const row of cursor.rows) rows.push(row);
    assert.deepEqual(
        rows,
        result.rows.map(row => Object.values(row)),
    );
    const page = await datasource.capabilities.tableInfo!.preview('workspace', 'mixed', { columns: ['a"b'], limit: 2, countMode: 'none' });
    assert.equal(page.totalRows, null);
    assert.deepEqual(page.rows, [{ 'a"b': '{"x":[1,2]}' }, { 'a"b': '"123"' }]);
    const param = await datasource.query('SELECT 1::VARIANT AS v, ? AS n', [42]);
    assert.deepEqual(param.rows, [{ v: '1', n: 42 }]);
});

test('a schema refresh cannot invalidate an open DuckDB row cursor', async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-duckdb-cursor-'));
    const datasource = new DuckDbDatasource({ id: 'cursor', type: 'duckdb', host: '', path: path.join(directory, 'workspace.duckdb'), options: { createIfMissing: true } });
    t.after(async () => {
        await datasource.close();
        await rm(directory, { recursive: true, force: true });
    });
    await datasource.init();
    await datasource.command('CREATE TABLE items AS SELECT i::INTEGER AS id FROM range(5000) t(i)');
    const cursor = await datasource.openRowCursorWithContext('SELECT id FROM items ORDER BY id');
    try {
        assert.deepEqual(await datasource.getSchema('workspace'), { items: ['id'] });
        let count = 0;
        for await (const row of cursor.rows) assert.equal(row[0], count++);
        assert.equal(count, 5000);
    } finally {
        await cursor.close?.();
    }
});

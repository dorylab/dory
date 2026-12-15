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

test('concurrent read-only previews can reopen the same DuckDB file while another reader closes', async t => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-duckdb-readers-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const config = { id: 'readonly', type: 'duckdb' as const, host: '', path: path.join(directory, 'sample.duckdb') };
    const writer = new DuckDbDatasource({ ...config, options: { createIfMissing: true } });
    await writer.init();
    try {
        await writer.command('CREATE TABLE sample AS SELECT 12 AS id');
    } finally {
        await writer.close();
    }
    const read = async () => {
        const reader = new DuckDbDatasource({ ...config, options: { instanceOptions: { access_mode: 'READ_ONLY' } } });
        await reader.init();
        try {
            assert.equal((await reader.query('SELECT id FROM sample')).rows[0]?.id, 12);
        } finally {
            await reader.close();
        }
    };
    for (let i = 0; i < 3; i++) await Promise.all([read(), read()]);
});

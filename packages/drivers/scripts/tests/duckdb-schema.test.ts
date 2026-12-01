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

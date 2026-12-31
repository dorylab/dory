import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { MySqlDatasource } from '../../src/database/mysql/datasource';
import { MariaDbDatasource } from '../../src/database/mariadb/datasource';
import { PostgresDatasource } from '../../src/database/postgres/datasource';
import { SqliteDatasource } from '../../src/database/sqlite/datasource';
import { DuckDbDatasource } from '../../src/database/duckdb/datasource';
import { compileWorkWrites, executeWorkStep, listWorkWriteDatabases, workWriteCapabilities, workWriteInput, workDatabaseAllowed } from '../../src/work-writes';

test('Work accepts only structured changes, never raw predicates or administration', () => {
    assert.equal(Object.keys(workWriteCapabilities).length, 14);
    for (const type of ['starrocks', 'doris', 'neon', 'supabase', 'oracle', 'sqlserver', 'snowflake', 'cloudflare-d1'] as const)
        assert.equal(workDatabaseAllowed(type, 'demo'), false);
    for (const op of [
        { kind: 'delete' },
        { kind: 'delete', where: [] },
        { kind: 'delete', where: '1=1' },
        { kind: 'delete', where: [{ column: '1=1', value: 1 }] },
        { kind: 'update', set: [] },
        { kind: 'dropTable' },
        { kind: 'truncate' },
        { kind: 'sql', sql: 'grant' },
        { kind: 'insert', columns: ['x'], rows: [[1]], sql: 'drop' },
    ]) {
        assert.equal(workWriteInput.safeParse({ connectionId: 'c', database: 'demo', operations: [{ table: 'customers', ...op }] }).success, false);
    }
});

for (const type of ['sqlite', 'duckdb', 'mysql', 'postgres', 'mariadb'] as const) {
    const local = type === 'duckdb' || type === 'sqlite';
    const port = process.env['DORY_TEST_WORK_' + type.toUpperCase() + '_PORT'];
    test('Work write round trip ' + type, { skip: !local && !port }, async () => {
        const dir = await mkdtemp(join(tmpdir(), 'dory_work_'));
        const Ctor = { mysql: MySqlDatasource, mariadb: MariaDbDatasource, postgres: PostgresDatasource, sqlite: SqliteDatasource, duckdb: DuckDbDatasource }[type];
        const database = type === 'sqlite' ? 'main' : type === 'postgres' ? 'postgres' : 'demo';
        const driver = new Ctor({
            type,
            id: 'test_' + type,
            path: join(dir, 'demo.db'),
            host: '127.0.0.1',
            port,
            username: type === 'postgres' ? 'postgres' : 'root',
            database: local ? undefined : database,
            password: 'dory_work_test',
            options: { createIfMissing: true },
        });
        const table = 'customers_' + Date.now();
        const plan = (...ops: object[]) => compileWorkWrites(driver, { connectionId: 'test', database, operations: ops.map(o => ({ table, ...o })) });
        const execute = async (op: object) => executeWorkStep(driver, database, (await plan(op))[0], String(Math.random()));
        try {
            if (type === 'sqlite') await writeFile(join(dir, 'demo.db'), '');
            await driver.init();
            if (type === 'mysql' || type === 'mariadb') {
                const defaults = table + '_defaults';
                await driver.query(
                    `CREATE TABLE ${defaults} (missing_value VARCHAR(16) DEFAULT NULL, literal_value VARCHAR(16) DEFAULT 'NULL', id INT AUTO_INCREMENT PRIMARY KEY)`,
                );
                const writer = driver.capabilities.dataWriter;
                assert.ok(writer);
                const inspected = await writer.inspectTarget({ mode: 'existing', database, table: defaults });
                assert.deepEqual(
                    inspected.columns.map(column => column.hasDefault),
                    [false, true, true],
                );
            }
            assert.deepEqual(await listWorkWriteDatabases(driver, [database]), [database]);
            assert.deepEqual(await listWorkWriteDatabases(driver, []), []);
            if (local) {
                await execute({ kind: 'createTable', table: '客户资料', columns: [{ name: '姓名', type: 'text' }] });
                const inserted = await execute({ kind: 'insert', table: '客户资料', columns: ['姓名'], rows: [['小林']] });
                assert.equal(inserted.affected, 1);
                const { rows } = await driver.queryWithContext<{ 姓名: string }>('SELECT "姓名" FROM "客户资料"', { database });
                assert.equal(rows[0].姓名, '小林');
            }
            await execute({
                kind: 'createTable',
                columns: [
                    { name: 'id', type: 'integer' },
                    { name: 'email', type: 'varchar', length: 64 },
                ],
            });
            await execute({ kind: 'addColumn', column: { name: 'customer name', type: 'text' } });
            await execute({ kind: 'renameColumn', column: 'customer name', to: 'display_name' });
            const index = 'by_email_' + Date.now();
            const value = "a' OR 1=1; -- ?";
            const rows = Array.from({ length: 100 }, (_, i) => [i, value]);
            const ops = await plan({ kind: 'insert', columns: ['id', 'email'], rows }, { kind: 'createIndex', index, columns: ['email'] });
            assert.equal(ops[0].sql.includes(value), false);
            assert.deepEqual(
                ops[0].paramLabels,
                rows.flatMap(() => ['id', 'email']),
            );
            assert.equal(ops[1].paramLabels, undefined);
            assert.equal((await executeWorkStep(driver, database, ops[0], 'ins')).affected, 100);
            await executeWorkStep(driver, database, ops[1], 'idx');
            await assert.rejects(executeWorkStep(driver, database, ops[1], 'idx2'));
            const count = async () => Number((await driver.queryWithContext<{ n: number }>('SELECT COUNT(*) AS n FROM ' + ops[0].table, { database })).rows[0].n);
            assert.equal(await count(), 100);
            if (!local) {
                await execute({ kind: 'renameIndex', index, to: 'new_' + index });
                const widen = { kind: 'widenColumn', column: 'email', length: 80 };
                const [prior] = await plan(widen);
                await execute(widen);
                await assert.rejects(plan(widen));
                await assert.rejects(executeWorkStep(driver, database, prior, 'stale'));
            }
            const where = [{ column: 'email', value }];
            const [update] = await plan({ kind: 'update', where, set: [{ column: 'display_name', value: 'José' }] });
            assert.equal(update.estimate, 100);
            assert.equal((await executeWorkStep(driver, database, update, 'upd')).affected, 100);
            await assert.rejects(plan({ kind: 'delete', where: [{ column: 'missing', value: 'missing' }] }));
            assert.equal((await execute({ kind: 'delete', where })).affected, 100);
            assert.equal(await count(), 0);
        } finally {
            await driver.close();
            await rm(dir, { recursive: true, force: true });
        }
    });
}

test('ClickHouse synchronizes MergeTree changes without inventing affected counts', { skip: !process.env.DORY_TEST_WORK_CLICKHOUSE_PORT }, async () => {
    const { ClickhouseDatasource } = await import('../../src/database/clickhouse/datasource');
    const driver = new ClickhouseDatasource({
        id: 'ch',
        type: 'clickhouse',
        host: '127.0.0.1',
        port: Number(process.env.DORY_TEST_WORK_CLICKHOUSE_PORT),
        database: 'demo',
        password: 'dory_work_test',
    });
    const table = 'test_work_' + Date.now();
    const run = async (op: object) => {
        const [step] = await compileWorkWrites(driver, { connectionId: 'ch', database: 'demo', operations: [{ table, ...op }] });
        return executeWorkStep(driver, 'demo', step, crypto.randomUUID());
    };
    try {
        await driver.init();
        assert.deepEqual(await listWorkWriteDatabases(driver, ['demo']), ['demo']);
        await run({
            kind: 'createTable',
            columns: [
                { name: 'id', type: 'integer' },
                { name: 'label', type: 'text' },
            ],
        });
        await run({ kind: 'addColumn', column: { name: 'note', type: 'text' } });
        await run({ kind: 'renameColumn', column: 'note', to: 'memo' });
        const result = await run({ kind: 'insert', columns: ['id', 'label'], rows: Array.from({ length: 100 }, (_, i) => [i, "o'hara"]) });
        assert.equal(result.affected, undefined);
        const where = [{ column: 'label', value: "o'hara" }];
        await run({ kind: 'update', set: [{ column: 'memo', value: 'active' }], where });
        const count = async () => Number((await driver.query<{ n: string }>('SELECT count(*) AS n FROM demo.' + table + " WHERE memo='active'")).rows[0].n);
        assert.equal(await count(), 100);
        await run({ kind: 'delete', where });
        assert.equal(await count(), 0);
        await driver.command('CREATE TABLE demo.' + table + '_memory (id Int32) ENGINE=Memory');
        await assert.rejects(run({ kind: 'delete', table: table + '_memory', where: [{ column: 'id', value: 1 }] }));
    } finally {
        await driver.close();
    }
});

for (const type of ['mysql', 'mariadb', 'postgres', 'clickhouse'] as const) {
    const port = process.env['DORY_TEST_WORK_' + type.toUpperCase() + '_PORT'];
    test('Work excludes a SELECT-only ' + type + ' account', { skip: !port || process.env.DORY_TEST_WORK_READ_ONLY !== '1' }, async () => {
        const { ClickhouseDatasource } = await import('../../src/database/clickhouse/datasource');
        const Ctor = { mysql: MySqlDatasource, mariadb: MariaDbDatasource, postgres: PostgresDatasource, clickhouse: ClickhouseDatasource }[type];
        const database = type === 'postgres' ? 'postgres' : 'demo';
        const driver = new Ctor({ type, id: 'reader', host: '127.0.0.1', port: Number(port), database, username: 'work_reader', password: 'test_read' });
        try {
            await driver.init();
            assert.ok((await driver.listDatabases()).some(db => db.value === database));
            assert.deepEqual(await listWorkWriteDatabases(driver, [database]), []);
        } finally {
            await driver.close();
        }
    });
}

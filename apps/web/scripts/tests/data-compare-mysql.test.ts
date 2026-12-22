import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';

import { createPool } from 'mysql2/promise';

import { openMySqlTableComparisonSnapshot } from '../../../../packages/drivers/src/database/mysql/capabilities/table-comparison';
import { compareSnapshots } from '../../lib/data-compare/compare';

const first = process.env.DORY_TEST_COMPARE_MYSQL_SOURCE;
const second = process.env.DORY_TEST_COMPARE_MYSQL_TARGET;

test('compares live MySQL snapshots across servers and releases canceled sessions', { skip: !first || !second, timeout: 30_000 }, async () => {
    const source = createPool(first!);
    const target = createPool(second!);
    const database = `dory_compare_${randomBytes(8).toString('hex')}`;
    const table = 'orders';
    const ref = `\`${database}\`.\`${table}\``;
    const sourceController = new AbortController();
    const targetController = new AbortController();
    const created: (typeof source)[] = [];
    try {
        for (const pool of [source, target]) {
            await pool.query(`CREATE DATABASE \`${database}\``);
            created.push(pool);
            await pool.query(`CREATE TABLE ${ref} (
                tenant BIGINT UNSIGNED NOT NULL, code VARCHAR(32) COLLATE utf8mb4_0900_bin NOT NULL,
                amount DECIMAL(40, 4), note VARCHAR(30), stamp TIMESTAMP(6) NULL,
                PRIMARY KEY (tenant, code)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
        }
        const insert = `INSERT INTO ${ref} (tenant, code, amount, note) VALUES (?, ?, ?, ?)`;
        const tenant = '18446744073709551615';
        for (let i = 274; i >= 0; i--) {
            const code = `order${String(i).padStart(3, '0')}`;
            await source.execute(insert, [tenant, code, '12345678901234567890.0001', null]);
            await target.execute(insert, [tenant, code, i === 273 ? '12345678901234567890.0002' : '12345678901234567890.0001', i === 273 ? '' : null]);
        }
        await source.execute(insert, [tenant, 'é ', '0', null]);
        await target.execute(insert, [tenant, 'é', '0', null]);
        const left = await openMySqlTableComparisonSnapshot(source, database, table, sourceController.signal);
        try {
            const right = await openMySqlTableComparisonSnapshot(target, database, table, targetController.signal);
            try {
                await source.execute(insert, [tenant, 'later insert', '1', null]);
                const result = await compareSnapshots(left, right, ['amount', 'note', 'stamp'], 300, AbortSignal.timeout(10_000));
                assert.equal(result.coverage, 'full');
                assert.deepEqual([result.scannedSource, result.scannedTarget, result.sourceOnly, result.targetOnly, result.changed], [276, 276, 1, 1, 1]);
                assert.deepEqual(
                    result.details.find(row => row.kind === 'changed')?.key.map(item => item.value),
                    [tenant, 'order273'],
                );
                const limited = await compareSnapshots(left, right, ['amount'], 100, AbortSignal.timeout(5_000));
                assert.equal(limited.coverage, 'limited');
                assert.equal(limited.changed, 0);
                sourceController.abort();
                await assert.rejects(left.readPage(['tenant', 'code'], undefined, 1), { name: 'AbortError' });
            } finally {
                right.close();
            }
        } finally {
            left.close();
        }
        for (const pool of [source, target]) {
            await pool.query(`CREATE TABLE \`${database}\`.no_pk (amount DECIMAL(5, 2)) ENGINE=InnoDB`);
        }
        await assert.rejects(openMySqlTableComparisonSnapshot(source, database, 'no_pk', AbortSignal.timeout(5_000)), { message: 'UnsupportedKey' });
    } finally {
        await Promise.allSettled(created.map(pool => pool.query(`DROP DATABASE \`${database}\``)));
        await Promise.all([source.end(), target.end()]);
    }
});

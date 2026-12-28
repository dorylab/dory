import assert from 'node:assert/strict';
import { ActionError } from '@dory/actions';

import { getProductionReadonlySqlStatements, isProductionEnvironment, productionWriteError, PRODUCTION_WRITE_BLOCKED_REASON } from '../../lib/server/production-guard';

assert.equal(isProductionEnvironment('prod'), true);
assert.equal(isProductionEnvironment('dev'), false);
assert.equal(isProductionEnvironment('staging'), false);
assert.equal(isProductionEnvironment(''), false);
assert.equal(isProductionEnvironment(null), false);
assert.equal(isProductionEnvironment(undefined), false);

const blocked = productionWriteError();
assert.ok(blocked instanceof ActionError);
assert.equal(blocked.code, 'ACTION_RESOURCE_FORBIDDEN');
assert.equal(blocked.status, 403);
assert.equal((blocked.details as { reason?: string }).reason, PRODUCTION_WRITE_BLOCKED_REASON);

const expectsBlocked = async (sql: string, driverType: 'mysql' | 'postgres') => {
    await assert.rejects(
        () => getProductionReadonlySqlStatements(sql, driverType),
        (error: unknown) => error instanceof ActionError && (error.details as { reason?: string } | undefined)?.reason === PRODUCTION_WRITE_BLOCKED_REASON,
        sql,
    );
};

const expectsAllowed = async (sql: string, driverType: 'mysql' | 'postgres') => {
    const statements = await getProductionReadonlySqlStatements(sql, driverType);
    assert.ok(statements.length > 0, sql);
};

await expectsAllowed('SELECT * FROM customers WHERE id = 1', 'mysql');
await expectsAllowed('SHOW TABLES; EXPLAIN SELECT * FROM customers', 'mysql');
await expectsAllowed('WITH recent AS (SELECT 1) SELECT * FROM recent', 'mysql');
await expectsAllowed('SELECT * FROM customers WHERE id = 1', 'postgres');
await expectsAllowed('EXPLAIN SELECT * FROM customers', 'postgres');

await expectsBlocked('INSERT INTO customers VALUES (1)', 'mysql');
await expectsBlocked('UPDATE customers SET name = "x"', 'mysql');
await expectsBlocked('DELETE FROM customers', 'mysql');
await expectsBlocked('DROP TABLE customers', 'mysql');
await expectsBlocked('SELECT 1; UPDATE customers SET name = "x"', 'mysql');
await expectsBlocked('INSERT INTO customers VALUES (1)', 'postgres');
await expectsBlocked('SELECT * INTO new_table FROM customers', 'postgres');
await expectsBlocked('SELECT * FROM customers FOR UPDATE', 'postgres');

console.log('production guard tests passed');

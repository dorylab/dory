import assert from 'node:assert/strict';
import test from 'node:test';
import { createPool, type RowDataPacket } from 'mysql2/promise';

import { explainMySqlQuery, explainMySqlQueryTable, parseMySqlExplainTable, parseMySqlQueryPlan } from '../../../../packages/drivers/src/database/mysql/capabilities/query-plan';
import { MYSQL_EXPLAIN_COLUMNS, MYSQL_EXPLAIN_TABLE_MAX_BYTES, MYSQL_EXPLAIN_TABLE_MAX_ROWS } from '../../../../packages/drivers/src/types/query-plan';
import { assessExecutionPlan } from '../../lib/execution-plan-assessment';
import { prepareMySqlExplain } from '../../lib/server/mysql-explain-safety';

test('uses a single selection or the statement at a UTF-16 editor cursor', () => {
    assert.equal(prepareMySqlExplain('SELECT 1;').sql, 'SELECT 1');
    const text = "SELECT '😀;';\nSELECT * FROM `app`.`order-items`;";
    assert.throws(() => prepareMySqlExplain(text), { message: 'SelectOne' });
    assert.equal(prepareMySqlExplain(text, text.indexOf('😀')).sql, "SELECT '😀;'");
    const second = prepareMySqlExplain(text, text.length);
    assert.equal(second.sql, 'SELECT * FROM `app`.`order-items`');
    assert.deepEqual(second.tables, [{ database: 'app', table: 'order-items' }]);
});

test('allows read-only CTEs and checks shadowed/forward references as physical tables', () => {
    const sql = 'WITH a AS (SELECT id FROM orders), b AS (SELECT id FROM a) SELECT COUNT(*) FROM b';
    assert.deepEqual(prepareMySqlExplain(sql).tables, [{ table: 'orders' }]);
    assert.deepEqual(prepareMySqlExplain('WITH a AS (SELECT * FROM b), b AS (SELECT 1) SELECT * FROM a').tables, [{ table: 'b' }]);
    assert.deepEqual(prepareMySqlExplain('WITH a AS (SELECT * FROM a) SELECT * FROM a').tables, [{ table: 'a' }]);
});

test('rejects writes, locking, routines, executable comments, ambiguous functions, and unsupported statements', () => {
    for (const sql of [
        'EXPLAIN ANALYZE SELECT 1',
        'DELETE FROM orders',
        'SELECT * FROM orders FOR UPDATE',
        'SELECT * FROM orders FOR SHARE',
        'SELECT 1 INTO @v',
        'SELECT @v := 1',
        'SELECT SLEEP(1)',
        "SELECT LOAD_FILE('/ignored')",
        'SELECT app.ABS(1)',
        'SELECT `ABS`(1)',
        'SELECT ABS (1)',
        'SELECT ABS/**/(1)',
        'SELECT 1 /*!80000 + 1 */',
        'SELECT /*+ SET_VAR(x=1) */ 1',
        'WITH RECURSIVE a AS (SELECT 1) SELECT * FROM a',
        'WITH a AS (SELECT 1) UPDATE orders SET id=1',
        'SELECT * FROM orders; SELECT 2',
        'SELECT ?',
        "SELECT 'x\\y'",
        'SELECT (',
    ])
        assert.throws(() => prepareMySqlExplain(sql), { name: 'Error' }, sql);
});

test('normalizes ordered plan children and preserves unknown operators and raw JSON', () => {
    const raw = JSON.stringify({
        query_block: {
            ordering_operation: {
                using_filesort: true,
                using_temporary_table: true,
                nested_loop: [
                    { table: { table_name: 'customers', access_type: 'ALL', rows_examined_per_scan: 103, filtered: '87.50' } },
                    { table: { table_name: 'orders', access_type: 'ref', key: 'customer_id', possible_keys: ['customer_id'], cost_info: { prefix_cost: '4.25' } } },
                ],
                future_operator: { table: { table_name: 'new' } },
            },
        },
    });
    const plan = parseMySqlQueryPlan(raw);
    assert.equal(plan.rawJson, raw);
    const [root, sort, join, customer, order, unknown] = plan.nodes;
    assert.deepEqual([root.kind, sort.kind, join.kind, customer.table, order.table, unknown.operation], ['query', 'sort', 'join', 'customers', 'orders', 'future_operator']);
    assert.equal(sort.temporary, true);
    assert.equal(sort.filesort, true);
    assert.equal(customer.parentId, join.id);
    assert.equal(customer.rowsExamined, 103);
    assert.equal(customer.filtered, 87.5);
    assert.equal(order.index, 'customer_id');
    assert.equal(order.cost, 4.25);
    assert.throws(() => parseMySqlQueryPlan('[]'), { message: 'InvalidPlan' });
    assert.equal(parseMySqlQueryPlan(JSON.stringify({ nested_loop: Array.from({ length: 350 }, () => ({ table: {} })) })).truncated, true);
});

function assess(queryBlock: object, truncated = false) {
    const plan = parseMySqlQueryPlan(JSON.stringify({ query_block: queryBlock }));
    return assessExecutionPlan({ ...plan, truncated });
}

test('assesses point lookups and does not equate small scans with poor plans', () => {
    const table_name = 'customers';
    const lookup = assess({ table: { table_name, access_type: 'const', key: 'PRIMARY', rows_examined_per_scan: 1 } });
    assert.equal(lookup.verdict, 'Good');
    assert.equal(lookup.pointLookup?.index, 'PRIMARY');
    const smallScan = assess({ table: { table_name, access_type: 'ALL', rows_examined_per_scan: 3 } });
    assert.equal(smallScan.verdict, 'Good');
    assert.equal(smallScan.findings[0]?.severity, 'note');
    const smallSort = assess({ ordering_operation: { using_filesort: true, table: { table_name, access_type: 'ALL', rows_examined_per_scan: 200, rows_produced_per_join: 20 } } });
    assert.equal(smallSort.verdict, 'Good');
    assert.ok(smallSort.findings.every(finding => finding.severity === 'note'));
});

test('flags large scans, low selectivity, filesorts and temporary tables with evidence', () => {
    const scan = assess({ table: { table_name: 'customers', access_type: 'ALL', rows_examined_per_scan: 65_000 } });
    assert.equal(scan.verdict, 'Review');
    assert.equal(scan.findings[0]?.rows, 65_000);
    const indexScan = assess({ table: { table_name: 'orders', access_type: 'index', key: 'customer_id', rows_examined_per_scan: 30_000 } });
    assert.equal(indexScan.verdict, 'Review');
    assert.equal(indexScan.findings[0]?.kind, 'IndexScan');
    const sort = assess({
        ordering_operation: {
            using_filesort: true,
            using_temporary_table: true,
            nested_loop: [
                { table: { table_name: 'customers', access_type: 'range', rows_examined_per_scan: 100_000, filtered: 6 } },
                { table: { table_name: 'orders', access_type: 'ref', rows_examined_per_scan: 5, rows_produced_per_join: 30_000 } },
            ],
        },
    });
    assert.equal(sort.verdict, 'Review');
    assert.deepEqual(
        sort.findings.map(({ kind, rows, severity }) => [kind, rows, severity]),
        [
            ['Filesort', 30_000, 'risk'],
            ['Temporary', 30_000, 'risk'],
            ['LowFilter', 100_000, 'risk'],
        ],
    );
});

test('warns about repeated lookups even when each inner index lookup is cheap', () => {
    const plan = assess({
        nested_loop: [
            { table: { table_name: 'customers', access_type: 'range', rows_examined_per_scan: 30_000, rows_produced_per_join: 25_000, filtered: 100 } },
            { table: { table_name: 'orders', access_type: 'eq_ref', key: 'PRIMARY', rows_examined_per_scan: 1, rows_produced_per_join: 25_000 } },
        ],
    });
    assert.equal(plan.verdict, 'Review');
    assert.deepEqual(
        plan.findings.map(finding => [finding.kind, finding.node.table, finding.rows]),
        [['RepeatedLookup', 'orders', 25_000]],
    );
});

test('does not infer plan quality from cost, truncated nodes, or unknown row estimates', () => {
    assert.equal(assess({ cost_info: { query_cost: '1.00' } }).verdict, 'Inconclusive');
    assert.equal(assess({ table: { access_type: 'const', key: 'PRIMARY', rows_examined_per_scan: 1 } }, true).verdict, 'Inconclusive');
    const missing = assess({ ordering_operation: { using_filesort: true, table: { access_type: 'ALL' } } });
    assert.equal(missing.verdict, 'Inconclusive');
    assert.ok(missing.findings.every(finding => finding.rows === undefined));
});

test('keeps native table column order, zero and NULL, and bounds the response', () => {
    const packet = {
        Extra: 'Using filesort',
        rows: 0,
        id: 1,
        select_type: 'SIMPLE',
        table: 'customers',
        partitions: null,
        type: 'ALL',
        possible_keys: null,
        key: null,
        key_len: null,
        ref: null,
        filtered: 0,
    };
    const row = [1, 'SIMPLE', 'customers', null, 'ALL', null, null, null, null, 0, 0, 'Using filesort'];
    assert.deepEqual(parseMySqlExplainTable([packet]), { rows: [row], truncated: false });
    assert.deepEqual(parseMySqlExplainTable([]), { rows: [], truncated: false });
    assert.throws(() => parseMySqlExplainTable([{ id: 1 }]), { message: 'InvalidPlan' });
    const capped = parseMySqlExplainTable(Array.from({ length: MYSQL_EXPLAIN_TABLE_MAX_ROWS + 1 }, () => packet));
    assert.equal(capped.rows.length, MYSQL_EXPLAIN_TABLE_MAX_ROWS);
    assert.equal(capped.truncated, true);
    assert.deepEqual(parseMySqlExplainTable([packet, { ...packet, Extra: '你'.repeat(MYSQL_EXPLAIN_TABLE_MAX_BYTES / 2) }]), { rows: [row], truncated: true });
});

const liveUrl = process.env.DORY_TEST_EXPLAIN_MYSQL_URL;
test('MySQL 8 returns estimated table scans, indexes and CTE plans without changing sample data', { skip: !liveUrl }, async () => {
    const pool = createPool(liveUrl!);
    try {
        const before = await pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM customers');
        const run = (sql: string, signal = AbortSignal.timeout(8_000)) => explainMySqlQuery(pool, { ...prepareMySqlExplain(sql), signal });
        const indexed = await run('SELECT * FROM customers WHERE id = 1');
        assert.equal(indexed.nodes.find(node => node.table === 'customers')?.index, 'PRIMARY');
        const scan = await run('SELECT * FROM customers');
        assert.equal(scan.nodes.find(node => node.table === 'customers')?.access, 'ALL');
        const cte = await run('WITH c AS (SELECT id FROM customers) SELECT COUNT(*) FROM c');
        assert.ok(cte.nodes.length);
        const joined = await run('SELECT c.name, o.amount FROM customers c JOIN orders o ON o.customer_id = c.id ORDER BY c.name');
        assert.ok(joined.nodes.some(node => node.kind === 'join'));
        assert.ok(joined.nodes.some(node => node.kind === 'sort' && node.filesort));
        const runTable = (sql: string, signal = AbortSignal.timeout(8_000)) => explainMySqlQueryTable(pool, { ...prepareMySqlExplain(sql), signal });
        const traditional = await runTable('SELECT * FROM customers WHERE id = 1');
        const [native] = await pool.query<RowDataPacket[]>('EXPLAIN FORMAT=TRADITIONAL SELECT * FROM customers WHERE id = 1');
        assert.deepEqual(traditional, { rows: native.map(row => MYSQL_EXPLAIN_COLUMNS.map(column => row[column])), truncated: false });
        assert.equal(traditional.rows[0]?.[MYSQL_EXPLAIN_COLUMNS.indexOf('key')], 'PRIMARY');
        const joinedTable = await runTable('SELECT c.name, o.amount FROM customers c JOIN orders o ON o.customer_id = c.id ORDER BY c.name');
        assert.equal(joinedTable.rows.length, 2);
        assert.ok(joinedTable.rows.some(row => String(row[MYSQL_EXPLAIN_COLUMNS.indexOf('Extra')]).includes('Using filesort')));
        for (const explain of [run, runTable]) {
            await assert.rejects(explain('SELECT * FROM table_not_present'), { message: 'UnsupportedTable' });
            await assert.rejects(explain('SELECT * FROM customers', AbortSignal.abort()), { name: 'AbortError' });
        }
        const after = await pool.query<RowDataPacket[]>('SELECT COUNT(*) AS n FROM customers');
        assert.equal(before[0][0].n, after[0][0].n);
    } finally {
        await pool.end();
    }
});

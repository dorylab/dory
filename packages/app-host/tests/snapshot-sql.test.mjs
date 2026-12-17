import test from 'node:test';
import assert from 'node:assert/strict';
import { querySnapshotSql, snapshotFeatures } from '../src/runtime/snapshot-sql.ts';
import { grantedDriverFeatures } from '@getdory/app-protocol';

const offer = { capabilities: ['data.scan', 'sql.query'], methods: ['snapshotSqlPage'] };
const features = snapshotFeatures(grantedDriverFeatures(offer, true));
const columns = [
    { name: 'id', type: 'BIGINT' },
    { name: 'split', type: 'VARCHAR' },
];
const query = (sql, read, tables = [{ table: 'records', version: 2 }], signal = new AbortController().signal) => querySnapshotSql(features, { sql, tables }, read, signal);

test('virtual SQL requires a host grant and a scalar snapshot provider, even for a forged declaration', async () => {
    const forged = { ...offer, methods: ['snapshotSqlPage', 'querySnapshotSql'] };
    const denied = snapshotFeatures(grantedDriverFeatures(forged, false));
    assert.deepEqual(denied.methods, []);
    assert.deepEqual(snapshotFeatures({ ...offer, methods: [] }).methods, []);
    assert.ok(features.methods.includes('querySnapshotSql'));
    await assert.rejects(querySnapshotSql(denied, {}, assert.fail, new AbortController().signal), /FORBIDDEN/);
});

test('scoped SQL reads every batch, pins secondary versions and preserves 64-bit IDs', async () => {
    const calls = [];
    const out = await query(
        "WITH matching AS (SELECT * FROM records WHERE split = 'test') SELECT a.id, b.split FROM matching a JOIN tags b USING(id)",
        async args => {
            calls.push(args);
            const { table, offset } = args;
            const rows =
                table === 'tags'
                    ? [
                          ['9007199254740993', 'apple'],
                          [42, 'pear'],
                      ]
                    : [
                          [42, 'train'],
                          ['9007199254740993', 'test'],
                      ];
            return { version: table === 'tags' ? 7 : 2, columns, total: 2, rows: [rows[offset]] };
        },
        [{ table: 'records', version: 2 }, { table: 'tags' }],
    );
    assert.deepEqual(out.rows, [['9007199254740993', 'apple']]);
    assert.equal(out.more, false);
    assert.deepEqual(
        calls.map(c => [c.table, c.version, c.offset]),
        [
            ['records', 2, 0],
            ['records', 2, 1],
            ['tags', undefined, 0],
            ['tags', 7, 1],
        ],
    );
    assert.deepEqual(out.sources, [
        { table: 'records', version: 2, count: 2 },
        { table: 'tags', version: 7, count: 2 },
    ]);
});
test('invalid statements, unknown relations, external reads and dynamic SQL fail before reading the source', async () => {
    let reads = 0;
    for (const sql of [
        'DROP TABLE records',
        'SELECT 1;SELECT 2',
        'SELECT * FROM missing',
        'SELECT * FROM information_schema.tables',
        "SELECT * FROM read_csv('outside.csv')",
        "SELECT * FROM query('SELECT 1')",
        "COPY records TO 'out.csv'",
        'SELECT * FROM duckdb_settings()',
        "SELECT current_setting('memory_limit')",
        "SELECT lower(current_setting('memory_limit')) FROM records",
        "SELECT repeat('abc',10000)",
        'WITH RECURSIVE t AS (SELECT 1 UNION ALL SELECT * FROM t) SELECT * FROM t',
    ])
        await assert.rejects(
            query(sql, () => {
                reads++;
            }),
            /INVALID_REQUEST/,
        );
    assert.equal(reads, 0);
});
test('ordinary aggregates, windows and filters are supported with bounded replies', async () => {
    const source = {
        version: 2,
        columns,
        total: 2,
        rows: [
            [1, 'test'],
            [2, 'TEST'],
        ],
    };
    const out = await query("SELECT lower(split), count(*), sum(id), row_number() OVER() FROM records WHERE split ILIKE '%tes%' GROUP BY 1", async () => source);
    assert.deepEqual(out.rows, [['test', '2', '3', '1']]);
    await assert.rejects(
        query('SELECT a.split FROM records a CROSS JOIN records b', async () => ({ ...source, total: 64, rows: Array(64).fill([1, 'x'.repeat(8192)]) })),
        /MESSAGE_TOO_LARGE/,
    );
});
test('no partial input, cross-version leakage or unbounded results', async () => {
    const sql = 'SELECT * FROM records';
    const data = { version: 2, columns, total: 1, rows: [[1, 'test']] };
    await assert.rejects(
        query(sql, async () => ({ ...data, version: 3 })),
        /INVALID_REQUEST/,
    );
    await assert.rejects(
        query(sql, async () => ({ ...data, total: 200001 })),
        /MESSAGE_TOO_LARGE/,
    );
    await assert.rejects(
        query(sql, async () => ({ ...data, rows: [] })),
        /INVALID_REQUEST/,
    );
    const result = await query(sql, async () => ({ ...data, total: 1001, rows: Array(1001).fill([1, 'train']) }));
    assert.equal(result.more, true);
    assert.equal(result.rows.length, 1000);
    const controller = new AbortController();
    await assert.rejects(
        query(
            sql,
            async () => {
                controller.abort();
                return data;
            },
            undefined,
            controller.signal,
        ),
        /CANCELLED/,
    );
});

test('the native toolbar can lower the row cap but cannot relax it', async () => {
    const query = limit =>
        querySnapshotSql(
            features,
            { tables: [{ table: 'records', version: 1 }], sql: 'SELECT * FROM records ORDER BY id', limit },
            async () => ({
                version: 1,
                columns,
                total: 2,
                rows: [
                    [1, 'a'],
                    [2, 'b'],
                ],
            }),
            new AbortController().signal,
        );
    const out = await query(1);
    assert.equal(out.rows.length, 1);
    assert.equal(out.more, true);
    for (const limit of [0, 1001, null, -1, 1.5]) await assert.rejects(query(limit), /INVALID_REQUEST/);
});

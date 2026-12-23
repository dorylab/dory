import assert from 'node:assert/strict';
import test from 'node:test';
import { createPool, type Pool, type RowDataPacket } from 'mysql2/promise';

import { readMySqlInstanceSnapshot } from '../../../../packages/drivers/src/database/mysql/capabilities/instance-diagnostics';
import { MYSQL_DIAGNOSTICS_LIMIT, type MySqlInstanceSnapshot } from '../../../../packages/drivers/src/types/instance-diagnostics';
import { assessMySqlDiagnostics, LONG_QUERY_SECONDS, LONG_TRANSACTION_SECONDS } from '../../lib/mysql-diagnostics-assessment';

function mockPool(respond: (sql: string) => unknown[]) {
    const calls: string[] = [];
    const connection = {
        reset: async () => {},
        query: async ({ sql }: { sql: string }) => {
            calls.push(sql);
            return [respond(sql)];
        },
        release: () => calls.push('release'),
        destroy: () => calls.push('destroy'),
    };
    return { pool: { getConnection: async () => connection } as unknown as Pool, calls };
}

test('bounds rows and distinguishes missing collection and permission from an empty sample', async () => {
    const session = { id: '123', db: null, command: 'Sleep', state: null, age: 0, info: 'not exposed' };
    const { pool, calls } = mockPool(sql => {
        if (sql.includes('VERSION()')) return [{ version: '8.0.46', vendor: 'MySQL Community Server', enabled: 1 }];
        if (sql.includes('performance_schema.threads')) return Array.from({ length: MYSQL_DIAGNOSTICS_LIMIT + 1 }, () => session);
        if (sql.includes('innodb_trx')) throw Object.assign(new Error('internal details'), { code: 'ER_SPECIFIC_ACCESS_DENIED_ERROR' });
        if (sql.includes('innodb_lock_waits')) return [];
        if (sql.includes('setup_instruments')) return [{ enabled: 'NO' }];
        assert.fail(`Unexpected diagnostic query: ${sql}`);
    });
    const snapshot = await readMySqlInstanceSnapshot(pool, new AbortController().signal);
    assert.equal(snapshot.sessions.status, 'available');
    if (snapshot.sessions.status === 'available') {
        assert.equal(snapshot.sessions.rows.length, MYSQL_DIAGNOSTICS_LIMIT);
        assert.equal(snapshot.sessions.truncated, true);
        assert.deepEqual(snapshot.sessions.rows[0], { id: '123', database: null, command: 'Sleep', state: null, seconds: 0 });
    }
    assert.deepEqual(snapshot.transactions, { status: 'permissionDenied' });
    assert.deepEqual(snapshot.rowLocks, { status: 'available', rows: [], truncated: false });
    assert.deepEqual(snapshot.metadataLocks, { status: 'notCollected' });
    assert.equal(calls.at(-1), 'release');
});

test('aborts sampling and discards the connection instead of returning it to the pool', async () => {
    const controller = new AbortController();
    const { pool, calls } = mockPool(sql => {
        if (sql.includes('VERSION()')) return [{ version: '8.0.46', vendor: 'MySQL Community Server', enabled: 1 }];
        controller.abort();
        return [];
    });
    await assert.rejects(readMySqlInstanceSnapshot(pool, controller.signal), { name: 'AbortError' });
    assert.equal(calls.at(-1), 'destroy');
    assert.ok(!calls.includes('release'));
});

function snapshot(overrides: Partial<MySqlInstanceSnapshot> = {}): MySqlInstanceSnapshot {
    const empty = { status: 'available', rows: [], truncated: false } as const;
    return {
        sampledAt: '2026-12-23T00:00:00Z',
        version: '8.0.46',
        sessions: { ...empty, rows: [] },
        transactions: { ...empty, rows: [] },
        rowLocks: { ...empty, rows: [] },
        metadataLocks: { ...empty, rows: [] },
        ...overrides,
    };
}

test('assessment ignores old sleep and daemon states, but flags long queries and correlates idle transactions', () => {
    const sessions = [
        { id: '5', database: null, command: 'Daemon', state: 'Waiting on empty queue', seconds: 138091 },
        { id: '226', database: null, command: 'Sleep', state: null, seconds: 120 },
        { id: '227', database: null, command: 'Query', state: 'executing', seconds: LONG_QUERY_SECONDS - 1 },
    ];
    assert.equal(assessMySqlDiagnostics(snapshot({ sessions: { status: 'available', rows: sessions, truncated: false } })).verdict, 'Clear');
    const result = assessMySqlDiagnostics(
        snapshot({
            sessions: { status: 'available', rows: [...sessions, { ...sessions[2], id: '229', command: 'Execute', seconds: LONG_QUERY_SECONDS }], truncated: false },
            transactions: {
                status: 'available',
                rows: [{ sessionId: '226', state: 'RUNNING', seconds: LONG_TRANSACTION_SECONDS, rowsLocked: '1', rowsModified: '0' }],
                truncated: false,
            },
        }),
    );
    assert.equal(result.verdict, 'Attention');
    assert.deepEqual(
        result.observed.map(({ tab, count }) => [tab, count]),
        [
            ['transactions', 1],
            ['sessions', 1],
        ],
    );
    assert.equal(result.idleLongTransactions, 1);
});

test('assessment distinguishes missing coverage and still reports visible lock waits', () => {
    const partial = snapshot({ sessions: { status: 'available', rows: [], truncated: true }, metadataLocks: { status: 'permissionDenied' } });
    const limited = assessMySqlDiagnostics(partial);
    assert.equal(limited.verdict, 'Limited');
    assert.deepEqual(limited.limited, ['sessions', 'metadataLocks']);
    const observed = assessMySqlDiagnostics({
        ...partial,
        rowLocks: {
            status: 'available',
            truncated: false,
            rows: [{ waitingId: '1', blockingId: '2', database: 'sample', table: 'orders', waitingMode: 'X', blockingMode: 'X', seconds: 0 }],
        },
    });
    assert.equal(observed.verdict, 'Attention');
    assert.equal(observed.observed[0]?.kind, 'RowLockFinding');
    assert.deepEqual(observed.limited, limited.limited);
});

const liveUrl = process.env.DORY_TEST_DIAGNOSTICS_MYSQL_URL;
test('reads visible diagnostics and links an InnoDB transaction to its session', { skip: !liveUrl, timeout: 20_000 }, async () => {
    const pool = createPool(liveUrl!);
    const client = await pool.getConnection();
    try {
        await client.query('START TRANSACTION READ ONLY');
        const [[{ id }]] = await client.query<RowDataPacket[]>('SELECT CAST(CONNECTION_ID() AS CHAR) AS id');
        await client.query('SELECT id FROM customers LIMIT 1');
        const snapshot = await readMySqlInstanceSnapshot(pool, AbortSignal.timeout(10_000));
        assert.match(snapshot.version, /^8\.0\./);
        assert.ok(snapshot.sessions.status === 'available' && snapshot.sessions.rows.some(row => row.id === id));
        assert.ok(snapshot.transactions.status === 'available' && snapshot.transactions.rows.some(row => row.sessionId === id));
        assert.equal(snapshot.rowLocks.status, 'available');
        assert.equal(snapshot.metadataLocks.status, 'available');
    } finally {
        await client.rollback().finally(() => client.release());
        await pool.end();
    }
});

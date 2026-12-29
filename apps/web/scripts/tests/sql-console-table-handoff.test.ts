import assert from 'node:assert/strict';
import test from 'node:test';

import { consumeSqlConsoleTableHandoff, writeSqlConsoleTableHandoff } from '@/lib/client/sql-console-handoff';

function installSessionStorage() {
    const values = new Map<string, string>();
    const storage: Storage = {
        get length() {
            return values.size;
        },
        clear: () => values.clear(),
        getItem: key => values.get(key) ?? null,
        key: index => [...values.keys()][index] ?? null,
        removeItem: key => void values.delete(key),
        setItem: (key, value) => void values.set(key, value),
    };
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage });
}

test.beforeEach(() => installSessionStorage());

test('quick-query handoff is connection-scoped and consumed exactly once', () => {
    writeSqlConsoleTableHandoff({
        connectionId: 'connection-1',
        kind: 'quick-query',
        target: {
            database: 'main',
            schema: 'public',
            tableName: 'public.orders',
            tableLabel: 'orders',
            unqualifiedTableName: 'orders',
        },
    });

    const handoff = consumeSqlConsoleTableHandoff('connection-1');
    assert.equal(handoff?.kind, 'quick-query');
    assert.equal(handoff?.connectionId, 'connection-1');
    assert.equal(handoff?.kind === 'quick-query' ? handoff.target.tableName : null, 'public.orders');
    assert.equal(consumeSqlConsoleTableHandoff('connection-1'), null);
});

test('handoff for another connection is discarded instead of replayed later', () => {
    writeSqlConsoleTableHandoff({ connectionId: 'connection-1', kind: 'new-query' });

    assert.equal(consumeSqlConsoleTableHandoff('connection-2'), null);
    assert.equal(consumeSqlConsoleTableHandoff('connection-1'), null);
});

test('generated SQL is a draft, distinct from auto-running quick query', () => {
    writeSqlConsoleTableHandoff({ connectionId: 'a', kind: 'generated-query', sql: 'SELECT 42' });
    const handoff = consumeSqlConsoleTableHandoff('a');
    assert.equal(handoff?.kind, 'generated-query');
    assert.equal(handoff.sql, 'SELECT 42');
    assert.equal(consumeSqlConsoleTableHandoff('a'), null);
});

test('Open Files hands the first selected table to the console only once', () => {
    writeSqlConsoleTableHandoff({ kind: 'open-table', connectionId: 'sales', database: 'workspace', tableName: 'report.sales', label: 'sales' });
    const handoff = consumeSqlConsoleTableHandoff('sales');
    assert.equal(handoff?.kind, 'open-table');
    assert.equal(handoff.tableName, 'report.sales');
    assert.equal(handoff.database, 'workspace');
    assert.equal(consumeSqlConsoleTableHandoff('sales'), null);
});

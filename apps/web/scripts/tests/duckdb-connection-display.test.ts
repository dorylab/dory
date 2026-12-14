import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConnectionListItem } from '@dory/shared/types/connections';

import { getConnectionLocationLabel } from '@/lib/connection/display';
import { DEMO_DUCKDB_CONNECTION_PATH, HACKER_NEWS_CONNECTION_PATH } from '@/lib/demo/connection-path';

function location(path: string | null, options?: Record<string, string>, database?: string) {
    return getConnectionLocationLabel({ type: 'duckdb', path, database, options: JSON.stringify(options) } as ConnectionListItem['connection']);
}

test('DuckDB cards show the bundled file name instead of a private demo URI or an empty host', () => {
    assert.equal(location(HACKER_NEWS_CONNECTION_PATH), 'Built-in hacker-news-demo.duckdb');
    assert.equal(location(DEMO_DUCKDB_CONNECTION_PATH), 'Built-in demo.duckdb');
});

test('DuckDB cards distinguish local databases, imported files and MotherDuck', () => {
    assert.equal(location(' /work/demo.duckdb '), '/work/demo.duckdb');
    assert.equal(location('/cache/temp.duckdb', { managedBy: 'local-files', mode: 'localFilesDataset', sourcePath: '/work/orders.csv' }), '/work/orders.csv');
    assert.equal(location(null, { mode: 'motherduck' }, 'sales'), 'md:sales');
    assert.equal(location(null, { mode: 'motherduck' }, 'md:sales?motherduck_token=secret'), 'md:sales');
    assert.equal(location(null, { mode: 'motherduck' }), 'MotherDuck');
});

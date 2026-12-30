// The archives are executable. Point these variables at trusted local builds only.
// Run from the repo root with prepared disposable fixtures (see docs/apps/work.md).
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const cases = [];
const env = process.env;
function remote(source, table, origin, queries, database = '') {
    const archive = env['DORY_TEST_' + source + '_ARCHIVE'];
    if (archive) cases.push({ archive: resolve(archive), fieldsEnv: 'DORY_TEST_' + source + '_FIELDS', table, database, origin, queries });
}
function local(source, directory, table, origin, queries) {
    const archive = env['DORY_TEST_' + source + '_ARCHIVE'];
    if (!archive) return;
    if (!env.DORY_APP_DATA_ROOT || !table) throw Error('Set DORY_APP_DATA_ROOT and the fixture table for ' + source);
    cases.push({ archive: resolve(archive), directory: resolve(env.DORY_APP_DATA_ROOT, directory), table, origin, queries });
}
const q = (method, args, count, extra = {}) => ({ method, args, count, replayable: true, ...extra });
const month = '2025-01',
    status = 'valid',
    database = 'shop',
    collection = 'orders',
    index = 'orders';
const revenue = { column: 'amount', value: 144000 },
    detail = { distinct: 'store', sum: { column: 'amount', value: 12000 } };

remote('MONGO', 'shop.orders', 'sampled', [
    q('aggregateTable', { database, collection, body: [{ $match: { status } }, { $group: { _id: '$month', amount: { $sum: '$amount' } } }, { $sort: { _id: 1 } }] }, 12, {
        sum: revenue,
        chart: { x: '_id', y: 'amount' },
    }),
    q('findTable', { database, collection, body: { filter: { month, status }, sort: { store: 1 } } }, 120, detail),
]);
remote('ELASTIC', index, 'declared', [
    q(
        'aggregateTable',
        {
            index,
            body: {
                size: 0,
                query: { term: { status } },
                aggs: { months: { terms: { field: 'month', size: 12, order: { _key: 'asc' } }, aggs: { amount: { sum: { field: 'amount' } } } } },
            },
        },
        12,
        { sum: revenue, chart: { x: 'key', y: 'amount' } },
    ),
    q('searchTable', { index, body: { query: { bool: { filter: [{ term: { month } }, { term: { status } }] } }, sort: [{ store: 'asc' }] } }, 120, detail),
]);
remote(
    'DATABEND',
    'orders',
    'declared',
    [
        q(
            'sqlRead_analyze',
            { database: 'dory_fixture', table: 'orders', groupBy: ['period'], measures: [{ op: 'sum', column: 'amount', as: 'revenue' }], filter: { status } },
            12,
            { sum: { column: 'revenue', value: 144000 }, chart: { x: 'period', y: 'revenue' } },
        ),
        q('sqlRead_rows', { database: 'dory_fixture', table: 'orders', columns: ['id', 'store', 'amount', 'precise', 'note'], filter: { period: month, status } }, 120, detail),
        q('executeSql', { database: 'dory_fixture', sql: "SELECT period, SUM(amount) AS revenue FROM orders WHERE status = 'valid' GROUP BY period ORDER BY period" }, 12, {
            sum: { column: 'revenue', value: 144000 },
            replayable: false,
        }),
    ],
    'dory_fixture',
);
const table = env.DORY_TEST_WEB_TABLE;
local('WEB', 'webdata', table, 'sampled', [q('snapshotRows', { table, pageSize: 8, latest: true }, 20, { distinct: 'title', chart: { x: 'title', y: 'score' } })]);
local('LANCE', 'lance', 'products', 'declared', [
    q('workQuery', { table: 'products', columns: ['id', 'name'], pageSize: 50 }, 123, { distinct: 'id' }),
    q('workSearch', { table: 'products', columns: ['id', 'name'], mode: 'vector', vectorColumn: 'vector', vector: [0, 0, 1], metric: 'l2', topK: 10 }, 10, {
        topK: 10,
        replayable: false,
        chart: { x: 'name', y: 'distance' },
    }),
]);

if (!cases.length) throw Error('Specify at least one DORY_TEST_<SOURCE>_ARCHIVE');
for (const entry of cases) {
    if (entry.fieldsEnv && !env[entry.fieldsEnv]) throw Error('Missing ' + entry.fieldsEnv);
}
const base = await mkdtemp(join(tmpdir(), 'app-analysis-'));
try {
    const plan = join(base, 'cases.json');
    await writeFile(plan, JSON.stringify(cases));
    execFileSync(process.execPath, ['--import', 'tsx', '--test', 'scripts/tests/plugin-analysis.live.test.ts'], {
        cwd: join(import.meta.dirname, '../../apps/web'),
        env: { ...env, DORY_TEST_ANALYSIS_PLAN: plan },
        stdio: 'inherit',
    });
} finally {
    await rm(base, { recursive: true, force: true });
}

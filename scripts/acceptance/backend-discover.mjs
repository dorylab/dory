// node --import tsx scripts/acceptance/backend-discover.mjs path/to/discover.doryapp
// Use DORY_DISCOVER_<ENGINE>_PORT only for a disposable, loopback-bound instance.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { x } from 'tar';
import { dataOperation, loadBundle, runBackend } from '@dory/app-host/backend';
import { compileAppQuery, executeAppQuery } from '@dory/drivers/connection-app';
import { manifestSchema } from '@getdory/app-protocol';
import { drivers, fixture, start } from '../../packages/drivers/scripts/tests/connection-app-fixture.ts';

const file = process.argv[2] ?? process.env.DORY_DISCOVER_ARCHIVE;
assert.ok(file, 'Pass a Discover .doryapp archive or set DORY_DISCOVER_ARCHIVE');

test('packaged Discover runs six QuickJS handlers on 10,000 events per engine', async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'dory-discover-bundle-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const paths = new Set(['dory.manifest.json', 'backend/index.js', 'backend/contract.json']);
    await x({ cwd, file, strict: true, filter: (path, entry) => entry.type === 'File' && paths.has(path) });
    const manifest = manifestSchema.parse(JSON.parse(await readFile(join(cwd, 'dory.manifest.json'), 'utf8')));
    assert.equal(manifest.id, 'dory.discover');
    const bundle = await loadBundle(cwd, manifest);
    for (const driver of drivers) {
        const port = Number(process.env['DORY_DISCOVER_' + driver.toUpperCase() + '_PORT']);
        await t.test(driver, { skip: driver !== 'duckdb' && !port }, async t => {
            assert.ok(manifest.target.drivers.includes(driver));
            const { connection, config, columns } = await fixture(t, driver, port);
            const range = { viewId: randomUUID(), from: start, to: start + 2_500_000 };
            const session = { manifest, sessionId: randomUUID(), connection: { id: driver, driverId: driver, name: 'OTel' }, capabilities: manifest.permissions, methods: [] };
            const query = async ({ method, params }) => {
                if (method === 'listViews') return [{ id: range.viewId, version: 1, name: 'OTel', config }];
                assert.ok(method === 'query' || method === 'aggregate');
                assert.equal(params.viewId, range.viewId);
                const result = await executeAppQuery(connection, compileAppQuery(driver, config, columns, params));
                return JSON.parse(JSON.stringify(result, (_, value) => (typeof value === 'bigint' ? String(value) : value)));
            };
            const logs = (method, input, viewId = 'discover') =>
                runBackend({
                    manifest,
                    bundle,
                    features: session,
                    connection: session.connection,
                    scope: session.sessionId,
                    call: { viewId, method, input, stream: false },
                    signal: AbortSignal.timeout(30000),
                    operation: (name, args) => dataOperation(session, name, args, query, () => assert.fail('Discover cannot invoke a native driver')),
                });
            await assert.rejects(logs('searchEvents', { ...range, sql: 'SELECT 1' }), /INVALID_INPUT/);
            await assert.rejects(logs('searchEvents', range, 'unknown'), /FORBIDDEN/);
            const first = await logs('searchEvents', { ...range, attributes: ['attributes'] });
            assert.equal(first.rows.length, 100);
            assert.ok(first.fields.some(item => item.field.join('/') === 'attributes/http.route'));
            const second = await logs('searchEvents', { ...range, cursor: first.nextCursor });
            assert.equal(new Set([...first.rows, ...second.rows].map(row => row.id)).size, 200);
            assert.equal((await logs('getHistogram', range)).total, 10000);
            assert.equal((await logs('getHistogram', { ...range, keyword: '中文' })).total, 1000);
            assert.equal((await logs('getTopValues', { ...range, field: ['service'] }))[0].count, 2500);
            const event = first.rows.find(row => row.trace_id);
            const anchor = Object.fromEntries(['id', 'trace_id', 'service', '__dory_time'].map(k => [k, String(event[k])]));
            const related = { viewId: range.viewId, version: 1, anchor };
            assert.equal((await logs('getSameTrace', related)).rows.length, 8);
            assert.equal((await logs('getSurroundingLogs', { ...related, direction: 'before' })).rows.length, 20);
            assert.equal(await logs('findLatestEvent', { viewId: range.viewId }), range.to - 1000);
        });
    }
});

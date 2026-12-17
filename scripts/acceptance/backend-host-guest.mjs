// Runs only inside backend-host-linux.mjs's disposable Docker container.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { connectHost, dataOperation } from '@dory/app-host/client';

const read = file => readFileSync('/verify/' + file);
const { entries, range, config, retrieval } = JSON.parse(read('input.json'));
const [discover, studio] = entries;
for (const entry of entries) {
    assert.equal(entry.arch, process.arch);
    assert.equal(entry.platform, process.platform);
}
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const tls = createServer({ key: read('key.pem'), cert: read('cert.pem') });
tls.listen(0, '127.0.0.1');
await once(tls, 'listening');
const url = 'https://127.0.0.1:' + tls.address().port;
const apps = entries.map((entry, index) => ({ ...entry, url: url + '/archive-' + index, screenshot: undefined }));
const body = Buffer.from(JSON.stringify({ schemaVersion: 2, revision: 1, apps }));
const signature = sign(null, body, privateKey).toString('base64');
tls.on('request', (req, res) => {
    if (req.url === '/catalog.json') return res.end(body);
    if (req.url === '/catalog.json.sig') return res.end(signature);
    if (['/archive-0', '/archive-1'].includes(req.url)) return createReadStream(req.url).pipe(res);
    res.writeHead(404).end();
});
const worker = fork('/verify/host.mjs', ['/tmp/dory'], {
    env: {
        DORY_APP_CATALOG_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
        DORY_APP_CATALOG_URL: url + '/catalog.json',
        NODE_EXTRA_CA_CERTS: '/verify/cert.pem',
    },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
});
const lines = createInterface({ input: process.stdin });
const responses = lines[Symbol.asyncIterator]();
const admin = 'installer';
const scope = { organizationId: 'alpha', userId: 'user' };
try {
    const [{ token }] = await Promise.race([
        once(worker, 'message'),
        once(worker, 'exit').then(() => {
            throw Error('Host exited during startup');
        }),
    ]);
    const host = connectHost('/tmp/dory/run/host.sock', token);
    assert.equal((await host.catalog()).length, 2);
    async function install(entry) {
        console.error('Installing', entry.id, entry.version, process.arch);
        await host.manage('install', entry.id, admin);
        const started = Date.now();
        while (Date.now() - started < 65000) {
            const { probe, installed, failures } = await host.list(admin);
            assert.equal(failures[entry.id], undefined);
            if (probe) {
                const prefix = '/dory-app/' + entry.id + '/' + entry.version;
                process.stdout.write(JSON.stringify({ type: 'probe', prefix, paths: probe.paths }) + '\n');
                for (;;) {
                    const request = JSON.parse((await responses.next()).value);
                    if (request.ready) break;
                    const asset = await host.asset(entry.id, entry.version, request.path, admin);
                    if (asset) assert.equal(asset.staged, true);
                    process.stdout.write(JSON.stringify(asset ? { type: asset.type, body: readFileSync(asset.path, 'base64') } : null) + '\n');
                }
                await host.probe(admin, probe.token, true);
            }
            const active = installed.find(app => app.manifest.id === entry.id);
            if (active) {
                assert.ok(active.enabled && active.activationId);
                for (const path of ['/backend/index.js', '/backend/contract.json', '/driver/index.cjs', '/dory.config.json', '/shared/contract.ts'])
                    assert.equal(await host.asset(entry.id, entry.version, path), null);
                return active;
            }
            await sleep(75);
        }
        throw Error('App installation timed out');
    }
    function invoke(active, session, viewId, method, input, ai) {
        const check = async () => {
            if (session.manifest.type === 'datasource') await host.session(scope, session.sessionId);
        };
        const query = async call => {
            if (call.method === 'listViews') return [{ id: range.viewId, version: 1, name: 'Sample', config }];
            process.stdout.write(JSON.stringify(call) + '\n');
            return JSON.parse((await responses.next()).value);
        };
        return host.backend(
            { ...scope, session, activation: active.activationId, call: { method, input, viewId, stream: false } },
            {
                check,
                signal: AbortSignal.timeout(30000),
                event: async () => assert.fail('Unexpected stream event'),
                operation(name, args) {
                    const driver = call => host.call(scope, session.sessionId, randomUUID(), call);
                    if (ai && name.startsWith('ai.')) return ai(method, name, args, driver);
                    return dataOperation(session, name, args, query, driver);
                },
            },
        );
    }
    const active = await install(discover);
    const session = {
        manifest: active.manifest,
        sessionId: randomUUID(),
        connection: { id: 'duckdb', driverId: 'duckdb', name: 'Sample' },
        capabilities: discover.permissions,
        methods: [],
    };
    const logs = (method, input) => invoke(active, session, 'discover', method, input);
    await assert.rejects(logs('searchEvents', { ...range, sql: 'SELECT 1' }), /INVALID_INPUT/);
    await assert.rejects(invoke(active, session, 'unknown', 'searchEvents', range), /FORBIDDEN/);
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
    await host.manage('disable', discover.id, admin);
    await assert.rejects(logs('getHistogram', range), /APP_DISABLED/);
    await host.manage('enable', discover.id, admin);
    await assert.rejects(logs('getHistogram', range), /SESSION_CLOSED/);
    await host.manage('uninstall', discover.id, admin);
    await install(discover);
    console.error('Discover verified with DuckDB 10k');
    const native = await install(studio);
    async function open(directory, page = 'datasets') {
        return host.open({
            ...scope,
            directory: '/verify/' + directory,
            fingerprint: 'temporary',
            sqlRead: false,
            page,
            connection: {
                id: 'app_' + directory,
                appId: studio.id,
                appName: studio.name,
                name: 'Sample ' + directory,
                driverId: studio.driverId,
                configVersion: 1,
            },
        });
    }
    if (retrieval) {
        const { verifyRetrieval } = await import('./backend-host-retrieval.mjs');
        const search = await open('search');
        await verifyRetrieval(host, scope, search, (method, input, ai) => invoke(native, search, 'datasets', method, input, ai));
    }
    const a = await open('A');
    const b = await open('B');
    const table = 'products';
    const fetch = (method, input) => invoke(native, a, 'datasets', method, input);
    assert.ok((await fetch('listDatasets', {})).includes(table));
    const ids = [];
    for (const offset of [0, 50, 100]) {
        const page = await fetch('getDatasetPage', { table, offset });
        if (offset === 0) {
            assert.match(page.rows[0].thumbnail, /^data:image\/png;base64,/);
            assert.equal(page.rows[1].thumbnail, null);
            assert.equal(page.rows[2].thumbnail.mime, null);
        }
        ids.push(...page.rows.map(row => Number(row.id)));
    }
    assert.deepEqual(
        ids,
        Array.from({ length: 123 }, (_, i) => i + 1),
    );
    const page = await invoke(native, b, 'datasets', 'getDatasetPage', { table, offset: 0 });
    assert.equal(Number(page.rows[0].id), 1001);
    const record = await fetch('getRecordDetails', { table, offset: 0, columns: ['name', 'vector'] });
    assert.equal(record.name, 'Product 001');
    assert.deepEqual(record.vector, [0, 0, 1]);
    const similar = await fetch('findSimilar', { table, offset: 0 });
    assert.deepEqual(
        similar.map(item => Number(item.row.id)),
        Array.from({ length: 10 }, (_, i) => i + 2),
    );
    assert.deepEqual(
        similar.map(item => item.distance),
        Array.from({ length: 10 }, (_, i) => (i + 1) ** 2),
    );
    // The app may expose this method on another page. A caller cannot borrow that page's authority.
    await assert.rejects(invoke(native, a, 'versions', 'getVersions', { table }), /FORBIDDEN|SESSION_CLOSED/);
    const history = await open('A', 'versions');
    const versions = await invoke(native, history, 'versions', 'getVersions', { table });
    assert.ok(versions.length >= 2);
    await assert.rejects(host.session({ ...scope, organizationId: 'outside' }, a.sessionId), /SESSION_CLOSED/);
    await host.manage('disable', studio.id, admin);
    await assert.rejects(host.session(scope, a.sessionId), /SESSION_CLOSED/);
    await host.manage('uninstall', studio.id, admin);
    await host.manage('uninstall', discover.id, admin);
    assert.deepEqual((await host.list()).installed, []);
    console.error('LanceDB Studio verified with 123 rows, 2 connections, 10 neighbors and versions');
} finally {
    lines.close();
    process.stdin.destroy();
    tls.close();
    if (worker.connected) worker.disconnect();
}

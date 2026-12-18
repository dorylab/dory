// Exercise packaged local drivers against disposable containers only.
// node --import tsx scripts/acceptance/remote-datasources.mjs <es-dist/local> <mongo-dist/local>
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createAppService } from '../../packages/app-host/src/server/service.ts';

const docker = async (...args) => (await promisify(execFile)('docker', args)).stdout.trim();
const [esDir, mongoDir] = process.argv.slice(2);
assert(esDir && mongoDir, 'Pass both reviewed local package directories');
const storage = await mkdtemp(join(await realpath(tmpdir()), 'dory-remote-'));
const driver = fileURLToPath(new URL('../../apps/web/dist-scripts/app-host/driver.mjs', import.meta.url));
const service = await createAppService(
    storage,
    { url: '', publicKey: '' },
    driver,
    () => {
        throw Error('Offline');
    },
    process.platform === 'darwin' ? 'desktop' : 'server',
);
const { api } = service;
const scope = { userId: 'admin', organizationId: 'sandbox' };
const actor = { ...scope, loginId: 'test' };
async function install(dir) {
    const {
        apps: [entry],
    } = JSON.parse(await readFile(join(dir, 'catalog-entry.json'), 'utf8'));
    const bytes = await readFile(join(dir, basename(entry.url)));
    const token = await api.startImport('archive', actor);
    for (let offset = 0; offset < bytes.length; offset += 1024 * 1024) await api.importChunk(token, 'package.doryapp', offset, bytes.subarray(offset, offset + 1024 * 1024), actor);
    const { manifest } = await api.prepareImport(token, actor);
    await api.approveImport(token, true, actor);
    for (let i = 0; i < 300; i++) {
        const snap = await api.list('admin');
        if (snap.failures[manifest.id]) throw Error(snap.failures[manifest.id]);
        if (snap.probe) {
            assert.equal(snap.probe.apiVersion, 2);
            await api.probe('admin', snap.probe.token, true);
        }
        if (snap.installed.some(app => app.manifest.id === manifest.id)) return manifest;
        await wait(50);
    }
    throw Error('Installation timed out');
}
async function seed(id, es, endpoint) {
    if (!es) {
        await docker(
            'exec',
            id,
            'mongosh',
            '--quiet',
            '--eval',
            `db.getSiblingDB('shop').orders.insertMany(Array.from({length:123},(_,n)=>({n,status:n%2?'paid':'pending',amount:NumberDecimal('3.50'),long:NumberLong('902000000000000900'),created:new Date()})))`,
        );
        return;
    }
    const count = process.env.DORY_TEST_MILLION === '1' ? 1_000_000 : 10025;
    for (let start = 0; start < count; start += 5000) {
        let body = '';
        for (let i = start; i < Math.min(start + 5000, count); i++)
            body += JSON.stringify({ index: { _index: 'logs', _id: String(i) } }) + '\n' + JSON.stringify({ service: i % 2 ? 'api' : 'web', n: i }) + '\n';
        const res = await fetch(endpoint + '/_bulk', { method: 'POST', headers: { 'Content-Type': 'application/x-ndjson' }, body });
        assert.equal((await res.json()).errors, false);
    }
    assert((await fetch(endpoint + '/logs/_refresh', { method: 'POST' })).ok);
}
async function exercise(manifest, image, es) {
    const id = await docker(
        'run',
        '-d',
        '--rm',
        '-p',
        '127.0.0.1::' + (es ? 9200 : 27017),
        ...(es ? ['-e', 'discovery.type=single-node', '-e', 'xpack.security.enabled=false', '-e', 'ES_JAVA_OPTS=-Xms512m -Xmx512m'] : []),
        image,
    );
    try {
        const port = (await docker('port', id, es ? '9200' : '27017')).split(':').at(-1);
        const endpoint = 'http://127.0.0.1:' + port;
        const remote = { privateNetwork: 'true', timeout: '3', ...(es ? { endpoint, auth: 'None' } : { mode: 'URI', uri: 'mongodb://127.0.0.1:' + port + '/shop' }) };
        const { id: appId } = manifest;
        const probe = () => api.test({ organizationId: scope.organizationId, appId, remote });
        for (let i = 0; i < 90; i++) {
            try {
                await probe();
                break;
            } catch (e) {
                if (i === 89) throw e;
                await wait(1000);
            }
        }
        await seed(id, es, endpoint);
        const connection = { id: 'app_' + appId, appId, driverId: manifest.driver.id, appName: manifest.name, name: 'fixture', configVersion: 1 };
        const session = await api.open({ ...scope, remote, connection, fingerprint: 'test', sqlRead: false, page: 'home' });
        assert(!JSON.stringify(session).includes('127.0.0.1'));
        const { sessionId } = session;
        const invoke = (method, args = {}) => api.call(scope, sessionId, 'query', { method: 'invoke', params: { method, args } });
        const base = es ? { index: 'logs' } : { database: 'shop', collection: 'orders' };
        const table = es ? 'logs' : 'shop.orders';
        const call = (method, params) => api.call(scope, sessionId, 'query', { method, params });
        assert((await call('listTables', {})).includes(table));
        assert((await call('describeTable', { table })).length);
        assert.equal((await call('scan', { table, limit: 10 })).rows.length, 10);
        let result = await invoke(es ? 'search' : 'find', {
            ...base,
            body: es ? { size: 200, sort: [{ n: 'asc' }], aggs: { services: { terms: { field: 'service.keyword' } } } } : { sort: { n: 1 } },
        });
        if (es) {
            assert.equal(result.aggregations.services.buckets.length, 2);
            await invoke('getSettings', base);
            await assert.rejects(invoke('search', { ...base, body: { query: { script: {} } } }), /INVALID_QUERY/);
        } else {
            assert.equal(result.rows[0].long.$numberLong, '902000000000000900');
            assert.equal(result.rows[0].amount.$numberDecimal, '3.50');
            assert.equal((await invoke('aggregate', { ...base, body: [{ $group: { _id: '$status', count: { $sum: 1 } } }] })).rows.length, 2);
            assert((await invoke('listIndexes', base)).length);
            assert.equal((await invoke('inferSchema', base)).sampleSize, 100);
            await assert.rejects(invoke('aggregate', { ...base, body: [{ $out: 'blocked' }] }), /INVALID_QUERY/);
        }
        const ids = new Set();
        while (true) {
            result.rows.forEach(row => {
                const key = JSON.stringify(row._id);
                assert(!ids.has(key));
                ids.add(key);
            });
            if (!result.cursor || ids.size >= 10200) break;
            result = await invoke('nextPage', { cursor: result.cursor });
        }
        assert.equal(ids.size, es ? (process.env.DORY_TEST_MILLION === '1' ? 10200 : 10025) : 123);
        await api.revoke({ organizationId: scope.organizationId });
        await assert.rejects(api.session(scope, sessionId), /SESSION_CLOSED/);
        console.log(image, ids.size, 'distinct documents verified');
    } finally {
        await docker('rm', '-f', id);
    }
}
try {
    await api.setNativeTrust(true);
    for (const [dir, es, images] of [
        [esDir, true, ['docker.elastic.co/elasticsearch/elasticsearch:8.17.4', 'docker.elastic.co/elasticsearch/elasticsearch:9.0.1']],
        [mongoDir, false, ['mongo:7', 'mongo:8']],
    ]) {
        const manifest = await install(dir);
        for (const image of images) await exercise(manifest, image, es);
        for (const action of ['disable', 'enable', 'uninstall']) await api.manage(action, manifest.id, 'admin');
    }
} finally {
    await service.stop();
    await rm(storage, { recursive: true, force: true });
}

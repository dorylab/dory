import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
    checkedRemote,
    checkedRemoteConnection,
    remoteFieldsOf,
    localizedViewTitle,
    authorizeCall,
    canOpenSessionView,
    canOpenView,
    commonFeatures,
    getAvailableBuiltinViews,
    grantedDriverFeatures,
    hasSnapshotConsole,
    manifestSchema,
    supportsStandalone,
} from '../dist/index.js';

const root = fileURLToPath(new URL('../../../tests/fixtures/apps/memory', import.meta.url));
const read = (dir, name = 'dory.manifest.json') => JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
const base = read(root);

test('reject incompatible or ambiguous contributions', () => {
    assert.equal(manifestSchema.parse(read(root, 'dory.composed.manifest.json')).workspace.mode, 'composed');
    for (const patch of [
        { type: 'connection' },
        { type: 'unknown' },
        { driver: undefined },
        { permissions: ['schema.read'] },
        { apiVersion: 2 },
        { driver: { ...base.driver, capabilities: ['schema.read', 'schema.read'] } },
        { id: '../outside' },
        { hostApi: 2 },
        { driver: { ...base.driver, entry: '../main.cjs' } },
        { workspace: { ...base.workspace, views: [...base.workspace.views, base.workspace.views[0]] } },
        { workspace: { ...base.workspace, defaultView: 'missing' } },
        { ui: { root: 'driver', entry: '/' } },
    ])
        assert.throws(() => manifestSchema.parse({ ...base, ...patch }));
});
test('intersect driver and session, reject unknown calls, cap rows', () => {
    const allowed = commonFeatures(base.driver, { capabilities: ['data.scan', 'sql.query'], methods: ['notDeclared'] });
    assert.deepEqual(allowed, { capabilities: ['data.scan'], methods: [] });
    assert.equal(canOpenView({ id: 'sql', builtin: 'dory.sql-console' }, allowed, true), false);
    assert.equal(canOpenView({ id: 'sql', builtin: 'dory.sql-console' }, { ...allowed, capabilities: ['sql.query'] }, true), true);
    const sql = { capabilities: ['sql.query', 'data.scan'], methods: [] };
    assert.deepEqual(grantedDriverFeatures(sql, false).capabilities, ['data.scan']);
    assert.deepEqual(grantedDriverFeatures(sql, true).capabilities, sql.capabilities);
    const scan = { method: 'scan', params: { table: 'notes' } };
    assert.equal(authorizeCall(allowed, scan).params.limit, 50);
    for (const bad of [
        { method: 'invoke', params: { method: 'notDeclared', args: {} } },
        { method: 'listTables', params: {} },
        { ...scan, params: { table: 'notes', limit: 201 } },
        { method: 'open', params: {} },
    ])
        assert.throws(() => authorizeCall(allowed, bad));
});

test('native views follow host order and require both a binding and all negotiated features', () => {
    const sql = { id: 'customName', builtin: 'dory.sql-console' };
    const capabilities = ['catalog.list', 'schema.read', 'data.scan', 'sql.query'];
    const methods = ['querySnapshotSql', 'snapshotSqlPage', 'describeSnapshot'];
    const manifest = manifestSchema.parse({
        ...base,
        driver: { ...base.driver, capabilities, methods: ['snapshotSqlPage', 'describeSnapshot'] },
        workspace: { ...base.workspace, mode: 'composed', views: [...base.workspace.views, sql] },
    });
    const session = { manifest, capabilities, methods };
    assert.deepEqual(getAvailableBuiltinViews(session), ['dory.sql-console', 'dory.explorer']);
    assert.ok(canOpenSessionView(sql, session));
    assert.deepEqual(getAvailableBuiltinViews({ ...session, capabilities: capabilities.filter(c => c !== 'schema.read') }), ['dory.sql-console']);
    for (const restricted of [
        { ...session, manifest: base },
        ...methods.map(removed => ({ ...session, methods: methods.filter(m => m !== removed) })),
        ...['catalog.list', 'data.scan', 'sql.query'].map(removed => ({ ...session, capabilities: capabilities.filter(c => c !== removed) })),
    ]) {
        assert.equal(hasSnapshotConsole(restricted), false);
        assert.equal(canOpenSessionView(sql, restricted), false);
        assert.ok(!getAvailableBuiltinViews(restricted).includes(sql.builtin));
    }
    assert.deepEqual(getAvailableBuiltinViews({ ...session, capabilities: ['sql.query'] }), []);
});

const packages = [[root, '/a', '/b']];
if (process.env.DORY_CONTRACT_APP) {
    const dir = path.resolve(process.env.DORY_CONTRACT_APP);
    packages.push([path.join(dir, '.dory/build'), path.join(dir, 'fixtures/data'), path.join(dir, 'fixtures/secondary')]);
}
for (const [dir, a, b] of packages)
    test('external read-only driver contract ' + path.basename(dir), async () => {
        const { driver } = manifestSchema.parse(read(dir));
        const api = createRequire(import.meta.url)(path.join(dir, driver.entry));
        const signal = new AbortController().signal;
        assert.equal((await api.hello()).protocolVersion, 1);
        const ids = [];
        for (const directory of [a, b]) {
            await api.test({ directory }, signal);
            const conn = await api.open({ directory }, signal);
            try {
                const features = commonFeatures(driver, await conn.capabilities());
                assert.ok(features.capabilities.includes('data.scan'));
                const tables = await conn.listTables({}, signal);
                let rows = [];
                for (const table of tables) {
                    const cols = await conn.describeTable({ table }, signal);
                    const primary = cols.find(c => c.name === 'id');
                    if (!primary) continue;
                    const candidate = [];
                    for (let i = 0; i < 3; i++) {
                        const page = await conn.scan({ table, columns: ['id'], offset: candidate.length, limit: 50 }, signal);
                        assert.ok(page.rows.length <= 50);
                        for (const row of page.rows) {
                            assert.deepEqual(Object.keys(row), ['id']);
                            candidate.push(row.id);
                        }
                        assert.equal(page.nextOffset, candidate.length);
                        if (!page.hasMore) break;
                    }
                    if (candidate.length >= 120) {
                        rows = candidate;
                        break;
                    }
                }
                assert.ok(rows.length >= 120);
                assert.equal(new Set(rows).size, rows.length);
                ids.push(rows);
            } finally {
                await conn.close();
            }
        }
        assert.equal(ids[0].filter(id => ids[1].includes(id)).length, 0);
    });

test('local page titles follow the requested language and never override built-ins', () => {
    const fixture = structuredClone(base);
    const page = fixture.workspace.views.find(view => 'path' in view);
    assert.equal(localizedViewTitle(page, 'es'), page.title);
    page.titleI18n = { zh: '数据集', ja: 'データセット' };
    manifestSchema.parse(fixture);
    assert.equal(localizedViewTitle(page, 'zh-CN'), '数据集');
    assert.equal(localizedViewTitle(page, 'ja_JP'), 'データセット');
    assert.equal(localizedViewTitle(page, 'es-ES'), page.title);
    for (const bad of [{ it: 'Altro' }, { zh: '  ' }, { ja: 'x'.repeat(121) }, { es: 1 }]) {
        page.titleI18n = bad;
        assert.throws(() => manifestSchema.parse(fixture));
    }
    delete page.titleI18n;
    fixture.workspace.views.push({ id: 'extra', builtin: 'dory.sql-console', titleI18n: { zh: '测试' } });
    assert.throws(() => manifestSchema.parse(fixture));
});

test('v2 remote driver fields are conditional, bounded and mutually exclusive with directory access', () => {
    const fields = [
        { key: 'mode', label: 'Mode', kind: 'select', required: true, options: ['Basic', 'None'] },
        { key: 'secret', label: 'Password', kind: 'password', required: true, when: { key: 'mode', value: 'Basic' } },
    ];
    const app = { ...base, apiVersion: 2, driver: { ...base.driver, fields } };
    const parsed = remoteFieldsOf(manifestSchema.parse(app));
    assert.throws(() => manifestSchema.parse({ ...app, apiVersion: 1 }));
    assert.throws(() => manifestSchema.parse({ ...app, driver: { ...app.driver, fields: fields.concat(fields) } }));
    assert.throws(() => checkedRemote(parsed, { mode: 'Other' }));
    assert.throws(() => checkedRemote(parsed, { mode: 'Basic' }));
    assert.deepEqual(checkedRemote(parsed, { mode: 'None', secret: 'old', directory: '/tmp' }), { remote: { mode: 'None' } });
    assert.deepEqual(checkedRemote(parsed, { mode: 'Basic', secret: 'kept' }), { remote: { mode: 'Basic', secret: 'kept' } });
});

test('browser destinations require explicit driver opt-in, distinct IDs and exact HTTPS origins', () => {
    const site = { id: 'reports', home: 'https://reports.example.test/', login: 'https://login.example.test/start', resourceOrigins: ['https://assets.example.test'] };
    const driver = { ...base.driver, methods: ['browserSession', 'collectWithBrowser'], browserSites: [site] };
    const accepts = patch => manifestSchema.safeParse({ ...base, driver: { ...driver, ...patch } }).success;
    assert.equal(accepts({}), true);
    assert.equal(accepts({ browserSites: undefined }), true);
    assert.equal(accepts({ methods: ['collectWithBrowser'] }), false);
    assert.equal(accepts({ methods: ['browserSession'] }), false);
    assert.equal(accepts({ capabilities: [] }), false);
    assert.equal(accepts({ browserSites: [site, site] }), false);
    assert.equal(accepts({ browserSites: [{ ...site, login: site.home }] }), false);
    assert.equal(accepts({ browserSites: [{ ...site, script: 'ignored' }] }), false);
    for (const home of [
        'http://reports.example.test/',
        'file:///tmp/reports',
        'https://localhost/',
        'https://reports.local/',
        'https://127.0.0.1/',
        'https://[::1]/',
        'https://user@reports.example.test/',
        'https://reports.example.test:8080/',
        'https://reports.example.test/?redirect=elsewhere',
        'https://reports.example.test/#fragment',
    ])
        assert.equal(accepts({ browserSites: [{ ...site, home }] }), false, home);
    for (const origin of ['https://*.example.test', 'https://assets.example.test/path', 'http://example.test', 'https://127.0.0.1', 'https://host.localhost']) {
        assert.equal(accepts({ browserSites: [{ ...site, resourceOrigins: [origin] }] }), false, origin);
    }
    const call = { method: 'invoke', params: { method: 'collectWithBrowser', args: { site: site.id } } };
    assert.throws(() => authorizeCall(driver, { ...call, context: { browser: { site: site.id, endpoint: 'other' } } }));
});

test('standalone workspaces require directory storage and an explicit flag or both Web Data identifiers', () => {
    const workspace = { ...base.workspace, standalone: true };
    assert.equal(supportsStandalone(manifestSchema.parse(base)), false);
    assert.equal(supportsStandalone(manifestSchema.parse({ ...base, workspace })), true);
    const remote = { ...base.driver, fields: [{ key: 'remote', kind: 'remote', required: true }] };
    assert.equal(manifestSchema.safeParse({ ...base, workspace, driver: remote }).success, false);
    for (const version of ['0.4.1', '0.5.0']) {
        const data = { ...base, version, id: 'local.opencli-studio', driver: { ...base.driver, id: 'local-opencli-studio' } };
        assert.equal(supportsStandalone(manifestSchema.parse(data)), true);
        assert.equal(supportsStandalone(manifestSchema.parse({ ...data, id: base.id })), false);
        assert.equal(supportsStandalone(manifestSchema.parse({ ...data, driver: base.driver })), false);
        assert.equal(supportsStandalone(manifestSchema.parse({ ...data, workspace: { ...workspace, standalone: false } })), false);
    }
});

test('managed networking requires a declared HTTP endpoint and accepts certificate contents only', () => {
    const remote = { endpoint: 'https://bend.fixture.invalid' };
    const fields = [{ key: 'endpoint', label: 'Endpoint', kind: 'text', required: true }];
    const app = { ...base, apiVersion: 2, driver: { ...base.driver, fields } };
    const network = { tls: { caCertificateContent: 'pem' } };
    assert.throws(() => checkedRemoteConnection(manifestSchema.parse(app), remote, network), /INVALID_REQUEST/);
    assert.throws(() => manifestSchema.parse({ ...app, driver: { ...app.driver, httpEndpoint: 'missing' } }));
    const manifest = manifestSchema.parse({ ...app, driver: { ...app.driver, httpEndpoint: 'endpoint' } });
    assert.deepEqual(checkedRemoteConnection(manifest, remote), { remote });
    assert.deepEqual(checkedRemoteConnection(manifest, remote, network), { remote, network });
    for (const tls of [{ caCertificatePath: '/tmp/ca' }, { clientPrivateKeyContent: 'key' }, { rejectUnauthorized: false }]) {
        assert.throws(() => checkedRemoteConnection(manifest, remote, { tls }), /INVALID_REQUEST/);
    }
});

test('record operations grant reads separately and only the host can authorize one versioned mutation', () => {
    const features = { capabilities: ['data.query', 'data.insert', 'data.update', 'data.delete'], methods: [] };
    const read = grantedDriverFeatures(features, true, false);
    assert.deepEqual(read.capabilities, ['data.query']);
    assert.equal(authorizeCall(read, { method: 'query', params: { table: 'notes' } }).params.limit, 20);
    for (const params of [{ limit: 51 }, { id: 1, filter: {} }, { version: 1 }, { workWrite: true }, { filter: { id: { $gt: 0 } } }])
        assert.throws(() => authorizeCall(read, { method: 'query', params: { table: 'notes', ...params } }));
    const table = 'notes',
        id = 4,
        values = { flag: false },
        version = 2;
    for (const call of [
        { method: 'insert', params: { table, id, values } },
        { method: 'update', params: { table, id, values, version } },
        { method: 'delete', params: { table, id, version } },
    ]) {
        assert.throws(() => authorizeCall(features, call, true), /FORBIDDEN/);
        assert.throws(() => authorizeCall(read, call, false, true), /FORBIDDEN/);
        assert.deepEqual(authorizeCall(features, call, false, true), call);
        assert.throws(() => authorizeCall(features, { ...call, params: { ...call.params, workWrite: true } }, false, true));
    }
    const snapshots = { ...features, capabilities: [...features.capabilities, 'data.snapshots'] };
    const insert = { method: 'insert', params: { table, version, values } };
    assert.throws(() => authorizeCall(features, insert, false, true));
    assert.deepEqual(authorizeCall(snapshots, insert, false, true), insert);
    assert.throws(() => authorizeCall(snapshots, { method: 'delete', params: { table, id, version: 'old' } }, false, true));
    assert.throws(() => authorizeCall(features, { method: 'update', params: { table, id, values } }, false, true));
    for (const method of ['insert', 'workWrite_add', 'workVerify_add', 'query', 'sqlWrite_add']) {
        assert.throws(() => manifestSchema.parse({ ...base, driver: { ...base.driver, methods: [method], reads: [{ method, description: 'Not an extension' }] } }));
    }
});

test('directory and remote record drivers can use Explorer without SQL on compatible hosts', () => {
    const workspace = { mode: 'composed', defaultView: 'explorer', views: [{ id: 'explorer', builtin: 'dory.explorer' }] };
    const required = ['catalog.list', 'schema.read', 'data.scan'];
    for (const apiVersion of [1, 2]) {
        const fields = apiVersion === 1 ? base.driver.fields : [{ key: 'endpoint', label: 'Endpoint', kind: 'text', required: true }];
        const driver = { ...base.driver, fields, capabilities: required, methods: [] };
        const input = { ...base, apiVersion, workspace, driver, minHostVersion: '0.44.0' };
        const manifest = manifestSchema.parse(input);
        assert.deepEqual(getAvailableBuiltinViews({ manifest, ...driver }), ['dory.explorer']);
        for (const minHostVersion of [undefined, '0.43.9', '99.0.0']) {
            assert.throws(() => manifestSchema.parse({ ...input, minHostVersion }));
        }
        for (const missing of required) {
            const limited = { ...driver, capabilities: required.filter(c => c !== missing) };
            assert.throws(() => manifestSchema.parse({ ...input, driver: limited }));
            assert.deepEqual(getAvailableBuiltinViews({ manifest, ...limited }), []);
        }
        for (const extra of [{ id: 'home', title: 'Custom', path: '/' }, { id: 'sql', builtin: 'dory.sql-console' }]) {
            assert.throws(() => manifestSchema.parse({ ...input, workspace: { ...workspace, views: [...workspace.views, extra] } }));
        }
    }
});

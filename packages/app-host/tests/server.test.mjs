import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { c } from 'tar';
import { connectHost } from '../src/client.ts';
import { contentDigest } from '../src/manager/archive.ts';
import { createAppService } from '../src/server/service.ts';

const bundles = new URL('../../../apps/web/dist-scripts/app-host/', import.meta.url);
const fixture = new URL('../../../tests/fixtures/apps/memory/', import.meta.url);
const driver = fileURLToPath(new URL('driver.mjs', bundles));
const supported = ['linux', 'darwin'].includes(process.platform);
async function scratch(t) {
    const storage = await mkdtemp(join(await realpath(tmpdir()), 'dh-'));
    t.after(() => rm(storage, { recursive: true, force: true }));
    return storage;
}

test('private host IPC rejects unauthenticated commands and competing writers, recovers after a crash', { skip: !supported }, async t => {
    const root = await scratch(t);
    const path = join(root, 'run/host.sock');
    const spawn = () => fork(new URL('host.mjs', bundles), [root], { execArgv: [], env: {}, silent: true });
    let child = spawn();
    try {
        const [{ token }] = await once(child, 'message');
        const api = connectHost(path, token);
        assert.equal((await stat(path)).mode & 0o777, 0o600);
        assert.deepEqual((await api.list()).installed, []);
        assert.equal(await api.catalogSnapshot('cached'), null);
        assert.deepEqual(await api.catalogMedia(1), []);
        await assert.rejects(api.catalogScreenshot({ appId: 'dory.sample', sha256: '0'.repeat(64), index: 0, url: 'https://example.org/unknown.png' }), /INVALID_REQUEST/);
        await assert.rejects(connectHost(path, 'wrong').list(), /FORBIDDEN/);
        const contender = spawn();
        assert.equal((await once(contender, 'exit'))[0], 1);
        assert.equal((await api.list()).arch, process.arch);
        child.kill('SIGKILL');
        await once(child, 'exit');
        child = spawn();
        const [{ token: next }] = await once(child, 'message');
        await assert.rejects(api.list(), /FORBIDDEN/);
        assert.equal((await connectHost(path, next).list()).platform, process.platform);
    } finally {
        if (child.connected) {
            child.disconnect();
            await once(child, 'exit');
        }
    }
});

async function waitFor(api, predicate) {
    for (let tries = 0; tries < 300; ++tries) {
        const state = await api.list('admin');
        if (predicate(state)) return state;
        await wait(25);
    }
    throw new Error('App host failed to reach expected job state');
}

test(
    'signed staged views, admin probes, per-organization drivers, rollback and offline recovery',
    {
        skip: !supported || (process.platform === 'darwin' && process.arch !== 'arm64'),
    },
    async t => {
        const root = await scratch(t);
        const source = join(root, 'source');
        const storage = join(root, 'storage');
        await cp(fixture, source, { recursive: true });
        const manifest = JSON.parse(await readFile(join(source, 'dory.manifest.json')));
        const { id } = manifest;
        manifest.backend = {
            runtime: 'javascript',
            abiVersion: 1,
            entry: 'backend/index.js',
            contract: 'backend/contract.json',
            methods: { first: { views: ['notes'], permissions: ['data.scan'] } },
        };
        await mkdir(join(source, 'backend'));
        const code = 'globalThis.__doryBackend={default:{handlers:{first:async(ctx)=>{const data=await ctx.data.scan({table:"notes",limit:1});return data.rows[0].id}}}}';
        await writeFile(join(source, manifest.backend.entry), code);
        await writeFile(
            join(source, manifest.backend.contract),
            JSON.stringify({ contractVersion: 1, methods: { first: { input: { type: 'null' }, output: { type: 'string' } } } }),
        );
        const { privateKey, publicKey } = generateKeyPairSync('ed25519');
        const trust = { url: 'https://example.test/catalog.json', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) };
        const files = new Map();
        async function publish(version, revision) {
            await writeFile(join(source, 'dory.manifest.json'), JSON.stringify({ ...manifest, version }));
            const archive = join(root, 'archive.tgz');
            await c({ cwd: source, file: archive, gzip: true }, ['frontend', 'driver', 'backend', 'dory.manifest.json']);
            const bytes = await readFile(archive);
            const entry = {
                id,
                version,
                name: manifest.name,
                publisher: manifest.publisher,
                apiVersion: 1,
                backend: manifest.backend,
                contractSha256: createHash('sha256')
                    .update(await readFile(join(source, manifest.backend.contract)))
                    .digest('hex'),
                type: 'datasource',
                driverId: manifest.driver.id,
                capabilities: manifest.driver.capabilities,
                methods: manifest.driver.methods,
                description: '',
                changelog: '',
                driverName: manifest.driver.name,
                platform: process.platform,
                arch: process.arch,
                url: 'https://example.test/' + version,
                size: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex'),
                contentSha256: await contentDigest(source),
            };
            const catalog = Buffer.from(JSON.stringify({ schemaVersion: 2, revision, apps: [entry] }));
            files.set(trust.url, catalog);
            files.set(trust.url + '.sig', sign(null, catalog, privateKey).toString('base64'));
            files.set(entry.url, bytes);
        }
        const fetchAsset = async url => new Response(files.get(url));
        const start = () => createAppService(storage, trust, driver, fetchAsset, process.platform === 'darwin' ? 'desktop' : 'server');
        let service = await start();
        const { api } = service;
        try {
            // Fixtures may include local test manifests that are not packaged.
            await rm(join(source, '.gitignore'), { force: true });
            await rm(join(source, 'dory.composed.manifest.json'), { force: true });
            await publish('1.0.0', 1);
            await api.manage('install', id, 'admin');
            await assert.rejects(api.manage('install', id, 'other'), /APP_BUSY/);
            const { probe } = await waitFor(api, s => s.probe);
            assert.deepEqual(probe.paths, ['/', '/history/']);
            assert.equal((await api.list('other')).probe, undefined);
            assert.equal((await api.list()).installed.length, 0);
            assert.equal(await api.asset(id, '1.0.0', '/history'), null);
            assert.equal((await api.asset(id, '1.0.0', '/history', 'admin')).staged, true);
            assert.equal((await api.asset(id, '1.0.0', '/bridge.js')).type, 'text/javascript');
            await assert.rejects(api.probe('other', probe.token, true), /FORBIDDEN/);
            await api.probe('admin', probe.token, true);
            await assert.rejects(api.probe('admin', probe.token, true), /FORBIDDEN/);
            const idle = () => waitFor(api, s => !s.jobs.length);
            assert.equal((await idle()).installed[0].manifest.version, '1.0.0');
            const view = await api.asset(id, '1.0.0', '/history');
            assert.equal(view.staged, false);
            await symlink(join(root, 'archive.tgz'), join(view.path, '../link.js'));
            for (const invalid of ['/history/link.js', '/../driver/index.cjs', '//index.html', '/history/index.html', '/foo\\bar', '/.git/config']) {
                assert.equal(await api.asset(id, '1.0.0', invalid), null);
            }
            await rm(join(view.path, '../link.js'));
            const scope = { userId: 'user', organizationId: 'first' };
            const other = { ...scope, organizationId: 'second' };
            const connection = { id: 'app_1', appId: id, driverId: manifest.driver.id, appName: manifest.name, name: 'Test', configVersion: 1 };
            await mkdir(join(root, 'A'));
            await mkdir(join(root, 'B'));
            const first = await api.open({ ...scope, connection, directory: join(root, 'A'), page: 'notes', fingerprint: 'grant1' });
            const second = await api.open({ ...other, connection, directory: join(root, 'B'), page: 'notes', fingerprint: 'grant2' });
            const scan = (who, sid) => api.call(who, sid, 'query', { method: 'scan', params: { table: 'notes', limit: 1 } });
            await assert.rejects(scan(other, first.sessionId), /SESSION_CLOSED/);
            await assert.rejects(scan({ ...scope, userId: 'other' }, first.sessionId), /SESSION_CLOSED/);
            assert.equal((await scan(scope, first.sessionId)).rows[0].id, 'A-1');
            const activation = (await api.list()).installed[0].activationId;
            const invoke = (session, who) =>
                service.backend(
                    { ...who, session, activation, call: { method: 'first', viewId: 'notes', input: null, stream: false } },
                    {
                        signal: AbortSignal.timeout(6000),
                        check: async () => {},
                        operation: async (method, args) => {
                            assert.equal(method, 'data.scan');
                            return api.call(who, session.sessionId, 'nested', { method: 'scan', params: args[0] });
                        },
                    },
                );
            assert.equal(await invoke(first, scope), 'A-1');
            await assert.rejects(invoke(first, other), /SESSION_CLOSED/);
            assert.equal(await invoke(second, other), 'B-1');
            assert.equal(await api.asset(id, '1.0.0', '/backend/index.js'), null);
            assert.equal(await api.asset(id, '1.0.0', '/../backend/contract.json'), null);
            await api.revoke({ organizationId: scope.organizationId, connectionId: connection.id });
            await assert.rejects(scan(scope, first.sessionId), /SESSION_CLOSED/);
            await assert.rejects(invoke(first, scope), /SESSION_CLOSED/);
            assert.equal((await scan(other, second.sessionId)).rows[0].id, 'B-1');

            await writeFile(join(source, manifest.backend.entry), 'throw Error("broken")');
            await publish('1.1.0', 2);
            await api.catalog();
            await api.manage('install', id, 'member');
            assert.deepEqual((await api.list()).jobs, []);
            assert.equal((await api.list()).installed[0].manifest.version, '1.0.0');
            await api.manage('update', id, 'admin');
            assert.equal((await idle()).failures[id], 'APP_HEALTH_FAILED');
            assert.equal(await invoke(second, other), 'B-1');
            await writeFile(join(source, manifest.backend.entry), code);
            await publish('2.0.0', 3);
            await api.catalog();
            for (const passed of [false, true]) {
                await api.manage('update', id, 'admin');
                const { probe } = await waitFor(api, s => s.probe);
                await api.probe('admin', probe.token, passed);
                const state = await idle();
                assert.equal(state.installed[0].manifest.version, passed ? '2.0.0' : '1.0.0');
                if (!passed) {
                    assert.equal(state.failures[id], 'APP_HEALTH_FAILED');
                    assert.equal((await scan(other, second.sessionId)).rows[0].id, 'B-1');
                }
            }
            await assert.rejects(scan(other, second.sessionId), /SESSION_CLOSED/);
            await assert.rejects(invoke(second, other), /SESSION_CLOSED/);
            await api.manage('rollback', id, 'admin');
            const rollback = await waitFor(api, s => s.probe);
            assert.equal(rollback.jobs[0].action, 'rollback');
            await api.probe('admin', rollback.probe.token, true);
            assert.equal((await idle()).installed[0].manifest.version, '1.0.0');
            await service.stop();
            files.clear();
            service = await start();
            assert.equal((await service.api.list()).installed[0].manifest.version, '1.0.0');
            await service.api.manage('disable', id, 'admin');
            assert.equal((await service.api.list()).installed[0].enabled, false);
            await service.api.manage('enable', id, 'admin');
            await service.api.manage('uninstall', id, 'admin');
            assert.equal((await service.api.list()).installed.length, 0);
        } finally {
            await service.stop();
        }
    },
);

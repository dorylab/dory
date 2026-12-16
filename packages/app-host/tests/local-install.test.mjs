import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { c } from 'tar';

import { AppManager } from '../src/manager/index.ts';
import { createAppService } from '../src/server/service.ts';

const fixture = new URL('../../../tests/fixtures/apps/memory/', import.meta.url);
const driver = fileURLToPath(new URL('../../../apps/web/dist-scripts/app-host/driver.mjs', import.meta.url));
const target = process.platform === 'darwin' ? 'desktop' : 'server';
const supported = process.platform === 'darwin' ? process.arch === 'arm64' : process.platform === 'linux' && ['x64', 'arm64'].includes(process.arch);
const actor = { userId: 'admin', organizationId: 'test', loginId: 'session' };
const trust = { url: 'https://example.test/catalog', publicKey: '' };
const offline = async () => {
    throw new Error('Unexpected catalog fetch');
};
const example = {
    schemaVersion: 2,
    apiVersion: 1,
    id: 'local.test',
    name: 'Test',
    publisher: 'local',
    version: '1.0.0',
    type: 'connection',
    target: { drivers: ['duckdb'] },
    permissions: ['schema.read'],
    ui: { root: 'frontend/out', entry: '/' },
    workspace: { mode: 'composed', defaultView: 'home', views: [{ id: 'home', title: 'Home', path: '/' }] },
};

async function setup(t) {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'dory-local-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const storage = join(root, 'apps');
    const project = join(root, 'project');
    const build = join(project, '.dory/build');
    const page = join(build, 'frontend/out/index.html');
    const writeManifest = (changes = {}) => writeFile(join(build, 'dory.manifest.json'), JSON.stringify({ ...example, ...changes }));
    await mkdir(join(build, 'frontend/out'), { recursive: true });
    await writeFile(page, '<html>hello</html>');
    await writeFile(join(project, '.env'), 'PRIVATE=1');
    await writeManifest();
    const checked = [];
    const stopped = [];
    const deps = {
        trust,
        target,
        fetchAsset: offline,
        stop: async id => stopped.push(id),
        notify() {},
        health: async (_root, manifest) => checked.push(manifest.version),
    };
    async function recover() {
        const manager = new AppManager(storage, deps);
        await manager.init();
        return manager;
    }
    async function native(version = '1.0.0') {
        const manifest = JSON.parse(await readFile(new URL('dory.manifest.json', fixture)));
        manifest.id = 'local.notes';
        manifest.version = version;
        await writeFile(join(build, 'dory.manifest.json'), JSON.stringify(manifest));
        await cp(new URL('driver/', fixture), join(build, 'driver'), { recursive: true });
        await mkdir(join(build, 'frontend/out/history'), { recursive: true });
        await writeFile(join(build, 'frontend/out/history/index.html'), '<html>history</html>');
        return manifest.id;
    }
    const manager = await recover();
    const pick = (path = project) => manager.review(manager.imports.pick('folder', path, actor), actor);
    return { root, storage, project, build, page, checked, stopped, writeManifest, native, manager, recover, pick, deps };
}

test('Desktop picks a private copy, gates versions, survives offline restart and rejects altered bytes', { skip: !supported }, async t => {
    const { manager, pick, checked, page, build, recover, writeManifest } = await setup(t);
    const first = await pick();
    const { id } = example;
    assert.deepEqual(checked, []);
    assert.equal(manager.list().length, 0);
    assert.match(first.contentSha256, /^[a-f0-9]{64}$/);
    await writeFile(page, 'second');
    assert.throws(() => manager.approveImport(first.token, false, { ...actor, loginId: 'second' }), /IMPORT_EXPIRED/);
    await manager.approveImport(first.token, false, actor);
    assert.deepEqual(checked, ['1.0.0']);
    assert.equal(manager.list()[0].source, 'local');
    assert.equal(await readFile(join(manager.get(id).root, 'frontend/out/index.html'), 'utf8'), '<html>hello</html>');
    assert.throws(() => manager.approveImport(first.token, false, actor), /IMPORT_EXPIRED/);
    await assert.rejects(manager.manage('update', id), /INVALID_REQUEST/);
    await assert.rejects(pick(build), /NEWER_VERSION_REQUIRED/);
    await writeManifest({ version: '1.0.1', publisher: 'other' });
    await assert.rejects(pick(), /INCOMPATIBLE/);
    await writeManifest({ version: '1.0.1' });
    await manager.approveImport((await pick(build)).token, false, actor);
    assert.equal((await recover()).get(id).manifest.version, '1.0.1');
    await manager.manage('rollback', id);
    assert.equal(manager.get(id).manifest.version, '1.0.0');
    await assert.rejects(pick(), /NEWER_VERSION_REQUIRED/);
    await writeFile(join(manager.get(id).root, 'frontend/out/index.html'), 'tampered');
    const restored = await recover();
    assert.equal(restored.get(id).manifest.version, '1.0.1');
    await writeFile(join(restored.get(id).root, 'frontend/out/index.html'), 'tampered');
    assert.deepEqual((await recover()).list(), []);
});

test('native trust and individual approval are both required before running a local driver', { skip: !supported }, async t => {
    const { manager, pick, checked, stopped, native, recover, deps } = await setup(t);
    const id = await native();
    const first = await pick();
    assert.equal(manager.nativeTrust, false);
    assert.throws(() => manager.approveImport(first.token, true, actor), /NATIVE_TRUST_REQUIRED/);
    await manager.setNativeTrust(true);
    assert.throws(() => manager.approveImport(first.token, false, actor), /NATIVE_TRUST_REQUIRED/);
    assert.deepEqual(checked, []);
    await manager.approveImport(first.token, true, actor);
    assert.equal((await recover()).nativeTrust, true);
    await native('1.0.1');
    const second = await pick();
    assert.throws(() => manager.approveImport(second.token, false, actor), /NATIVE_TRUST_REQUIRED/);
    await manager.approveImport(second.token, true, actor);
    await assert.rejects(manager.manage('rollback', id), /NATIVE_TRUST_REQUIRED/);
    assert.deepEqual(checked, ['1.0.0', '1.0.1']);
    await manager.manage('rollback', id, true);
    await manager.setNativeTrust(false);
    assert.equal(stopped.at(-1), id);
    assert.throws(() => manager.get(id), /APP_DISABLED/);
    const restored = await recover();
    assert.equal(restored.nativeTrust, false);
    await assert.rejects(restored.manage('enable', id), /NATIVE_TRUST_REQUIRED/);
    await assert.rejects(restored.manage('rollback', id, true), /NATIVE_TRUST_REQUIRED/);
    await manager.setNativeTrust(true);
    assert.throws(() => manager.get(id), /APP_DISABLED/);
    await manager.manage('enable', id);
    assert.equal(manager.get(id).manifest.version, '1.0.0');
    deps.health = async () => {
        await manager.setNativeTrust(false);
        await manager.setNativeTrust(true);
    };
    await native('1.0.2');
    await assert.rejects(manager.approveImport((await pick()).token, true, actor), /NATIVE_TRUST_REQUIRED/);
    assert.throws(() => manager.get(id), /APP_DISABLED/);
    await manager.manage('uninstall', id);
    assert.equal(manager.list().length, 0);
});

test('recovery keeps an intact local driver disabled when the active copy has been modified', { skip: !supported }, async t => {
    const { manager, native, recover, pick, checked } = await setup(t);
    await manager.setNativeTrust(true);
    const id = await native();
    await manager.approveImport((await pick()).token, true, actor);
    await native('1.0.1');
    await manager.approveImport((await pick()).token, true, actor);
    await writeFile(join(manager.get(id).root, 'driver/index.cjs'), 'modified');
    const restored = await recover();
    assert.equal(restored.list()[0].manifest.version, '1.0.0');
    assert.throws(() => restored.get(id), /APP_DISABLED/);
    assert.deepEqual(checked, ['1.0.0', '1.0.1']);
});

test('invalid local builds, symlinks, target mismatch and unsafe uploads are rejected without health checks', { skip: !supported }, async t => {
    const { manager, pick, checked, root, build, writeManifest, project } = await setup(t);
    await assert.rejects(pick(root), /LOCAL_BUILD_REQUIRED/);
    await symlink(build, join(root, 'symlink'));
    await assert.rejects(pick(join(root, 'symlink')), /VERIFICATION_FAILED/);
    await writeManifest({ id: 'dory.discover' });
    await assert.rejects(pick(), /LOCAL_ID_REQUIRED/);
    await writeManifest({ name: 'Title\u202Ename' });
    await assert.rejects(pick(), /VERIFICATION_FAILED/);
    await writeManifest();
    await mkdir(join(build, 'assets'));
    await symlink(join(project, '.env'), join(build, 'assets/data'));
    await assert.rejects(pick(), /VERIFICATION_FAILED/);
    await rm(join(build, 'assets/data'));
    await writeFile(join(build, 'assets/dory-target.json'), JSON.stringify({ platform: 'other', arch: 'any' }));
    await assert.rejects(pick(), /INCOMPATIBLE/);
    const stage = manager.imports;
    const cancelled = await stage.start('archive', actor);
    await stage.cancel(cancelled, actor);
    await assert.rejects(stage.prepare(cancelled, actor), /IMPORT_EXPIRED/);
    for (const name of ['../x', 'assets/../x', 'assets/secret.pem', 'frontend/out/.env', 'driver/index.cjs.map', 'backend/src.ts']) {
        const token = await stage.start('folder', actor);
        await assert.rejects(stage.chunk(token, name, 0, Buffer.from('a'), actor), /VERIFICATION_FAILED/);
    }
    const token = await stage.start('folder', actor);
    await assert.rejects(stage.chunk(token, 'assets/a', 0, Buffer.from('a'), { ...actor, organizationId: 'other' }), /IMPORT_EXPIRED/);
    await stage.chunk(token, 'assets/a', 0, Buffer.from('a'), actor);
    await assert.rejects(stage.chunk(token, 'assets/A', 0, Buffer.from('a'), actor), /VERIFICATION_FAILED/);
    assert.deepEqual(checked, []);
});

async function poll(api, ready) {
    for (let i = 0; i < 400; i++) {
        const state = await api.list(actor.userId);
        if (ready(state)) return state;
        await wait(20);
    }
    throw new Error('Timed out waiting for app installation');
}

test('App Host upload requires the original admin session, stages a private probe, and keeps the previous version on failure', { skip: !supported }, async t => {
    const { storage, root, build, writeManifest } = await setup(t);
    const { api, stop } = await createAppService(storage, trust, driver, offline, target);
    t.after(stop);
    const archive = join(root, 'test.doryapp');
    await c({ cwd: build, file: archive, gzip: true }, ['frontend', 'dory.manifest.json']);
    const bytes = await readFile(archive);
    const token = await api.startImport('archive', actor);
    await api.importChunk(token, 'package.doryapp', 0, bytes.subarray(0, 16), actor);
    await api.importChunk(token, 'package.doryapp', 16, bytes.subarray(16), actor);
    const candidate = await api.prepareImport(token, actor);
    assert.equal(candidate.manifest.id, example.id);
    await assert.rejects(api.importChunk(token, 'package.doryapp', bytes.length, bytes, actor), /INVALID_REQUEST/);
    await assert.rejects(api.approveImport(token, false, { ...actor, userId: 'other' }), /IMPORT_EXPIRED/);
    assert.equal((await api.list(actor.userId)).probe, undefined);
    await api.approveImport(token, false, actor);
    const { probe } = await poll(api, state => state.probe);
    assert.equal((await api.list('other')).probe, undefined);
    assert.equal(await api.asset(example.id, example.version, '/', 'other'), null);
    await assert.rejects(api.probe('other', probe.token, true), /FORBIDDEN/);
    await api.probe(actor.userId, probe.token, true);
    assert.equal((await poll(api, state => !state.jobs.length)).installed[0].source, 'local');
    await writeManifest({ version: '1.0.1' });
    const next = await api.startImport('folder', actor);
    for (const file of ['dory.manifest.json', 'frontend/out/index.html']) await api.importChunk(next, file, 0, await readFile(join(build, file)), actor);
    await api.prepareImport(next, actor);
    await api.approveImport(next, false, actor);
    const staged = await poll(api, state => state.probe);
    await api.probe(actor.userId, staged.probe.token, false);
    const after = await poll(api, state => !state.jobs.length);
    assert.equal(after.failures[example.id], 'APP_HEALTH_FAILED');
    assert.equal(after.installed[0].manifest.version, example.version);
});

test('blocking local native drivers stops live driver sessions and removes the staged Web probe', { skip: !supported }, async t => {
    const { storage, root, build, native } = await setup(t);
    const id = await native();
    const { api, stop } = await createAppService(storage, trust, driver, offline, target);
    t.after(stop);
    async function upload() {
        const token = await api.startImport('folder', actor);
        for (const file of ['dory.manifest.json', 'driver/index.cjs', 'frontend/out/index.html', 'frontend/out/history/index.html'])
            await api.importChunk(token, file, 0, await readFile(join(build, file)), actor);
        await api.prepareImport(token, actor);
        return token;
    }
    const token = await upload();
    await assert.rejects(api.approveImport(token, true, actor), /NATIVE_TRUST_REQUIRED/);
    await api.setNativeTrust(true);
    await assert.rejects(api.approveImport(token, false, actor), /NATIVE_TRUST_REQUIRED/);
    await api.approveImport(token, true, actor);
    const { probe } = await poll(api, state => state.probe);
    await api.probe(actor.userId, probe.token, true);
    const previous = (await poll(api, state => !state.jobs.length)).installed[0];
    const connection = { id: 'app_1', appId: id, driverId: 'notes', appName: 'Notes', name: 'Test', configVersion: 1 };
    const session = await api.open({ ...actor, connection, directory: root, page: 'notes', fingerprint: 'grant' });
    const scan = () => api.call(actor, session.sessionId, 'read', { method: 'scan', params: { table: 'notes', limit: 1 } });
    assert.equal((await scan()).total, 123);
    await native('1.0.1');
    await api.approveImport(await upload(), true, actor);
    const { probe: pending } = await poll(api, state => state.probe);
    await api.setNativeTrust(false);
    await assert.rejects(api.probe(actor.userId, pending.token, true), /FORBIDDEN/);
    const blocked = await poll(api, state => !state.jobs.length);
    assert.equal(blocked.installed[0].manifest.version, previous.manifest.version);
    assert.equal(blocked.installed[0].enabled, false);
    await assert.rejects(scan(), /SESSION_CLOSED/);
    await api.setNativeTrust(true);
    await api.manage('enable', id, actor.userId);
    assert.notEqual((await api.list()).installed[0].activationId, previous.activationId);
    await assert.rejects(scan(), /SESSION_CLOSED/);
});

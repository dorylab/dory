// Run with node --import tsx --test scripts/acceptance/app-manager.test.mjs
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { cp, link, mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { c } from 'tar';
import { AppManager } from '../../apps/electron/main/apps/manager/index.ts';
import { decodeCatalog } from '../../apps/electron/main/apps/manager/catalog.ts';
import { contentDigest, extractArchive, verifyManifest } from '../../apps/electron/main/apps/manager/archive.ts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const trust = { url: 'https://catalog.example/catalog.json', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) };
const fixture = new URL('../../tests/fixtures/apps/memory/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('dory.manifest.json', fixture), 'utf8'));
const id = manifest.id;
async function environment(t) {
    const dir = await mkdtemp(path.join(await realpath(tmpdir()), 'dory-apps-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const files = new Map();
    const root = path.join(dir, 'user');
    const src = path.join(dir, 'pkg');
    const events = [];
    const deps = { trust, fetchAsset: async url => new Response(files.get(url)), notify: event => events.push(event), health: async () => {}, stop: async () => {} };
    await cp(fixture, src, { recursive: true });
    await mkdir(path.join(src, 'assets'), { recursive: true });
    await rm(path.join(src, '.gitignore'));
    await rm(path.join(src, 'dory.composed.manifest.json'));
    const publish = async (revision, version, patch = {}) => {
        await writeFile(path.join(src, 'dory.manifest.json'), JSON.stringify({ ...manifest, version }));
        const file = path.join(dir, 'package.tgz');
        await c({ cwd: src, gzip: true, file }, ['assets', 'driver', 'frontend', 'dory.manifest.json']);
        const binary = await readFile(file);
        const url = 'https://catalog.example/' + version + '.doryapp';
        const app = {
            id,
            version,
            url,
            name: manifest.name,
            publisher: manifest.publisher,
            platform: 'darwin',
            arch: 'arm64',
            hostApi: 1,
            size: binary.length,
            driverName: manifest.driver.name,
            contentSha256: await contentDigest(src),
            sha256: createHash('sha256').update(binary).digest('hex'),
            description: 'Memory app',
            changelog: 'Changes',
            ...patch,
        };
        const raw = Buffer.from(JSON.stringify({ schemaVersion: 1, revision, apps: [app] }));
        files.set(trust.url, raw);
        files.set(trust.url + '.sig', sign(null, raw, privateKey).toString('base64'));
        files.set(url, binary);
        return url;
    };
    await publish(1, '1.0.0');
    const manager = new AppManager(root, deps);
    await manager.init();
    return { root, src, files, events, manager, publish, deps, dir };
}
test('signed directory is required and tampering fails', async t => {
    const { files, manager } = await environment(t);
    files.set(trust.url, Buffer.from('{}'));
    await assert.rejects(manager.catalog(), /VERIFICATION_FAILED/);
    assert.throws(() => decodeCatalog({ data: '', signature: '' }, trust));
    assert.deepEqual(manager.list(), []);
});
test('link entries cannot escape staging', async t => {
    const { src, dir } = await environment(t);
    const file = path.join(dir, 'link.tgz');
    await symlink('../../outside', path.join(src, 'driver/link'));
    await c({ cwd: src, gzip: true, file }, ['driver']);
    const root = path.join(dir, 'clean');
    await mkdir(root);
    await assert.rejects(extractArchive(file, root, new AbortController().signal), /VERIFICATION_FAILED/);
    assert.ok(!(await readdir(path.join(root, 'driver'))).includes('link'));
});
const desktop = { skip: process.arch !== 'arm64' || process.platform !== 'darwin' };
const icon = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

test('installed icons come from the signed version and recover offline without storing image data', desktop, async t => {
    const { manager, src, publish, root, deps, files } = await environment(t);
    await manager.manage('install', id);
    assert.equal(manager.list()[0].icon, undefined);
    await writeFile(path.join(src, 'assets/icon.png'), icon);
    await publish(2, '1.1.0');
    await manager.catalog();
    await manager.manage('update', id);
    const expected = 'data:image/png;base64,' + icon.toString('base64');
    assert.equal(manager.list()[0].icon, expected);
    assert.equal(manager.get(id).icon, expected);
    assert.doesNotMatch(await readFile(path.join(root, 'registry.json'), 'utf8'), /data:image/);
    files.clear();
    const offline = new AppManager(root, deps);
    await offline.init();
    assert.equal(offline.list()[0].icon, expected);
    await writeFile(path.join(offline.get(id).root, 'assets/icon.png'), 'modified');
    const recovered = new AppManager(root, deps);
    await recovered.init();
    assert.equal(recovered.get(id).manifest.version, '1.0.0');
    assert.equal(recovered.list()[0].icon, undefined);
});

test('ignore malformed and oversized icons, reject links', async t => {
    const { src, dir } = await environment(t);
    const file = path.join(src, 'assets/icon.png');
    const wide = Buffer.from(icon);
    wide.writeUInt32BE(257, 16);
    wide.writeUInt32BE(crc32(wide.subarray(12, 29)), 29);
    const badCrc = Buffer.from(icon);
    badCrc[45] ^= 1;
    for (const data of ['<svg/>', wide, badCrc, icon.subarray(0, -1), Buffer.concat([icon, Buffer.alloc(32 * 1024)])]) {
        await writeFile(file, data);
        const entry = { ...manifest, version: '1.0.0', driverName: manifest.driver.name, contentSha256: await contentDigest(src) };
        assert.equal((await verifyManifest(src, entry)).icon, undefined);
    }
    const outside = path.join(dir, 'other.png');
    await writeFile(outside, icon);
    for (const makeLink of [link, symlink]) {
        await rm(file);
        await makeLink(outside, file);
        await assert.rejects(contentDigest(src), /VERIFICATION_FAILED/);
    }
});

test('install, interrupted upgrade, bad package, restart, rollback, disable and uninstall', desktop, async t => {
    const { manager, publish, files, events, root, deps } = await environment(t);
    await manager.manage('install', id);
    await manager.manage('install', id);
    assert.equal(manager.list().length, 1);
    assert.equal(manager.get(id).manifest.version, '1.0.0');
    await publish(2, '1.1.0', { arch: 'x64' });
    await manager.catalog();
    await assert.rejects(manager.manage('update', id), /INCOMPATIBLE/);
    const url = await publish(3, '1.1.0');
    await manager.catalog();
    files.set(url, Buffer.from('broken'));
    await assert.rejects(manager.manage('update', id), /VERIFICATION_FAILED/);
    assert.equal(manager.get(id).manifest.version, '1.0.0');
    await publish(4, '1.1.0');
    await manager.catalog();
    deps.health = async () => {
        throw new Error('bad renderer');
    };
    await assert.rejects(manager.manage('update', id), /APP_HEALTH_FAILED/);
    assert.equal(manager.get(id).manifest.version, '1.0.0');
    deps.health = async () => {};
    await manager.manage('update', id);
    assert.equal(manager.get(id).manifest.version, '1.1.0');
    files.clear();
    const offline = new AppManager(root, deps);
    await offline.init();
    assert.equal(offline.list()[0].lastGoodVersion, '1.0.0');
    await offline.manage('rollback', id);
    assert.equal(offline.get(id).manifest.version, '1.0.0');
    await offline.manage('disable', id);
    assert.throws(() => offline.get(id), /APP_DISABLED/);
    await offline.manage('enable', id);
    await offline.manage('uninstall', id);
    assert.equal(offline.list().length, 0);
    assert.ok(events.some(e => e.type === 'changed'));
    assert.deepEqual(await readdir(path.join(root, 'staging')), []);
});
test('cancellation and failed first install leave no active version', desktop, async t => {
    const { manager, deps, files } = await environment(t);
    const [entry] = await manager.catalog();
    files.set(entry.url, Buffer.from('wrong'));
    await assert.rejects(manager.manage('install', id), /VERIFICATION_FAILED/);
    deps.fetchAsset = async (_, signal) => {
        signal.throwIfAborted();
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    };
    const work = manager.manage('install', id);
    await manager.manage('cancel', id);
    await assert.rejects(work, /CANCELLED/);
    assert.deepEqual(manager.list(), []);
});

test('a package cannot register an existing built-in driver', async t => {
    const { src } = await environment(t);
    const entry = { ...manifest, version: '1.0.0', driverName: manifest.driver.name, contentSha256: await contentDigest(src) };
    await verifyManifest(src, entry);
    for (const id of ['postgres', 'DuckDB', 'MYSQL']) {
        await writeFile(path.join(src, 'dory.manifest.json'), JSON.stringify({ ...manifest, version: entry.version, driver: { ...manifest.driver, id } }));
        entry.contentSha256 = await contentDigest(src);
        await assert.rejects(verifyManifest(src, entry), /VERIFICATION_FAILED/);
    }
});

test('modifying installed code invalidates the release even with an intact manifest', desktop, async t => {
    const { manager, root, deps, publish } = await environment(t);
    await manager.manage('install', id);
    await publish(2, '1.1.0');
    await manager.catalog();
    await manager.manage('update', id);
    await writeFile(path.join(manager.get(id).root, manifest.driver.entry), 'throw new Error()');
    const recovered = new AppManager(root, deps);
    await recovered.init();
    assert.equal(recovered.get(id).manifest.version, '1.0.0');
    await writeFile(path.join(recovered.get(id).root, 'frontend/out/index.html'), 'modified');
    const disabled = new AppManager(root, deps);
    await disabled.init();
    assert.deepEqual(disabled.list(), []);
});

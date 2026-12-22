// Run with node --import tsx --test scripts/acceptance/app-manager.test.mjs
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { cp, link, mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { c } from 'tar';
import { AppManager } from '../../apps/electron/main/apps/manager/index.ts';
import { decodeCatalog, readCatalog, readCatalogMedia } from '../../apps/electron/main/apps/manager/catalog.ts';
import { contentDigest, extractArchive, verifyManifest } from '../../apps/electron/main/apps/manager/archive.ts';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const trust = { url: 'https://catalog.example/catalog.json', publicKey: publicKey.export({ type: 'spki', format: 'pem' }) };
const fixture = new URL('../../tests/fixtures/apps/memory/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('dory.manifest.json', fixture), 'utf8'));
const id = manifest.id;
const driverListing = {
    driverId: manifest.driver.id,
    driverName: manifest.driver.name,
    capabilities: manifest.driver.capabilities,
    methods: manifest.driver.methods,
};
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
            apiVersion: manifest.apiVersion,
            type: manifest.type,
            size: binary.length,
            ...driverListing,
            contentSha256: await contentDigest(src),
            sha256: createHash('sha256').update(binary).digest('hex'),
            description: 'Memory app',
            changelog: 'Changes',
            ...patch,
        };
        const raw = Buffer.from(JSON.stringify({ schemaVersion: 2, revision, apps: [app] }));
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

test('a missing official v3 listing falls back to the signed v2 channel, while a corrupt v3 signature fails verification', async () => {
    const root = 'https://github.com/dorylab/dory-apps/releases/latest/download/';
    const body = Buffer.from(JSON.stringify({ schemaVersion: 2, revision: 5, apps: [] }));
    const files = new Map([
        [root + 'catalog-v2.json', body],
        [root + 'catalog-v2.json.sig', sign(null, body, privateKey).toString('base64')],
    ]);
    const fetchAsset = async url => new Response(files.get(url), { status: files.has(url) ? 200 : 404 });
    const channel = { ...trust, url: root + 'catalog-v3.json' };
    assert.equal((await readCatalog(fetchAsset, channel)).url, root + 'catalog-v2.json');
    files.set(channel.url, body);
    files.set(channel.url + '.sig', 'invalid');
    await assert.rejects(readCatalog(fetchAsset, channel), /VERIFICATION_FAILED/);
});

for (const version of ['v2', 'v3']) {
    test('the ' + version + ' catalog verifies its own media independently of legacy clients', async () => {
        const body = Buffer.from(JSON.stringify({ schemaVersion: 2, revision: 2, apps: [] }));
        const files = new Map([
            ['https://catalog.example/catalog-media-' + version + '.json', body],
            ['https://catalog.example/catalog-media-' + version + '.json.sig', Buffer.from(sign(null, body, privateKey).toString('base64'))],
        ]);
        const fetchAsset = async url => new Response(files.get(url), { status: files.has(url) ? 200 : 404 });
        const channel = { ...trust, url: 'https://catalog.example/catalog-' + version + '.json' };
        const catalog = { schemaVersion: 2, revision: 2, apps: [] };
        assert.deepEqual(await readCatalogMedia(fetchAsset, channel, catalog), []);
        await assert.rejects(readCatalogMedia(fetchAsset, trust, catalog), /CATALOG_UNAVAILABLE/);
    });
}

test('desktop packaging seeds the first offline launch and never overrides a newer verified catalog', async t => {
    const { root, dir, deps, files, publish } = await environment(t);
    const output = path.join(dir, 'dist-electron/main/apps');
    await mkdir(output, { recursive: true });
    await writeFile(path.join(output, 'trust.json'), JSON.stringify(trust));
    const { sha256 } = JSON.parse(files.get(trust.url)).apps[0];
    const mediaUrl = new URL('catalog-media.json', trust.url).href;
    const raw = Buffer.from(JSON.stringify({ schemaVersion: 2, revision: 1, apps: [{ id, sha256, icon: icon.toString('base64'), screenshots: [] }] }));
    files.set(mediaUrl, raw);
    files.set(mediaUrl + '.sig', sign(null, raw, privateKey).toString('base64'));
    const requests = [];
    t.mock.method(globalThis, 'fetch', async url => {
        requests.push(url);
        return deps.fetchAsset(url);
    });
    const { default: config } = await import('../../apps/electron/electron-builder.mjs');
    const context = { packager: { info: { appDir: dir } } };
    await Promise.all([config.beforePack(context), config.beforePack(context)]);
    assert.deepEqual(requests.sort(), [trust.url, trust.url + '.sig', mediaUrl, mediaUrl + '.sig'].sort());
    const snapshot = JSON.parse(await readFile(path.join(output, 'catalog-snapshot.json'), 'utf8'));
    const start = async (
        seed,
        fetchAsset = async () => {
            throw new Error('offline');
        },
    ) => {
        const host = new AppManager(root, { ...deps, bundledCatalog: async () => seed, fetchAsset });
        await host.init();
        return host;
    };
    const corrupted = await start({ ...snapshot, proof: { ...snapshot.proof, signature: 'invalid' } });
    assert.equal(await corrupted.catalogSnapshot('cached'), null);
    const badIcons = await start({ ...snapshot, media: { ...snapshot.media, signature: 'invalid' } });
    assert.equal((await badIcons.catalogSnapshot('cached')).revision, 1);
    assert.deepEqual(await badIcons.catalogMedia(1), []);
    const first = await start(snapshot);
    assert.equal((await first.catalogSnapshot('cached')).revision, 1);
    assert.equal((await first.catalogMedia(1))[0].icon, 'data:image/png;base64,' + icon.toString('base64'));
    await assert.rejects(first.catalogSnapshot('auto'), /CATALOG_UNAVAILABLE/);
    assert.equal((await first.catalogSnapshot('cached')).entries[0].id, id);
    await publish(2, '1.1.0');
    const online = await start(snapshot, deps.fetchAsset);
    assert.equal((await online.catalogSnapshot('auto')).revision, 2);
    const restart = await start(snapshot);
    assert.equal((await restart.catalogSnapshot('cached')).revision, 2);
    await publish(3, '1.2.0');
    const upgrade = await start({
        url: trust.url,
        proof: { data: files.get(trust.url).toString('base64'), signature: files.get(trust.url + '.sig') },
    });
    assert.equal((await upgrade.catalogSnapshot('cached')).revision, 3);
    await rm(path.join(root, 'catalog-cache'), { recursive: true });
    const lostCache = await start(snapshot);
    assert.equal(await lostCache.catalogSnapshot('cached'), null);
});

test('signed media is optional, bounded and tied to the chosen catalog package', async t => {
    const { files, manager, root } = await environment(t);
    const mediaUrl = new URL('catalog-media.json', trust.url).href;
    const [entry] = await manager.catalog();
    assert.deepEqual(await manager.catalogMedia(), []);
    const screenshots = ['https://catalog.example/gallery.png', 'https://catalog.example/table.png'];
    const row = { id, sha256: entry.sha256, icon: icon.toString('base64'), screenshots };
    const publishMedia = (apps, revision = 1) => {
        const raw = Buffer.from(JSON.stringify({ schemaVersion: 2, revision, apps }));
        files.set(mediaUrl, raw);
        files.set(mediaUrl + '.sig', sign(null, raw, privateKey).toString('base64'));
    };
    publishMedia([row, { ...row, sha256: '1'.repeat(64) }]);
    assert.deepEqual(await manager.catalogMedia(), [{ ...row, icon: 'data:image/png;base64,' + row.icon }]);
    files.set(mediaUrl, Buffer.concat([files.get(mediaUrl), Buffer.from(' ')]));
    assert.deepEqual(await manager.catalogMedia(), []);
    publishMedia([row], 2);
    assert.deepEqual(await manager.catalogMedia(), []);
    for (const patch of [
        { id: 'other.app' },
        { sha256: '0'.repeat(64) },
        { screenshots: ['http://example.org/x.png'] },
        { screenshots: ['https://user:password@example.org/x.png'] },
        { screenshots: Array.from({ length: 13 }, (_, index) => 'https://example.org/' + index) },
        { icon: Buffer.alloc(32772).toString('base64') },
        { url: 'https://example.org/unsigned.doryapp' },
    ]) {
        publishMedia([{ ...row, ...patch }]);
        assert.deepEqual(await manager.catalogMedia(), []);
    }
    publishMedia([row, row]);
    assert.deepEqual(await manager.catalogMedia(), []);
    publishMedia([{ ...row, icon: Buffer.from('<svg/>').toString('base64') }]);
    assert.deepEqual(await manager.catalogMedia(), [{ ...row, icon: undefined }]);
    assert.doesNotMatch(await readFile(path.join(root, 'registry.json'), 'utf8'), /screenshots|data:image/);
    assert.deepEqual(await manager.catalog(), [entry]);
});

test('install and update jobs stay visible after download until activation completes', desktop, async t => {
    const { manager, events, deps, publish } = await environment(t);
    for (const action of ['install', 'update']) {
        if (action === 'update') await publish(2, '1.1.0');
        const [entry] = await manager.catalog();
        events.length = 0;
        const entered = Promise.withResolvers();
        const release = Promise.withResolvers();
        deps.health = async () => {
            entered.resolve();
            await release.promise;
        };
        const work = manager.manage(action, id);
        assert.equal(manager.activeJobs()[0].phase, 'preparing');
        await Promise.race([entered.promise, work]);
        const jobs = events.filter(e => e.type === 'job').map(e => e.job);
        assert.deepEqual(
            jobs.map(job => job.phase),
            ['preparing', 'downloading', 'verifying', 'installing'],
        );
        assert.ok(jobs.filter(job => job.phase === 'downloading').every(job => job.received < job.total));
        assert.deepEqual(manager.activeJobs(), [{ appId: id, action, phase: 'installing', received: entry.size, total: entry.size }]);
        await assert.rejects(manager.manage(action, id), /APP_BUSY/);
        await manager.manage('cancel', id); // A late cancel cannot interrupt activation.
        release.resolve();
        await work;
        assert.deepEqual(manager.activeJobs(), []);
        assert.equal(events.at(-3).job.phase, 'finishing');
        assert.equal(events.at(-2).type, 'changed');
        assert.equal(events.at(-1).type, 'settled');
        assert.equal(events.at(-1).error, undefined);
        assert.equal(manager.get(id).manifest.version, entry.version);
    }
});

test('timed out and failed jobs settle without leaking private error messages and can retry', desktop, async t => {
    const { manager, events, deps } = await environment(t);
    await manager.catalog();
    const fetchAsset = deps.fetchAsset;
    const deadline = new AbortController();
    const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
    deps.fetchAsset = async (...args) => {
        deadline.abort();
        return fetchAsset(...args);
    };
    await assert.rejects(manager.manage('install', id), /APP_INSTALL_TIMEOUT/);
    timeout.mock.restore();
    assert.deepEqual(manager.activeJobs(), []);
    assert.deepEqual(events.at(-1), { type: 'settled', appId: id, error: 'APP_INSTALL_TIMEOUT' });
    deps.fetchAsset = async () => {
        throw new Error('local secret');
    };
    await assert.rejects(manager.manage('install', id), /APP_INSTALL_FAILED/);
    assert.deepEqual(events.at(-1), { type: 'settled', appId: id, error: 'APP_INSTALL_FAILED' });
    assert.deepEqual(manager.list(), []);
    deps.fetchAsset = fetchAsset;
    await manager.manage('install', id);
    assert.equal(manager.list().length, 1);
});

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
        const entry = { ...manifest, version: '1.0.0', ...driverListing, contentSha256: await contentDigest(src) };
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
    const { manager, deps, files, events } = await environment(t);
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
    assert.deepEqual(manager.activeJobs(), []);
    assert.deepEqual(events.at(-1), { type: 'settled', appId: id, error: 'CANCELLED' });
    assert.deepEqual(manager.list(), []);
});

test('the signed listing must match the packaged app type, driver, targets and grants', async t => {
    const { src } = await environment(t);
    const datasource = { ...manifest, version: '1.0.0', ...driverListing, contentSha256: await contentDigest(src) };
    await verifyManifest(src, datasource);
    for (const changes of [{ type: 'connection' }, { driverName: 'Another driver' }, { driverId: 'another' }, { capabilities: [] }, { methods: ['anotherMethod'] }]) {
        await assert.rejects(verifyManifest(src, { ...datasource, ...changes }), /VERIFICATION_FAILED/);
    }

    const file = new URL('../extension/dory.manifest.json', fixture);
    await cp(file, path.join(src, 'dory.manifest.json'));
    await rm(path.join(src, 'driver'), { recursive: true });
    const connection = { ...JSON.parse(await readFile(file, 'utf8')), contentSha256: await contentDigest(src) };
    await verifyManifest(src, connection);
    for (const changes of [{ type: 'datasource' }, { target: { drivers: ['clickhouse'] } }, { permissions: ['data.read'] }]) {
        await assert.rejects(verifyManifest(src, { ...connection, ...changes }), /VERIFICATION_FAILED/);
    }
});

test('a package cannot register an existing built-in driver', async t => {
    const { src } = await environment(t);
    const entry = { ...manifest, version: '1.0.0', ...driverListing, contentSha256: await contentDigest(src) };
    await verifyManifest(src, entry);
    for (const id of ['postgres', 'DuckDB', 'MYSQL']) {
        await writeFile(path.join(src, 'dory.manifest.json'), JSON.stringify({ ...manifest, version: entry.version, driver: { ...manifest.driver, id } }));
        entry.driverId = id;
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

for (const target of ['desktop', 'server']) {
    test(target + ' reuses verified catalogs and screenshots across restarts, expiration and offline refresh', async t => {
        const { root, deps, files, publish } = await environment(t);
        const requests = [];
        const start = async () => {
            const host = new AppManager(root, {
                ...deps,
                target,
                fetchAsset: async url => {
                    requests.push(url);
                    return deps.fetchAsset(url);
                },
                fetchScreenshot: async url => {
                    requests.push(url);
                    return icon;
                },
            });
            await host.init();
            return host;
        };
        let host = await start();
        assert.equal(await host.catalogSnapshot('cached'), null);
        const [snapshot] = await Promise.all([host.catalogSnapshot('auto'), host.catalogSnapshot('auto')]);
        const { sha256 } = snapshot.entries[0];
        const url = 'https://catalog.example/image.png';
        const mediaUrl = new URL('catalog-media.json', trust.url).href;
        const row = { id, sha256, screenshots: [url] };
        const raw = Buffer.from(JSON.stringify({ schemaVersion: 2, revision: 1, apps: [row] }));
        files.set(mediaUrl, raw);
        files.set(mediaUrl + '.sig', sign(null, raw, privateKey).toString('base64'));
        await Promise.all([host.catalogMedia(1), host.catalogMedia(1)]);
        const input = { appId: id, sha256, index: 0, url };
        await assert.rejects(host.catalogScreenshot({ ...input, url: 'https://example.com/other.png' }), /INVALID_REQUEST/);
        await assert.rejects(host.catalogScreenshot({ ...input, index: 1 }), /INVALID_REQUEST/);
        const [image] = await Promise.all([host.catalogScreenshot(input), host.catalogScreenshot(input)]);
        assert.equal(image, 'data:image/png;base64,' + icon.toString('base64'));
        assert.equal(requests.length, 5);
        host = await start();
        assert.equal((await host.catalogSnapshot('auto')).revision, 1);
        assert.deepEqual((await host.catalogMedia(1))[0].screenshots, [url]);
        assert.equal(await host.catalogScreenshot(input), image);
        assert.equal(requests.length, 5);
        const snapshotTime = Date.now();
        const clock = t.mock.method(Date, 'now', () => snapshotTime + 901000);
        await host.catalogSnapshot('auto');
        await host.catalogMedia(1);
        assert.equal(requests.length, 7);
        await host.catalogSnapshot('refresh');
        await host.catalogMedia(1, true);
        assert.equal(requests.length, 11);
        clock.mock.restore();
        files.clear();
        await assert.rejects(host.catalogSnapshot('refresh'), /CATALOG_UNAVAILABLE/);
        assert.equal((await host.catalogSnapshot('cached')).revision, 1);
        assert.deepEqual((await host.catalogMedia(1, true))[0].screenshots, [url]);
        assert.equal(await host.catalogScreenshot(input), image);
        await publish(2, '1.1.0', { screenshot: url });
        const next = await host.catalogSnapshot('refresh');
        assert.equal(next.revision, 2);
        await assert.rejects(host.catalogScreenshot(input), /INVALID_REQUEST/);
        await host.catalogScreenshot({ ...input, sha256: next.entries[0].sha256 });
        assert.equal(requests.filter(item => item === url).length, 2);
        await publish(1, '1.0.0');
        await assert.rejects(host.catalogSnapshot('refresh'), /VERIFICATION_FAILED/);
        const cache = path.join(root, 'catalog-cache');
        const dir = (await readdir(cache)).find(name => name !== 'screenshots');
        const file = path.join(cache, dir, 'catalog.json');
        const saved = JSON.parse(await readFile(file, 'utf8'));
        saved.proof.signature = 'corrupt';
        await writeFile(file, JSON.stringify(saved));
        host = await start();
        assert.equal(await host.catalogSnapshot('cached'), null);
        await assert.rejects(readFile(file), /ENOENT/);
        await publish(3, '1.2.0');
        assert.equal((await host.catalogSnapshot('auto')).revision, 3);
    });
}

test('screenshot cache repairs corruption, rejects non-images and evicts the least recently used file', async t => {
    const { root, deps, publish } = await environment(t);
    const url = 'https://catalog.example/a.png';
    await publish(2, '1.1.0', { screenshot: url });
    let downloads = 0;
    const host = new AppManager(root, { ...deps, fetchScreenshot: async () => (++downloads === 1 ? Buffer.from('<html>not an image</html>') : icon) });
    await host.init();
    const [entry] = await host.catalog();
    const input = { appId: id, sha256: entry.sha256, index: 0, url };
    await assert.rejects(host.catalogScreenshot(input), /VERIFICATION_FAILED/);
    const result = await host.catalogScreenshot(input);
    const dir = path.join(root, 'catalog-cache', 'screenshots');
    const [name] = await readdir(dir);
    await writeFile(path.join(dir, name), 'corrupt');
    // Sparse files exercise the actual 100 MiB budget without downloading a large fixture.
    const oldest = path.join(dir, '0'.repeat(64));
    const recent = path.join(dir, '1'.repeat(64));
    for (const file of [oldest, recent]) {
        await writeFile(file, '');
        await truncate(file, 50 * 1024 * 1024);
    }
    await utimes(oldest, 1, 1);
    assert.equal(await host.catalogScreenshot(input), result);
    assert.equal(downloads, 3);
    assert.deepEqual((await readdir(dir)).sort(), [name, path.basename(recent)].sort());
});

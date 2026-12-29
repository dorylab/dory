import assert from 'node:assert/strict';
import { test } from 'node:test';

import { catalogEntrySchema, manifestSchema, type AppJob, type AppSnapshot } from '@getdory/app-protocol';
import { appScreenshots, applyJobEvent, catalogListings, datasourceListings, installStatus, isUpdateAvailable } from '../../lib/apps/catalog';
import extension from '../../../../tests/fixtures/apps/extension/dory.manifest.json';
import notes from '../../../../tests/fixtures/apps/memory/dory.manifest.json';

const manifest = manifestSchema.parse(notes);
assert.equal(manifest.type, 'datasource');
const installed = { manifest, enabled: true };
const snapshot: AppSnapshot = { platform: 'darwin', arch: 'arm64', installed: [installed], connections: [] };
const common = {
    version: '1.0.0',
    platform: 'darwin',
    arch: 'arm64',
    apiVersion: 1,
    publisher: 'dorylab',
    description: '',
    changelog: '',
    sha256: '0'.repeat(64),
    contentSha256: '1'.repeat(64),
    size: 123,
    url: 'https://example.org/release.doryapp',
};
const release = catalogEntrySchema.parse({
    ...common,
    name: manifest.name,
    id: manifest.id,
    type: manifest.type,
    driverName: manifest.driver.name,
    driverId: manifest.driver.id,
    capabilities: manifest.driver.capabilities,
    methods: manifest.driver.methods,
});

test('offline catalog keeps local apps manageable, including disabled apps', () => {
    const local = { ...installed, enabled: false };
    const apps = { ...snapshot, installed: [local] };
    assert.deepEqual(catalogListings(apps, [], true), [{ id: manifest.id, installed: local, compatible: false }]);
});

test('private builds never merge with remote catalog entries or artwork', () => {
    const id = 'local.example';
    const local = { ...installed, source: 'local' as const, manifest: { ...manifest, id } };
    const remote = { ...release, id, version: '2.0.0' };
    const media = { id, sha256: release.sha256, icon: 'https://example.org/remote.png', screenshots: [] };
    assert.deepEqual(catalogListings({ ...snapshot, installed: [local] }, [remote], false, [media]), [{ id, installed: local, compatible: false }]);
    assert.deepEqual(catalogListings({ ...snapshot, installed: [] }, [remote], false), []);
});

test('only a build matching the OS, CPU and Dory App API can be installed', () => {
    const unsupported = [
        { ...release, platform: 'linux' },
        { ...release, arch: 'x64' },
        { ...release, apiVersion: 3 },
        { ...release, minHostVersion: '999.0.0' },
    ];
    for (const other of unsupported) {
        assert.equal(catalogListings(snapshot, [other], false)[0].compatible, false);
        assert.deepEqual(catalogListings(snapshot, [other, release], false), [{ id: manifest.id, installed, compatible: true, release }]);
        assert.deepEqual(catalogListings(snapshot, [release, other], false), [{ id: manifest.id, installed, compatible: true, release }]);
    }
    assert.equal(catalogListings({ ...snapshot, installed: [] }, [release], true).length, 0);
});

test('only a matching build blocked by the host version prompts for a Dory upgrade', () => {
    const future = { ...release, minHostVersion: '999.0.0' };
    const linux = { ...future, platform: 'linux', arch: 'x64' };
    const server: AppSnapshot = {
        ...snapshot,
        platform: linux.platform,
        arch: linux.arch,
        installed: [],
        capabilities: { runtime: 'server', platform: linux.platform, arch: linux.arch, canManageApps: false, canManageDirectories: false, directoryMode: 'managed' },
    };
    for (const entries of [
        [future, linux],
        [linux, future],
    ]) {
        const [desktopItem] = catalogListings(snapshot, entries, true);
        assert.equal(desktopItem.installed, installed);
        assert.equal(desktopItem.incompatibility, 'hostVersion');
        assert.equal(desktopItem.compatible, false);
        const [serverItem] = catalogListings(server, entries, false);
        assert.equal(serverItem.incompatibility, 'hostVersion');
        assert.equal(serverItem.compatible, false);
    }
    assert.equal(catalogListings(snapshot, [linux], false)[0].incompatibility, 'platform');
    assert.equal(catalogListings(snapshot, [{ ...future, arch: 'x64' }], false)[0].incompatibility, 'platform');
    assert.equal(catalogListings(snapshot, [{ ...future, apiVersion: 3 }], false)[0].incompatibility, 'unsupported');
});

test('manual updates are strictly newer by numeric version', () => {
    assert.ok(isUpdateAvailable('0.9.8', '0.10.0'));
    assert.ok(!isUpdateAvailable('1.0.0', '1.0.0'));
    assert.ok(!isUpdateAvailable('1.0.0', '0.99.999'));
});

test('catalog artwork must match the exact release and falls back to the catalog preview', () => {
    const older = { ...release, screenshot: 'https://example.org/old.png' };
    const media = { id: release.id, sha256: release.sha256, icon: 'data:image/png;base64,abc', screenshots: ['https://example.org/a.png', 'https://example.org/b.png'] };
    const [current] = catalogListings(snapshot, [older], false, [media]);
    assert.equal(current.media?.icon, media.icon);
    assert.deepEqual(appScreenshots(current), media.screenshots);
    for (const other of [
        { ...media, id: 'other.app' },
        { ...media, sha256: 'f'.repeat(64) },
    ]) {
        const [entry] = catalogListings(snapshot, [older], false, [other]);
        assert.equal(entry.media, undefined);
        assert.deepEqual(appScreenshots(entry), [older.screenshot]);
    }
    assert.deepEqual(appScreenshots(catalogListings(snapshot, [], true, [media])[0]), []);
});

test('install progress never rounds up to completion before verification and activation', () => {
    const download: AppJob = { appId: release.id, action: 'install', phase: 'downloading', received: 999, total: 1000 };
    assert.deepEqual(installStatus(download), { phase: 'downloading', percent: 99 });
    assert.deepEqual(installStatus({ ...download, received: 1000 }), { phase: 'verifying' });
    for (const phase of ['preparing', 'verifying', 'installing', 'finishing'] as const) {
        assert.deepEqual(installStatus({ ...download, phase }), { phase });
    }
});

test('a job event replaces only its own task and settlement clears it after a reload', () => {
    const first: AppJob = { appId: release.id, action: 'install', phase: 'verifying', received: 50, total: 50 };
    const second: AppJob = { ...first, appId: 'other.app', action: 'update' };
    const snapshot = [first, second];
    const changed = applyJobEvent(snapshot, { type: 'job', job: { ...first, phase: 'installing' } });
    assert.deepEqual(changed, [second, { ...first, phase: 'installing' }]);
    assert.deepEqual(applyJobEvent(changed, { type: 'settled', appId: first.appId, error: 'APP_HEALTH_FAILED' }), [second]);
    assert.deepEqual(snapshot, [first, second]);
});

test('the catalog offers datasource and connection apps with separate permissions on the same API', () => {
    const app = manifestSchema.parse(extension);
    assert.equal(app.type, 'connection');
    const { id, name, publisher, apiVersion, type, target, permissions } = app;
    const feature = catalogEntrySchema.parse({ ...common, id, name, publisher, apiVersion, type, target, permissions });
    const listings = catalogListings(snapshot, [release, feature], false);
    assert.equal(listings.length, 2);
    assert.deepEqual(
        datasourceListings(listings).map(source => source.item.id),
        [manifest.id],
    );
    assert.ok(listings.every(item => item.compatible));
    const source = listings[0].release;
    assert.equal(source?.type, 'datasource');
    assert.deepEqual(source.methods, ['countPinned']);
    const connection = listings[1].release;
    assert.equal(connection?.type, 'connection');
    assert.deepEqual(connection.target.drivers, ['duckdb']);
    assert.deepEqual(connection.permissions, ['schema.read', 'data.read', 'data.aggregate', 'views.manage', 'workspace.openSqlConsole']);
});

test('database picker merges by app ID, honors the installed driver and keeps offline drivers', () => {
    assert.equal(release.type, 'datasource');
    const candidate = { ...release, driverName: 'Updated name' };
    const offline = datasourceListings(catalogListings(snapshot, [], false));
    assert.equal(offline.length, 1);
    const merged = datasourceListings(catalogListings(snapshot, [candidate], false));
    assert.equal(merged.length, 1);
    assert.equal(merged[0].label, manifest.driver.name);
    assert.equal(merged[0].item.installed, installed);
    const clean = { ...snapshot, installed: [] };
    const [remote] = datasourceListings(catalogListings(clean, [candidate], false));
    assert.equal(remote.label, candidate.driverName);
    assert.equal(remote.appName, candidate.name);
    assert.equal(remote.driverId, candidate.driverId);
    assert.deepEqual(datasourceListings(catalogListings(clean, [{ ...candidate, driverId: 'MySQL' }], false)), []);
    assert.deepEqual(datasourceListings(catalogListings(clean, [{ ...release, minHostVersion: '999.0.0' }], false)), []);
});

test('a disabled driver reserves its ID even when a different app uses different casing', () => {
    assert.equal(release.type, 'datasource');
    const local = { ...installed, enabled: false };
    const other = { ...release, id: 'another.studio', driverId: release.driverId.toUpperCase() };
    const items = datasourceListings(catalogListings({ ...snapshot, installed: [local] }, [other], false));
    assert.equal(items[0].item.installed?.enabled, false);
    assert.equal(items[1].item.driverConflict, true);
});

test('managed catalogs expose the same compatible drivers to platform admins and members', () => {
    for (const [platform, arch, compatible] of [
        ['linux', 'arm64', true],
        ['linux', 'x64', true],
        ['linux', 'ia32', false],
        ['darwin', 'arm64', true],
        ['darwin', 'x64', false],
    ] as const) {
        for (const canManageApps of [false, true]) {
            const server: AppSnapshot = {
                platform,
                arch,
                installed: [],
                connections: [],
                capabilities: { runtime: 'server', platform, arch, canManageApps, canManageDirectories: canManageApps, directoryMode: 'managed' },
            };
            const items = datasourceListings(catalogListings(server, [{ ...release, platform, arch }], false));
            assert.equal(items.length, compatible ? 1 : 0);
        }
    }
});

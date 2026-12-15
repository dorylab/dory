import assert from 'node:assert/strict';
import { test } from 'node:test';

import { catalogEntrySchema, manifestSchema, type AppJob, type AppSnapshot } from '@dory/app-protocol';
import { appScreenshots, applyJobEvent, catalogListings, installStatus, isUpdateAvailable } from '../../lib/apps/catalog';
import extension from '../../../../tests/fixtures/apps/extension/dory.manifest.json';
import notes from '../../../../tests/fixtures/apps/memory/dory.manifest.json';

const manifest = manifestSchema.parse(notes);
const installed = { manifest, enabled: true };
const snapshot: AppSnapshot = { platform: 'darwin', arch: 'arm64', installed: [installed], connections: [] };
const release = catalogEntrySchema.parse({
    name: manifest.name,
    id: manifest.id,
    version: '1.0.0',
    platform: 'darwin',
    arch: 'arm64',
    hostApi: 1,
    publisher: 'dorylab',
    description: '',
    changelog: '',
    sha256: '0'.repeat(64),
    contentSha256: '1'.repeat(64),
    size: 123,
    url: 'https://example.org/release.doryapp',
});

test('offline catalog keeps local apps manageable, including disabled apps', () => {
    const local = { ...installed, enabled: false };
    const apps = { ...snapshot, installed: [local] };
    assert.deepEqual(catalogListings(apps, [], true), [{ id: manifest.id, installed: local, compatible: false }]);
});

test('only a build matching the OS, CPU and host protocol can be installed', () => {
    const unsupported = [
        { ...release, platform: 'linux' },
        { ...release, arch: 'x64' },
        { ...release, hostApi: 3 },
    ];
    for (const other of unsupported) {
        assert.equal(catalogListings(snapshot, [other], false)[0].compatible, false);
        assert.deepEqual(catalogListings(snapshot, [other, release], false), [{ id: manifest.id, installed, compatible: true, release }]);
        assert.deepEqual(catalogListings(snapshot, [release, other], false), [{ id: manifest.id, installed, compatible: true, release }]);
    }
    assert.equal(catalogListings({ ...snapshot, installed: [] }, [release], true).length, 0);
});

test('manual updates are strictly newer by numeric version', () => {
    assert.ok(isUpdateAvailable('0.9.8', '0.10.0'));
    assert.ok(!isUpdateAvailable('1.0.0', '1.0.0'));
    assert.ok(!isUpdateAvailable('1.0.0', '0.99.999'));
});

test('catalog artwork must match the exact release and falls back to the legacy preview', () => {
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

test('the catalog can offer a driver and a feature app in one signed release', () => {
    const { id, name, publisher, hostApi, target } = manifestSchema.parse(extension);
    const feature = catalogEntrySchema.parse({ ...release, id, name, publisher, hostApi, target });
    const listings = catalogListings(snapshot, [release, feature], false);
    assert.equal(listings.length, 2);
    assert.ok(listings.every(item => item.compatible));
    assert.deepEqual(listings[1].release?.target?.drivers, ['duckdb']);
});

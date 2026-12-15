import assert from 'node:assert/strict';
import { test } from 'node:test';

import { catalogEntrySchema, manifestSchema, type AppSnapshot } from '@dory/app-protocol';
import { catalogListings, isUpdateAvailable } from '../../lib/apps/catalog';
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
    const unsupported = [{ ...release, platform: 'linux' }, { ...release, arch: 'x64' }, { ...release, hostApi: 2 }];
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

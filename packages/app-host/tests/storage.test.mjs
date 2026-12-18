import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { storageProfiles, driverConfig } from '../src/storage.ts';

test('binding is server-selected, redacted, application-scoped, and rotates secrets without remapping a tenant', async t => {
    const folder = await mkdtemp(join(tmpdir(), 'profile-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const config = join(folder, 'profiles.json'),
        credentialsFile = join(folder, 'private.json');
    const location = { bucket: 'demo-images', prefix: 'v1', region: 'us-east-1', pathStyle: true, endpoint: 'http://127.0.0.1:9000' };
    const profile = { appId: 'dory.lancedb-studio', label: 'staging', credentialsFile, location };
    const manifest = { id: profile.appId, type: 'datasource', driver: { methods: ['objectStorage'] } };
    const save = () => writeFile(config, JSON.stringify([profile]), { mode: 0o600 });
    await save();
    const creds = { accessKeyId: randomUUID(), secretAccessKey: randomUUID() };
    await writeFile(credentialsFile, JSON.stringify(creds), { mode: 0o600 });
    const [entry] = storageProfiles(config);
    assert.deepEqual(Object.keys(entry).sort(), ['appId', 'handle', 'label', 'location']);
    const ref = 'store:' + entry.handle;
    const lookup = () => driverConfig(manifest, ref, config);
    assert.deepEqual(lookup().storage, { ...location, ...creds });
    assert.throws(() => driverConfig({ ...manifest, id: 'other.app' }, ref, config));
    assert.throws(() => driverConfig({ ...manifest, driver: { methods: [] } }, ref, config));
    creds.secretAccessKey = randomUUID();
    await writeFile(credentialsFile, JSON.stringify(creds));
    assert.equal(lookup().storage.secretAccessKey, creds.secretAccessKey);
    await chmod(credentialsFile, 0o644);
    assert.throws(lookup);
    await chmod(credentialsFile, 0o600);
    location.prefix = 'v2';
    await save();
    assert.throws(lookup);
    location.prefix = 'v2/../v1';
    await save();
    assert.deepEqual(storageProfiles(config), []);
    location.prefix = 'v1';
    location.endpoint = 'https://example.invalid/path';
    await save();
    assert.deepEqual(storageProfiles(config), []);
});

test('remote credentials reach only a remote datasource and canonicalize the origin', () => {
    const remote = { endpoint: 'https://example.test:443/', username: 'reader', password: '', database: 'default' };
    const manifest = { type: 'datasource', driver: { fields: [{ key: 'remote', kind: 'remote', required: true }] } };
    assert.deepEqual(driverConfig(manifest, remote), { directory: '', remote: { ...remote, endpoint: 'https://example.test' } });
    assert.throws(() => driverConfig(manifest, '/path'), /INVALID_REQUEST/);
    assert.throws(() => driverConfig({ type: 'connection' }, remote), /DRIVER_INCOMPATIBLE/);
    const directory = { type: 'datasource', driver: { fields: [{ key: 'directory', kind: 'directory', required: true }] } };
    assert.throws(() => driverConfig(directory, remote), /DRIVER_INCOMPATIBLE/);
    for (const endpoint of ['file:///path', 'https://foo@example.test', 'https://example.test/path', 'https://example.test?token=foo']) {
        assert.throws(() => driverConfig(manifest, { ...remote, endpoint }));
    }
});

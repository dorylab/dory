import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { catalogEntrySchema } from '@getdory/app-protocol';
import { contentDigest, verifyManifest } from '../src/manager/archive.ts';
import { pickEntries } from '../src/manager/catalog.ts';

test('signed App API releases use the same newest compatible entry for media, listing, activation and recovery', () => {
    const target = process.platform === 'linux' ? 'server' : 'desktop';
    const base = { id: 'test.inspector', version: '0.1.0', platform: process.platform, arch: process.arch, apiVersion: 1 };
    const current = { ...base, version: '0.2.0' };
    const unsupported = { ...current, apiVersion: 2, version: '1.0.0' };
    const foreign = { ...current, platform: 'other', version: '2.0.0' };
    for (const entries of [
        [base, current, unsupported, foreign],
        [current, foreign, unsupported, base],
    ]) {
        assert.deepEqual(pickEntries(entries, target), [current]);
    }
});

test('catalog falls back to the current platform for display without replacing a compatible release', () => {
    const target = process.platform === 'linux' ? 'server' : 'desktop';
    const current = { id: 'test.inspector', version: '0.1.0', platform: process.platform, arch: process.arch, apiVersion: 1 };
    const future = { ...current, version: '1.0.0', minHostVersion: '999.0.0' };
    const foreign = { ...future, platform: 'other' };
    for (const entries of [
        [foreign, future],
        [future, foreign],
    ]) {
        assert.deepEqual(pickEntries(entries, target), [future]);
        assert.deepEqual(pickEntries([current, ...entries], target), [current]);
        assert.deepEqual(pickEntries([...entries, current], target), [current]);
    }
});

test('a signed release must describe exactly the access requested by the packaged app', async t => {
    const root = await mkdtemp(path.join(await realpath(tmpdir()), 'app-identity-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const fixture = new URL('../../../tests/fixtures/apps/extension/dory.manifest.json', import.meta.url);
    const manifest = JSON.parse(await readFile(fixture, 'utf8'));
    const { id, name, version, publisher, apiVersion, type, target, permissions } = manifest;
    await copyFile(fixture, path.join(root, 'dory.manifest.json'));
    await mkdir(path.join(root, 'frontend/out'), { recursive: true });
    await writeFile(path.join(root, 'frontend/out/index.html'), '<!doctype html>');
    const release = {
        id,
        name,
        version,
        publisher,
        apiVersion,
        platform: 'linux',
        arch: 'arm64',
        size: 1,
        url: 'https://example.org/app.doryapp',
        sha256: '0'.repeat(64),
        contentSha256: await contentDigest(root),
        description: '',
        changelog: '',
    };
    const entry = catalogEntrySchema.parse({ ...release, type, target, permissions: permissions.toReversed() });
    assert.deepEqual((await verifyManifest(root, entry)).manifest, manifest);
    for (const change of [
        { ...entry, permissions: permissions.filter(p => p !== 'views.manage') },
        { ...entry, permissions: permissions.filter(p => p !== 'workspace.openSqlConsole') },
        { ...entry, target: { drivers: ['duckdb', 'doris'] } },
        { ...entry, apiVersion: 2 },
        { ...entry, publisher: 'impostor' },
        { ...release, type: 'datasource', driverId: 'notes', driverName: 'Notes', capabilities: [], methods: [] },
    ]) {
        await assert.rejects(verifyManifest(root, catalogEntrySchema.parse(change)), /VERIFICATION_FAILED/);
    }
});

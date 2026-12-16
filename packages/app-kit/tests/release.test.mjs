import { minimalProject } from './fixture.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { x } from 'tar';
import { catalogSchema } from '@getdory/app-protocol';

import { check, pack } from '../release.mjs';
import { archive } from '../src/archive.mjs';

const manifest = {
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
async function project(t) {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'dory-release-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    await minimalProject(root, manifest);
    return root;
}

test('package creates platform-specific static archives with reproducible checksums', async t => {
    const root = await project(t);
    await writeFile(join(root, '.env'), 'SECRET=local');
    await pack({ root, manifest, version: '1.2.3' });
    const dist = join(root, 'dist');
    const catalog = catalogSchema.parse(JSON.parse(await readFile(join(dist, 'catalog-entry.json'))));
    assert.equal(catalog.apps.length, 3);
    assert.equal(catalog.apps[1].sha256, catalog.apps[2].sha256);
    for (const item of catalog.apps) {
        const dir = join(root, item.platform + item.arch);
        await mkdir(dir);
        const file = join(dist, basename(item.url));
        assert.equal(
            item.sha256,
            createHash('sha256')
                .update(await readFile(file))
                .digest('hex'),
        );
        const names = [];
        await x({ cwd: dir, file, onReadEntry: entry => names.push(entry.path) });
        assert.ok(!names.some(entry => entry.includes('.env') || entry.includes('driver/')));
        const html = await readFile(join(dir, 'frontend/out/index.html'), 'utf8');
        assert.equal(html.includes('/dory-app/local.test/1.2.3/'), item.platform === 'linux');
        assert.equal(JSON.parse(await readFile(join(dir, 'dory.manifest.json'))).version, '1.2.3');
        assert.deepEqual(JSON.parse(await readFile(join(dir, 'assets/dory-target.json'))), { platform: item.platform, arch: 'any' });
    }
    assert.equal(manifest.version, '1.0.0');
});

test('rejects invalid views, missing pages, reserved drivers and mismatched handshakes', async t => {
    const root = await project(t);
    await assert.rejects(check({ root, manifest: { ...manifest, workspace: { ...manifest.workspace, defaultView: 'sql-console' } } }), /Invalid workspace/);
    await assert.rejects(check({ root, manifest: { ...manifest, ui: { ...manifest.ui, entry: '/missing/' } } }), /missing/);
    const { permissions, target, ...common } = manifest;
    const driver = {
        id: 'duckdb',
        name: 'Example',
        entry: 'driver/index.cjs',
        fields: [{ key: 'directory', kind: 'directory', required: true }],
        methods: ['missing'],
        capabilities: ['catalog.list'],
    };
    const app = { ...common, type: 'datasource', driver };
    await assert.rejects(check({ root, manifest: app }), /reserved/);
    driver.id = 'local';
    await mkdir(join(root, 'driver/src'));
    for (const file of ['package.json', 'package-lock.json']) await writeFile(join(root, 'driver', file), '{}');
    await writeFile(join(root, 'driver/src/index.ts'), "exports.hello=()=>({protocolVersion:1, capabilities:['catalog.list'],methods:[]});exports.open=exports.test=()=>{};");
    await assert.rejects(check({ root, manifest: app }), /missing methods/);
});

test('archive refuses links, development scripts and private keys', async t => {
    const root = await project(t);
    const stage = join(root, 'stage');
    await mkdir(join(stage, 'frontend/out'), { recursive: true });
    const output = join(root, 'bad.doryapp');
    const file = join(stage, 'frontend/out/index.html');
    for (const content of ['@vite/client', '-----BEGIN OPENSSH PRIVATE KEY-----']) {
        await writeFile(file, content);
        await assert.rejects(archive(stage, output), /Private key or development/);
    }
    await rm(file);
    await symlink(join(root, 'main.ts'), file);
    await assert.rejects(archive(stage, output), /Unexpected link/);
});

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const release = new URL('../templates/common/scripts/release.mjs', import.meta.url);
const workflow = new URL('../templates/ci.yml', import.meta.url);

test('data source publication produces review materials bound to all three builds and the CI workflow', t => {
    const cwd = mkdtempSync(join(tmpdir(), 'dory-publish-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const manifest = { id: 'example.orders', publisher: 'example', type: 'datasource', version: '1.0.0' };
    const write = (name, value) => writeFileSync(join(cwd, name), JSON.stringify(value));
    const publish = () =>
        execFileSync(process.execPath, ['scripts/release.mjs'], {
            cwd,
            env: { ...process.env, GITHUB_REPOSITORY: 'example/orders' },
            stdio: 'pipe',
        });
    for (const name of ['scripts', '.github/workflows', 'assets']) mkdirSync(join(cwd, name), { recursive: true });
    cpSync(release, join(cwd, 'scripts/release.mjs'));
    cpSync(workflow, join(cwd, '.github/workflows/ci.yml'));
    write('package.json', { description: 'Orders data source', version: manifest.version });
    write('dory.manifest.json', { ...manifest, id: 'local.orders' });
    assert.throws(publish, /permanent app ID/);
    const packed = { ...manifest, ui: { root: 'frontend/out', entry: '/' }, minHostVersion: '0.44.0' };
    const stage = (runner, platform, arch, contents) => {
        const dir = join(cwd, 'packages', 'dory-app-' + runner);
        mkdirSync(dir, { recursive: true });
        write('dory.manifest.json', contents);
        write('assets/dory-target.json', { platform, arch });
        const name = [manifest.id, manifest.version, platform, arch].join('-') + '.doryapp';
        execFileSync('tar', ['-czf', join(dir, name), 'dory.manifest.json', 'assets/dory-target.json'], { cwd });
        write('dory.manifest.json', manifest);
    };
    stage('macos-15', 'darwin', 'arm64', packed);
    stage('ubuntu-24.04', 'linux', 'x64', packed);
    stage('ubuntu-24.04-arm', 'linux', 'arm64', { ...packed, minHostVersion: '0.40.0' });
    assert.throws(publish, /same manifest/);
    rmSync(join(cwd, 'release'), { recursive: true });
    stage('ubuntu-24.04-arm', 'linux', 'arm64', packed);
    publish();
    const read = suffix => JSON.parse(readFileSync(join(cwd, 'release', manifest.id + '.' + suffix + '.json')));
    assert.deepEqual(read('manifest'), packed);
    assert.deepEqual(read('registration'), {
        id: manifest.id,
        publisher: manifest.publisher,
        repository: 'example/orders',
        workflow: '.github/workflows/ci.yml',
        workflowSha256: createHash('sha256').update(readFileSync(workflow)).digest('hex'),
        description: 'Orders data source',
        screenshots: [],
    });
});

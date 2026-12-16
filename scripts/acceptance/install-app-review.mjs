// Install one reviewed App against the actual local tarballs before publication.
// The App's own npm lockfile remains authoritative, including integrity checks.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { servePackages } from './app-registry.mjs';

const [project, kit = '.tmp/dory-app-kit', mode] = process.argv.slice(2);
const root = resolve(project);
const data = async name => JSON.parse(await readFile(name, 'utf8'));
const { packages } = await data(join(root, 'package-lock.json'));
const index = await data(join(kit, 'packages.json'));
for (const name of ['app-kit', 'app-sdk', 'app-protocol', 'app-backend']) {
    assert.ok(packages['node_modules/@getdory/' + name], name + ' absent from lock');
}
for (const { manifest, integrity } of index) {
    const entry = packages['node_modules/' + manifest.name];
    if (!entry) continue;
    assert.equal(entry.version, manifest.version, manifest.name);
    assert.equal(entry.integrity, integrity, manifest.name);
}
const dir = await mkdtemp(join(tmpdir(), 'dory-review-'));
const server = await servePackages(kit);
try {
    const npmrc = join(dir, 'npmrc');
    await writeFile(npmrc, server.npmrc + '\n', { mode: 0o600 });
    if (mode !== '--check') {
        await promisify(execFile)('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, env: { ...process.env, npm_config_userconfig: npmrc } });
    }
    console.log('Verified local SDK and Backend package integrity for ' + root);
} finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
}

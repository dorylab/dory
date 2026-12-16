// Install a reviewed app against the actual local tarballs before publication.
// The app's own npm lockfile remains authoritative, including integrity checks.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { servePackages } from './app-registry.mjs';

const [project, kit = '.tmp/dory-app-kit', mode] = process.argv.slice(2);
assert.ok(project && (!mode || mode === '--check'), 'Expected PROJECT [KIT [--check]]');
const root = resolve(project);
const data = async name => JSON.parse(await readFile(name, 'utf8'));
const { schemaVersion, apiVersion } = await data(join(root, 'dory.manifest.json'));
const config = await data(join(root, 'dory.config.json'));
assert.equal(schemaVersion, 2);
assert.equal(apiVersion, 1);
assert.equal(config.frontend.toolchain, 'vite');
assert.equal(config.frontend.root, 'frontend');
assert.equal(config.backend.language, 'typescript');

const { packages } = await data(join(root, 'package-lock.json'));
const index = await data(join(kit, 'packages.json'));
const names = ['app-backend', 'app-kit', 'app-protocol', 'app-sdk', 'app-ui', 'create-app'].map(name => '@getdory/' + name);
assert.deepEqual(index.map(({ manifest }) => manifest.name).sort(), names);
const { dependencies, devDependencies } = await data(join(root, 'package.json'));
for (const { manifest, integrity } of index) {
    const { name, version } = manifest;
    assert.match(version, /^1\./, name);
    if (name === '@getdory/create-app') continue;
    assert.equal(dependencies[name] ?? devDependencies[name], version, name);
    const entry = packages['node_modules/' + name];
    assert.ok(entry && !entry.link, name + ' must be pinned in the npm lock');
    assert.equal(entry.version, version, name);
    assert.equal(entry.integrity, integrity, name);
}

// Verify all six tarballs before touching the project's dependencies.
const server = await servePackages(kit);
const dir = await mkdtemp(join(tmpdir(), 'dory-review-'));
try {
    if (mode !== '--check') {
        const npmrc = join(dir, 'npmrc');
        await writeFile(npmrc, server.npmrc + '\n', { mode: 0o600 });
        const npm = args =>
            promisify(execFile)('npm', [...args, '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: root, env: { ...process.env, npm_config_userconfig: npmrc } });
        // A lock can include canonical registry URLs. Seed npm's content-addressed
        // cache by integrity so ci works before the reviewed versions go public.
        for (const { file } of index) await npm(['cache', 'add', resolve(kit, file)]);
        await npm(['ci', '--prefer-offline']);
    }
    console.log('Verified the v2 project and six public Developer Kit packages for ' + root);
} finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
}

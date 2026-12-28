// Run after downloading all three CI artifacts. No registry credentials or signing key are needed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, data) => writeFileSync('release/' + path, JSON.stringify(data, null, 4) + '\n');
const { id, version, publisher, type } = read('dory.manifest.json');
const { description, version: packageVersion } = read('package.json');
const repository = process.env.GITHUB_REPOSITORY;
assert.equal(type, 'datasource', 'Automatic publication is available for data sources');
assert.match(id, /^(?!local\.)[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/, 'Set a permanent app ID outside local.*');
assert.match(publisher, /^(?!local$)[a-zA-Z][a-zA-Z0-9_-]{0,79}$/, 'Set a permanent publisher');
assert.equal(version, packageVersion, 'Use the same version in package.json and dory.manifest.json');
assert.match(version, /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/);
assert.match(repository, /^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/);
assert(description?.trim() && description.length <= 1000, 'Describe this data source in package.json');

mkdirSync('release');
let manifest;
let contractSha256;
for (const [runner, target] of [
    ['macos-15', 'darwin-arm64'],
    ['ubuntu-24.04', 'linux-x64'],
    ['ubuntu-24.04-arm', 'linux-arm64'],
]) {
    const filename = [id, version, target].join('-') + '.doryapp';
    const path = 'packages/dory-app-' + runner + '/' + filename;
    const unpack = (name) => execFileSync('tar', ['-xOzf', path, name], { maxBuffer: 4 * 1024 * 1024 });
    const packed = JSON.parse(unpack('dory.manifest.json'));
    assert.deepEqual([packed.type, packed.id, packed.publisher, packed.version], [type, id, publisher, version]);
    const platform = JSON.parse(unpack('assets/dory-target.json'));
    assert.equal(platform.platform + '-' + platform.arch, target);
    manifest ??= packed;
    assert.deepEqual(packed, manifest, 'All platforms must use the same manifest');
    if (packed.backend) {
        const digest = createHash('sha256').update(unpack('backend/contract.json')).digest('hex');
        contractSha256 ??= digest;
        assert.equal(digest, contractSha256, 'Backend contracts differ');
    }
    copyFileSync(path, 'release/' + filename);
}

const screenshots = existsSync('docs')
    ? readdirSync('docs')
          .filter((name) => name.endsWith('.png'))
          .sort()
    : [];
assert(screenshots.length <= 12, 'Use up to 12 screenshots');
for (const name of screenshots) {
    assert.match(name, /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.png$/);
    const file = lstatSync('docs/' + name);
    assert(file.isFile() && file.size > 0 && file.size <= 8 * 1024 ** 2, 'Invalid screenshot');
    copyFileSync('docs/' + name, 'release/' + name);
}

// Send these two files for App Center review on first publication and whenever permissions or sources change.
save(id + '.manifest.json', manifest);
save(id + '.registration.json', {
    id,
    publisher,
    repository,
    workflow: '.github/workflows/ci.yml',
    workflowSha256: createHash('sha256').update(readFileSync('.github/workflows/ci.yml')).digest('hex'),
    description,
    screenshots,
    contractSha256,
});

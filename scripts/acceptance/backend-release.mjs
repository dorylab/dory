// Assemble an unsigned review directory from the three independently built targets.
// Usage: node scripts/acceptance/backend-release.mjs DEST KIT_ZIP DISCOVER_REPO STUDIO_MAC STUDIO_ARM STUDIO_X64
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { catalogSchema, catalogMediaSchema } from '@getdory/app-protocol';

const [target, kit, discover, ...studio] = process.argv.slice(2);
assert.equal(studio.length, 3);
const read = async path => JSON.parse(await readFile(path, 'utf8'));
const output = async (name, value) => writeFile(join(target, name), JSON.stringify(value, null, 4) + '\n', { flag: 'wx' });
const checksums = new Map();
async function include(file, name = basename(file), digest) {
    const dest = join(target, name);
    const hash = createHash('sha256');
    for await (const part of createReadStream(file)) hash.update(part);
    const actual = hash.digest('hex');
    if (digest) assert.equal(actual, digest, name);
    if (checksums.has(name)) assert.equal(checksums.get(name), actual);
    else await copyFile(file, dest, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    checksums.set(name, actual);
}
await mkdir(target);
await include(kit);
const apps = [];
const media = new Map();
const logs = catalogSchema.parse(await read(join(discover, 'dist/catalog-entry.json')));
const screenshots = ['discover-logs.png', 'discover-details.png', 'discover-mapping.png'];
const icon = (await readFile(join(discover, 'assets/icon.png'))).toString('base64');
for (const name of screenshots) await include(join(discover, 'assets', name));
for (const entry of logs.apps) {
    const { id, sha256, platform, arch, version } = entry;
    assert.equal(id, 'dory.discover');
    const base = 'https://github.com/dorylab/discover/releases/download/v' + version + '/';
    const name = ['discover', version, platform, arch].join('-') + '.doryapp';
    await include(join(discover, 'dist', basename(new URL(entry.url).pathname)), name, sha256);
    apps.push({ ...entry, url: base + name, screenshot: base + screenshots[0], description: 'Read-only log exploration for ClickHouse, Apache Doris, DuckDB and StarRocks.' });
    media.set(sha256, { id, sha256, icon, screenshots: screenshots.map(file => base + file) });
}
for (const dir of studio) {
    const entry = await read(join(dir, 'entry.json'));
    const images = await read(join(dir, 'media-entry.json'));
    assert.equal(entry.id, 'dory.lancedb-studio');
    assert.equal(images.sha256, entry.sha256);
    const name = basename(new URL(entry.url).pathname);
    await include(join(dir, name), name, entry.sha256);
    for (const link of new Set([entry.screenshot, ...images.screenshots].filter(Boolean))) {
        const file = basename(new URL(link).pathname);
        await include(join(dir, file));
    }
    apps.push(entry);
    media.set(entry.sha256, images);
}
assert.equal(apps.length, 6);
for (const entry of apps) assert.equal(entry.backend?.runtime, 'javascript');
const base = { schemaVersion: 1, revision: 1 };
await output('catalog.draft.json', catalogSchema.parse({ ...base, apps }));
await output('media.draft.json', catalogMediaSchema.parse({ ...base, apps: [...media.values()] }));
await writeFile(join(target, 'SHA256SUMS'), Array.from(checksums, ([file, digest]) => digest + '  ' + file + '\n').join(''), { flag: 'wx' });
console.log('Verified', apps.length, 'archives. Local drafts only. Set a monotonic revision and confirm release URLs before signing.');

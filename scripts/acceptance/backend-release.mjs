// Assemble an unsigned review directory from the three independently built targets.
// Usage: node scripts/acceptance/backend-release.mjs DEST KIT_ZIP DISCOVER_REPO STUDIO_REPO
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { catalogSchema, catalogMediaSchema } from '@getdory/app-protocol';

const [target, kit, discover, studio] = process.argv.slice(2);
assert.ok(studio);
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
async function collect(repo, id, targets, images, description) {
    const icon = (await readFile(join(repo, 'assets/icon.png'))).toString('base64');
    for (const name of images) await include(join(repo, 'assets', name));
    for (const dir of targets) {
        const listings = catalogSchema.parse(await read(join(dir, 'catalog-entry.json')));
        for (const entry of listings.apps) {
            assert.equal(entry.id, id);
            assert.equal(entry.backend?.runtime, 'javascript');
            assert.equal(entry.backend.abiVersion, 1);
            assert.match(entry.contractSha256, /^[a-f0-9]{64}$/);
            const base = 'https://github.com/dorylab/' + id.slice('dory.'.length) + '/releases/download/v' + entry.version + '/';
            const file = [id, entry.version, entry.platform, entry.arch].join('-') + '.doryapp';
            assert.equal(basename(new URL(entry.url).pathname), file);
            await include(join(dir, file), file, entry.sha256);
            apps.push({ ...entry, url: base + file, screenshot: base + images[0], description });
            media.set(entry.sha256, { id, sha256: entry.sha256, icon, screenshots: images.map(name => base + name) });
        }
    }
}
await collect(
    discover,
    'dory.discover',
    [join(discover, 'dist/rc-v2')],
    ['discover-logs.png', 'discover-details.png', 'discover-mapping.png'],
    'Read-only log exploration for ClickHouse, Apache Doris, DuckDB and StarRocks.',
);
await collect(
    studio,
    'dory.lancedb-studio',
    ['darwin-arm64', 'linux-arm64', 'linux-x64'].map(target => join(studio, 'dist/rc-v2', target)),
    ['studio-gallery.png', 'studio-table.png', 'studio-similar.png', 'studio-versions.png'],
    'Browse local datasets, compare similar records and inspect versions in LanceDB.',
);
assert.equal(apps.length, 6);
for (const entry of apps) assert.equal(entry.backend?.runtime, 'javascript');
const base = { schemaVersion: 2, revision: 1 };
await output('catalog.draft.json', catalogSchema.parse({ ...base, apps }));
await output('media.draft.json', catalogMediaSchema.parse({ ...base, apps: [...media.values()] }));
await writeFile(join(target, 'SHA256SUMS'), Array.from(checksums, ([file, digest]) => digest + '  ' + file + '\n').join(''), { flag: 'wx' });
console.log('Verified', apps.length, 'archives. Local drafts only. Set a monotonic revision and confirm release URLs before signing.');

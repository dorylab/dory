// Read only known local QA artifacts. The disposable fixture signs the final catalog.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { catalogSchema } from '@getdory/app-protocol';
import { extractArchive, verifyManifest } from '@dory/app-host/manager/archive';
import { archive } from '../../packages/app-kit/src/archive.mjs';
export const candidate = async (project, expected, folder, arch, platform, catalog = 'catalog-entry.json') => {
    const raw = catalogSchema.parse(JSON.parse(await readFile(path.join(folder, catalog), 'utf8')));
    const entry = raw.apps.find(row => row.id === expected && row.platform === platform && row.arch === arch);
    assert.ok(entry, 'Missing release candidate ' + expected + ' for ' + platform + '-' + arch);
    const file = path.join(folder, path.basename(new URL(entry.url).pathname));
    assert.equal(
        createHash('sha256')
            .update(await readFile(file))
            .digest('hex'),
        entry.sha256,
    );
    const screenshot =
        expected === 'dory.databend-studio'
            ? path.join(project, 'docs/gallery/databases.png')
            : path.join(project, 'assets', expected === 'dory.lancedb-studio' ? 'studio-gallery.png' : 'discover-logs.png');
    return { project, file, screenshot, entry: { ...entry, screenshot: 'https://example.invalid/' + path.basename(screenshot) } };
};
// Create a disposable patch release from verified candidate bytes. Never modify
// an input package, reuse the private catalog key, or contact a real registry.
export async function patchRelease(directory, source) {
    const dir = path.join(directory, source.entry.id);
    await mkdir(dir);
    await extractArchive(source.file, dir, new AbortController().signal);
    const { manifest } = await verifyManifest(dir, source.entry);
    const version = manifest.version.replace(/\d+$/, n => String(Number(n) + 1));
    const file = dir + '.doryapp';
    await writeFile(path.join(dir, 'dory.manifest.json'), JSON.stringify({ ...manifest, version }));
    return { ...source, file, entry: { ...source.entry, version, ...(await archive(dir, file)), url: 'https://example.invalid/' + path.basename(file) } };
}

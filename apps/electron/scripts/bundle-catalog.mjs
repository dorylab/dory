import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tsImport } from 'tsx/esm/api';

// Package signed metadata only. The host selects the appropriate platform at runtime.
export async function bundleCatalog(appDir) {
    const fetchAsset = (url, signal) => fetch(url, { signal, credentials: 'omit' });
    const directory = join(appDir, 'dist-electron/main/apps');
    const file = join(directory, 'catalog-snapshot.json');
    const trust = JSON.parse(await readFile(join(directory, 'trust.json'), 'utf8'));
    await rm(file, { force: true });
    if (!trust.publicKey) return;

    const { readCatalog, readMediaProof, decodeMedia } = await tsImport('@dory/app-host/manager/catalog', import.meta.url);
    const { url, proof, catalog } = await readCatalog(fetchAsset, trust);
    const snapshot = { url, proof };
    try {
        const media = await readMediaProof(fetchAsset, url);
        decodeMedia(media, trust, catalog);
        snapshot.media = media;
    } catch {
        console.warn('Signed app icons unavailable. Packaging the verified catalog without icons.');
    }
    await writeFile(file, JSON.stringify(snapshot));
}

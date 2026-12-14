// Run with tsx and the path to a checkout of github.com/cloudflare/cloudflare-docs.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { catalogEntry } from '../lib/ai/model/cloudflare-catalog-entry';

async function refresh(root: string) {
    const models = [];
    for (const name of ['catalog-models', 'workers-ai-models']) {
        const directory = path.join(root, 'src/content', name);
        for (const file of await readdir(directory)) {
            if (!file.endsWith('.json')) continue;
            const model = catalogEntry(JSON.parse(await readFile(path.join(directory, file), 'utf8')), undefined, true);
            if (model) models.push(model);
        }
    }
    if (!models.length) throw new Error('No compatible Cloudflare models found.');
    const sorted = models.sort((a, b) => a.id.localeCompare(b.id));
    await writeFile(new URL('../lib/ai/model/cloudflare-work-models.json', import.meta.url), JSON.stringify(sorted, null, 4) + '\n');
}
void refresh(process.argv[2]);

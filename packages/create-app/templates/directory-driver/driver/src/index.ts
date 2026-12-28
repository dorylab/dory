import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, open as openFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { defineDriver } from '@getdory/app-protocol/driver';
import manifest from '../../dory.manifest.json' with { type: 'json' };
import { item, items } from './items.ts';

export const { hello, test, open } = defineDriver({
    features: manifest.driver,
    async open({ directory }, signal) {
        // One small JSON file per record in a dedicated directory.
        async function read(signal: AbortSignal) {
            const files = (await readdir(directory)).filter((file) => file.endsWith('.json')).sort();
            const rows = [];
            for (const file of files) {
                signal.throwIfAborted();
                const handle = await openFile(join(directory, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
                try {
                    const stat = await handle.stat();
                    if (!stat.isFile() || stat.size > 4096) throw Error('INVALID_DIRECTORY');
                    const row = item.parse(JSON.parse(await handle.readFile({ encoding: 'utf8', signal })));
                    if (row.id + '.json' !== file) throw Error('INVALID_DIRECTORY');
                    rows.push(row);
                } finally {
                    await handle.close();
                }
            }
            return rows;
        }

        await read(signal);
        return items({
            read,
            async insert(row, signal) {
                // Publish the complete file atomically. link refuses to overwrite a duplicate ID.
                const temporary = join(directory, '.' + randomUUID() + '.tmp');
                await writeFile(temporary, JSON.stringify(row), { flag: 'wx', mode: 0o600 });
                try {
                    signal.throwIfAborted();
                    await link(temporary, join(directory, row.id + '.json'));
                } finally {
                    await unlink(temporary);
                }
            },
            close() {},
        });
    },
});

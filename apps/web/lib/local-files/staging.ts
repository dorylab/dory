import { constants, createWriteStream } from 'node:fs';
import { lstat, mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

import { getRuntimeForServer } from '@dory/shared/runtime';
import { checkLocalFileSource } from '@/lib/connection/duckdb-paths';

// Never let a parser reopen a mutable Web source by name. Pin the checked
// file, then read an operation-private copy shared by all sheets.
export async function withStagedSources<T>(organizationId: string, action: (stage: (file: string) => Promise<string>) => Promise<T>) {
    if (getRuntimeForServer() === 'desktop') return action(async file => file);
    const directory = await mkdtemp(path.join(tmpdir(), 'dory-open-files-'));
    const copies = new Map<string, string>();
    try {
        return await action(async file => {
            const existing = copies.get(file);
            if (existing) return existing;
            const source = { backend: 'serverPath' as const, filePath: file };
            checkLocalFileSource(organizationId, source);
            const before = await lstat(file, { bigint: true });
            const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
            try {
                const stat = await handle.stat({ bigint: true });
                checkLocalFileSource(organizationId, source);
                if (!stat.isFile() || stat.nlink !== BigInt(1) || stat.dev !== before.dev || stat.ino !== before.ino) throw new Error('Local Files source changed while opening.');
                const target = path.join(directory, String(copies.size) + path.extname(file));
                await pipeline(handle.createReadStream({ autoClose: false }), createWriteStream(target, { flags: 'wx', mode: 0o600 }));
                const after = await handle.stat({ bigint: true });
                if (stat.size !== after.size || stat.mtimeNs !== after.mtimeNs) throw new Error('Local Files source changed while reading.');
                copies.set(file, target);
                return target;
            } finally {
                await handle.close();
            }
        });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}

import fs from 'node:fs/promises';
import path from 'node:path';

export async function readPgVersion(dataDir: string): Promise<number | null> {
    let content: string;
    try {
        content = await fs.readFile(path.join(dataDir, 'PG_VERSION'), 'utf8');
    } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
        const entries = await fs.readdir(dataDir).catch(error => {
            if (error.code === 'ENOENT') return [];
            throw error;
        });
        if (entries.length) throw new Error(`Missing PG_VERSION in nonempty PGlite directory: ${dataDir}`);
        return null;
    }
    if (!/^\d+$/.test(content.trim())) throw new Error(`Invalid PG_VERSION in ${dataDir}`);
    return Number(content.trim());
}

export const CURRENT_PG_VERSION = 19;

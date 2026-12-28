import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

export async function setup(t: TestContext) {
    const directory = await mkdtemp(join(tmpdir(), 'dory-items-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    await cp(new URL('../../fixtures/data/', import.meta.url), directory, { recursive: true });
    return { config: { directory }, network: undefined };
}

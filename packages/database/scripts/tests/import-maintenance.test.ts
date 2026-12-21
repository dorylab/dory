import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runPgliteMigrations } from '../../src/pglite/run-migrations';
import { getPgliteClient, resetPgliteClient } from '../../src/postgres/client/pglite';
import { PostgresImportRunsRepository } from '../../src/postgres/impl/import-runs';

test('import scheduling ignores drafts, recovers active jobs and sleeps after cleanup', async t => {
    const path = await mkdtemp(join(tmpdir(), 'dory-import-'));
    const previous = { DB_TYPE: process.env.DB_TYPE, PGLITE_DB_PATH: process.env.PGLITE_DB_PATH };
    t.after(async () => {
        await resetPgliteClient();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await rm(path, { recursive: true, force: true });
    });
    process.env.DB_TYPE = 'pglite';
    process.env.PGLITE_DB_PATH = join(path, 'db');
    await runPgliteMigrations(await getPgliteClient());
    const repo = new PostgresImportRunsRepository();
    await repo.init();
    const artifactsExpireAt = new Date(Date.now() + 30 * 86_400_000);
    const run = await repo.create({ organizationId: 'org', createdByUserId: 'user', artifactsExpireAt });
    assert.equal(await repo.nextMaintenanceAt(), null);
    await repo.update('org', run.id, { status: 'queued' });
    const due = await repo.nextMaintenanceAt();
    assert.ok(due !== null && due <= Date.now());
    const heartbeatAt = new Date();
    await repo.update('org', run.id, { status: 'running', heartbeatAt });
    assert.equal(await repo.nextMaintenanceAt(), heartbeatAt.getTime() + 30_001);
    await repo.update('org', run.id, { status: 'completed' });
    assert.equal(await repo.nextMaintenanceAt(), artifactsExpireAt.getTime() + 1);
    await repo.update('org', run.id, { artifactsExpireAt: null });
    assert.equal(await repo.nextMaintenanceAt(), null);
});

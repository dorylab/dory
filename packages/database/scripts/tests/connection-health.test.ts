import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { runPgliteMigrations } from '../../src/pglite/run-migrations';
import { getPgliteClient, resetPgliteClient } from '../../src/postgres/client/pglite';
import { PostgresConnectionsRepository } from '../../src/postgres/impl/connections';
import { getDatabaseProvider } from '../../src/provider';

test('checking a file connection leaves the pool configuration timestamp unchanged', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dory-health-'));
    const previous = { DB_TYPE: process.env.DB_TYPE, PGLITE_DB_PATH: process.env.PGLITE_DB_PATH, DS_SECRET_KEY: process.env.DS_SECRET_KEY };
    try {
        process.env.DB_TYPE = 'pglite';
        process.env.PGLITE_DB_PATH = join(directory, 'db');
        process.env.DS_SECRET_KEY = randomBytes(32).toString('base64');
        assert.equal(getDatabaseProvider(), 'pglite');
        const db = await getPgliteClient();
        await runPgliteMigrations(db);
        await db.execute(sql`INSERT INTO "user"(id,name,email,email_verified) VALUES ('owner','Owner','owner@example.test',true)`);
        await db.execute(sql`INSERT INTO organizations(id,name,owner_user_id) VALUES ('org','Org','owner')`);
        const repository = new PostgresConnectionsRepository();
        await repository.init();
        const { connection } = await repository.create('owner', 'org', {
            connection: { name: 'Stories', organizationId: 'org', type: 'duckdb', engine: 'duckdb', host: null, port: null, path: join(directory, 'test.duckdb') },
            identities: [],
        });
        await repository.updateLastCheck(connection.id, { organizationId: 'org', status: 'ok', tookMs: 7 });
        const checked = await repository.getById('org', connection.id);
        assert.equal(checked?.connection.lastCheckStatus, 'ok');
        assert.equal(checked?.connection.lastCheckLatencyMs, 7);
        assert.deepEqual(checked?.connection.updatedAt, connection.updatedAt);
    } finally {
        await resetPgliteClient();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await rm(directory, { recursive: true, force: true });
    }
});

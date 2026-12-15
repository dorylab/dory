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

test('explicit MySQL relabel preserves connection and identity IDs and their encrypted secrets after reopening', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dory-relabel-'));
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
        const connection = {
            name: 'Legacy',
            organizationId: 'org',
            host: 'fe',
            port: 19030,
            database: 'logs',
            type: 'mysql' as const,
            engine: 'mysql',
            options: '{"timezone":"Z"}',
        };
        const identity = { name: 'Reader', username: 'reader', organizationId: 'org', connectionId: '', isDefault: true };
        const ssh = { connectionId: '', enabled: true, host: 'jump', username: 'reader', authMethod: 'password' };
        const created = await repository.create('owner', 'org', {
            connection,
            identities: [{ ...identity, password: 'database-secret' }],
            ssh: { ...ssh, password: 'tunnel-secret' },
            tls: { mode: 'verify-ca', caCertificateContent: 'certificate' },
        });
        const id = created.connection.id;
        const identityId = created.identities[0].id;
        for (const type of ['doris', 'starrocks'] as const) {
            await repository.update('org', id, {
                connection: { ...connection, type },
                identities: [{ ...identity, id: identityId, connectionId: id }],
                ssh: { ...ssh, connectionId: id },
                tls: { mode: 'verify-ca' },
            });
            const item = await repository.getById('org', id);
            assert.equal(item?.connection.type, type);
            assert.equal(item?.connection.engine, type);
            assert.equal(item?.connection.port, 19030);
            assert.equal(item?.connection.options, connection.options);
            assert.equal(item?.identities[0].id, identityId);
            assert.equal(item?.identities.length, 1);
        }
        await resetPgliteClient();
        const reopened = new PostgresConnectionsRepository();
        await reopened.init();
        const [item] = await reopened.list('org');
        assert.equal(item.connection.id, id);
        assert.equal(item.connection.type, 'starrocks');
        assert.equal((await reopened.getIdentityPlainSecrets('org', identityId)).password, 'database-secret');
        assert.equal((await reopened.getSshPlainSecrets('org', id))?.password, 'tunnel-secret');
        assert.equal((await reopened.getTlsPlainSecrets('org', id))?.caCertificateContent, 'certificate');
    } finally {
        await resetPgliteClient();
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await rm(directory, { recursive: true, force: true });
    }
});

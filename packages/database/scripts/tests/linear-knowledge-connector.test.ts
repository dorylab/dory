import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { PostgresDBClient } from '@dory/shared';
import { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { Pool } from 'pg';

import { PostgresKnowledgeRepository } from '../../src/postgres/impl/knowledge';
import { knowledgeConnectors, knowledgeConnectorSyncJobs, knowledgeModels, knowledgeSources } from '../../src/postgres/schemas/knowledge';

async function storage(legacy = false) {
    const postgresUrl = process.env.DORY_LINEAR_TEST_POSTGRES_URL;
    let db: PostgresDBClient;
    let client: { close: () => Promise<void> };
    let execute: (sql: string) => Promise<unknown>;
    if (postgresUrl) {
        const schemaName = `linear_test_${randomUUID().replaceAll('-', '')}`;
        const admin = new Pool({ connectionString: postgresUrl });
        await admin.query(`CREATE DATABASE ${schemaName}`);
        const databaseUrl = new URL(postgresUrl);
        databaseUrl.pathname = `/${schemaName}`;
        const pool = new Pool({ connectionString: databaseUrl.toString() });
        db = drizzlePg(pool);
        execute = sql => pool.query(sql);
        if (!legacy) await migratePg(db, { migrationsFolder: new URL('../../src/postgres/migrations', import.meta.url).pathname, migrationsSchema: 'drizzle' });
        client = {
            close: async () => {
                await pool.end();
                await admin.query(`DROP DATABASE ${schemaName}`);
                await admin.end();
            },
        };
    } else {
        const pglite = new PGlite();
        db = drizzle(pglite) as unknown as PostgresDBClient;
        execute = sql => pglite.exec(sql);
        if (!legacy) await migrate(db as unknown as ReturnType<typeof drizzle>, { migrationsFolder: new URL('../../src/pglite/migrations', import.meta.url).pathname });
        client = pglite;
    }
    if (legacy) {
        const engine = postgresUrl ? 'postgres' : 'pglite';
        const journal = JSON.parse(await readFile(new URL(`../../src/${engine}/migrations/meta/_journal.json`, import.meta.url), 'utf8'));
        for (const entry of journal.entries.filter((entry: { idx: number }) => entry.idx <= 31)) {
            const sql = await readFile(new URL(`../../src/${engine}/migrations/${entry.tag}.sql`, import.meta.url), 'utf8');
            for (const statement of sql.split('--> statement-breakpoint')) if (statement.trim()) await execute(statement);
        }
    }
    return { db, client, execute };
}

async function fixture() {
    const { db, client } = await storage();
    await db.insert(knowledgeModels).values({ id: 'model', name: 'Model', organizationId: 'org' });
    const repository = new PostgresKnowledgeRepository();
    await repository.init(db as unknown as PostgresDBClient);
    const credential = await repository.linear.saveCredential({
        organizationId: 'org',
        workspaceId: 'workspace',
        workspaceName: 'Workspace',
        apiKeyEncrypted: 'encrypted-key',
    });
    const connector = await repository.createLinearConnector({
        organizationId: 'org',
        knowledgeModelId: 'model',
        credentialId: credential.id,
        projectIds: ['project'],
        createdBy: 'admin',
    });
    return { client, db, repository, credential, connector };
}
const file = { path: 'document/stable-id.md', title: 'Revenue definition', contentText: '# Net revenue', sha: 'v1', sourceUrl: 'https://linear.app/dory/document/revenue' };

test('0032 migrations match and preserve existing GitHub rows when upgrading a pre-Linear database', async () => {
    const pg = await readFile(new URL('../../src/postgres/migrations/0032_linear_knowledge_connector.sql', import.meta.url), 'utf8');
    assert.equal(pg, await readFile(new URL('../../src/pglite/migrations/0032_linear_knowledge_connector.sql', import.meta.url), 'utf8'));
    const client = new PGlite();
    try {
        const journal = JSON.parse(await readFile(new URL('../../src/pglite/migrations/meta/_journal.json', import.meta.url), 'utf8'));
        for (const entry of journal.entries.filter((entry: { idx: number }) => entry.idx < 31)) {
            const sql = await readFile(new URL(`../../src/pglite/migrations/${entry.tag}.sql`, import.meta.url), 'utf8');
            for (const statement of sql.split('--> statement-breakpoint')) if (statement.trim()) await client.exec(statement);
        }
        await client.exec(`INSERT INTO knowledge_models (id, organization_id, name) VALUES ('model', 'org', 'Model');
            INSERT INTO knowledge_connectors (id, organization_id, knowledge_model_id, provider, installation_id, repository_id, repository_full_name, default_branch) VALUES ('github', 'org', 'model', 'github', '10', '20', 'dory/docs', 'main');`);
        for (const statement of pg.split('--> statement-breakpoint')) if (statement.trim()) await client.exec(statement);
        const result = await client.query<{ repository_full_name: string; provider: string }>('SELECT provider, repository_full_name FROM knowledge_connectors');
        assert.deepEqual(result.rows, [{ provider: 'github', repository_full_name: 'dory/docs' }]);
    } finally {
        await client.close();
    }
});

test('complete snapshots preserve source identity, update renamed titles, retain unchanged timestamps, and clean only owned sources', async () => {
    const { client, db, repository, connector } = await fixture();
    try {
        await db
            .insert(knowledgeSources)
            .values({ id: 'manual', organizationId: 'org', knowledgeModelId: 'model', fileName: 'manual.md', format: 'markdown', contentText: 'Keep me', byteSize: 7 });
        await repository.applyConnectorSnapshot({ connectorId: connector.id, files: [file] });
        const first = (await repository.listKnowledgeSources({ organizationId: 'org', knowledgeModelId: 'model' })).find(source => source.connectorId)!;
        assert.equal(first.sourceUrl, file.sourceUrl);
        assert.equal(first.connectorProvider, 'linear');
        assert.equal(first.fileName, 'Revenue definition');
        assert.equal((await repository.getKnowledgeSource({ organizationId: 'org', knowledgeModelId: 'model', id: first.id })).fileName, 'Revenue definition');
        assert.equal((await repository.searchKnowledgeSources({ organizationId: 'org', knowledgeModelId: 'model', query: 'revenue' }))[0].fileName, 'Revenue definition');
        assert.match((await db.select().from(knowledgeSources).where(eq(knowledgeSources.id, first.id)))[0].fileName, / · .* · stable-id\.md$/);
        await repository.applyConnectorSnapshot({ connectorId: connector.id, files: [file] });
        const unchanged = await repository.getKnowledgeSource({ organizationId: 'org', knowledgeModelId: 'model', id: first.id });
        assert.equal(unchanged.updatedAt.getTime(), first.updatedAt.getTime());
        assert.equal(unchanged.remoteRevision, file.sha);
        await repository.applyConnectorSnapshot({ connectorId: connector.id, files: [{ ...file, title: 'Renamed', sha: 'v2', contentText: '# Renamed revenue' }] });
        const renamed = await repository.getKnowledgeSource({ organizationId: 'org', knowledgeModelId: 'model', id: first.id });
        assert.equal(renamed.fileName, 'Renamed');
        assert.equal(renamed.remoteRevision, 'v2');
        assert.equal((await repository.getKnowledgeSource({ organizationId: 'org', knowledgeModelId: 'model', id: 'manual' })).remoteRevision, null);
        assert.equal(renamed.contentText, '# Renamed revenue');
        assert.equal((await repository.searchKnowledgeSources({ organizationId: 'org', knowledgeModelId: 'model', query: 'revenue' }))[0].sourceUrl, file.sourceUrl);
        await assert.rejects(repository.applyConnectorSnapshot({ connectorId: connector.id, files: [{ ...file, contentText: 'x'.repeat(10_000_001) }] }), /10 MB|large|exceed/i);
        assert.equal((await repository.getKnowledgeSource({ organizationId: 'org', knowledgeModelId: 'model', id: first.id })).contentText, '# Renamed revenue');
        await repository.applyConnectorSnapshot({ connectorId: connector.id, files: [] });
        assert.deepEqual(
            (await repository.listKnowledgeSources({ organizationId: 'org', knowledgeModelId: 'model' })).map(source => source.id),
            ['manual'],
        );
    } finally {
        await client.close();
    }
});

test('queue coalesces concurrent requests and accepts a follow-up event during a running snapshot', async () => {
    const { client, repository, connector } = await fixture();
    try {
        const queued = await Promise.all([repository.queueConnectorSync({ connectorId: connector.id }), repository.queueConnectorSync({ connectorId: connector.id })]);
        assert.equal(queued[0].id, queued[1].id);
        const first = (await repository.claimConnectorSyncJob())!;
        assert.equal(first.attempts, 1);
        assert.equal(await repository.claimConnectorSyncJob(), null);
        const followup = await repository.queueConnectorSync({ connectorId: connector.id });
        assert.notEqual(followup.id, first.id);
        await repository.applyConnectorSnapshot({ connectorId: connector.id, configRevision: first.configRevision, jobId: first.id, leaseToken: first.leaseToken!, files: [file] });
        await repository.finishConnectorSyncJob({ jobId: first.id, connectorId: connector.id, leaseToken: first.leaseToken! });
        assert.equal((await repository.claimConnectorSyncJob())?.id, followup.id);
    } finally {
        await client.close();
    }
});

test('scope revision, stale leases, and disconnect prevent stale snapshots from recreating content', async () => {
    const { client, db, repository, connector } = await fixture();
    try {
        await repository.queueConnectorSync({ connectorId: connector.id });
        const job = (await repository.claimConnectorSyncJob())!;
        await repository.updateLinearProjects({ organizationId: 'org', connectorId: connector.id, projectIds: ['another'] });
        await assert.rejects(repository.applyConnectorSnapshot({ connectorId: connector.id, configRevision: job.configRevision, files: [file] }), /selection changed/);
        await repository.queueConnectorSync({ connectorId: connector.id });
        const abandoned = (await repository.claimConnectorSyncJob())!;
        await db
            .update(knowledgeConnectorSyncJobs)
            .set({ updatedAt: new Date(Date.now() - 6 * 60_000) })
            .where(eq(knowledgeConnectorSyncJobs.id, abandoned.id));
        await repository.recoverConnectorSyncJobs();
        const reclaimed = (await repository.claimConnectorSyncJob())!;
        assert.notEqual(reclaimed.leaseToken, job.leaseToken);
        await assert.rejects(repository.applyConnectorSnapshot({ connectorId: connector.id, jobId: job.id, leaseToken: job.leaseToken!, files: [file] }), /lease expired/);
        await repository.finishConnectorSyncJob({ connectorId: connector.id, jobId: job.id, leaseToken: job.leaseToken!, error: 'stale' });
        assert.equal((await repository.getConnectorById(connector.id)).status, 'syncing');
        await repository.deleteConnector({ organizationId: 'org', connectorId: connector.id });
        await assert.rejects(repository.applyConnectorSnapshot({ connectorId: connector.id, files: [file] }), /unavailable/);
        assert.equal((await db.select().from(knowledgeSources)).length, 0);
    } finally {
        await client.close();
    }
});

test('credential updates are tenant-scoped, versioned and invalidate old jobs without losing content', async () => {
    const { client, db, repository, connector, credential } = await fixture();
    try {
        await assert.rejects(repository.linear.getCredential('other-org', credential.id), /not found/);
        assert.deepEqual(await repository.linear.listCredentials('other-org'), []);
        const safe = (await repository.linear.listCredentials('org'))[0];
        assert.equal('apiKeyEncrypted' in safe, false);
        await repository.applyConnectorSnapshot({ connectorId: connector.id, files: [file] });
        const oldJob = (await repository.claimConnectorSyncJob())!;
        const updated = await repository.linear.saveCredential({
            organizationId: 'org',
            workspaceId: 'workspace',
            workspaceName: 'Renamed workspace',
            apiKeyEncrypted: 'new-encrypted',
            credentialId: credential.id,
        });
        assert.equal(updated.id, credential.id);
        assert.equal(updated.version, credential.version + 1);
        assert.equal(await repository.linear.invalidateCredential('org', credential.id, credential.version), false);
        assert.equal((await repository.linear.getCredential('org', credential.id)).status, 'active');
        const after = await repository.getConnectorById(connector.id);
        assert.equal(after.status, 'pending');
        assert.equal(after.linearWorkspaceName, 'Renamed workspace');
        assert.ok(after.configRevision > connector.configRevision);
        await assert.rejects(
            repository.applyConnectorSnapshot({ connectorId: connector.id, configRevision: oldJob.configRevision, jobId: oldJob.id, leaseToken: oldJob.leaseToken!, files: [] }),
            /selection changed|lease expired/,
        );
        const next = (await repository.claimConnectorSyncJob())!;
        assert.notEqual(next.id, oldJob.id);
        assert.equal(await repository.linear.invalidateCredential('other-org', credential.id, updated.version), false);
        assert.equal(await repository.linear.invalidateCredential('org', credential.id, updated.version), true);
        assert.equal((await repository.getConnectorById(connector.id)).status, 'disabled');
        assert.equal(await repository.claimConnectorSyncJob(), null);
        assert.equal((await repository.listKnowledgeSources({ organizationId: 'org', knowledgeModelId: 'model' })).length, 1);
        await assert.rejects(repository.applyConnectorSnapshot({ connectorId: connector.id, files: [] }), /unavailable/);
        await assert.rejects(
            repository.linear.saveCredential({
                organizationId: 'other-org',
                workspaceId: 'workspace',
                workspaceName: 'Other',
                apiKeyEncrypted: 'wrong',
                credentialId: credential.id,
            }),
            /same Linear workspace/,
        );
        await assert.rejects(
            repository.linear.saveCredential({ organizationId: 'org', workspaceId: 'different', workspaceName: 'Other', apiKeyEncrypted: 'wrong', credentialId: credential.id }),
            /same Linear workspace/,
        );
        assert.equal((await repository.linear.getCredential('org', credential.id)).apiKeyEncrypted, 'new-encrypted');
    } finally {
        await client.close();
    }
});

test('delayed retry survives repository restart and periodic reconciliation queues without a page request', async () => {
    const { client, db, repository, connector } = await fixture();
    try {
        await repository.queueConnectorSync({ connectorId: connector.id });
        const job = (await repository.claimConnectorSyncJob())!;
        await repository.finishConnectorSyncJob({
            jobId: job.id,
            connectorId: connector.id,
            leaseToken: job.leaseToken!,
            error: 'Rate limit',
            retryAt: new Date(Date.now() + 3600_000),
        });
        assert.equal(await repository.claimConnectorSyncJob(), null);
        await db.update(knowledgeConnectorSyncJobs).set({ availableAt: new Date(0) });
        const restarted = new PostgresKnowledgeRepository();
        await restarted.init(db as unknown as PostgresDBClient);
        assert.equal((await restarted.claimConnectorSyncJob())?.attempts, 2);
        await db
            .update(knowledgeConnectors)
            .set({ status: 'ready', nextSyncAt: new Date(0) })
            .where(eq(knowledgeConnectors.id, connector.id));
        await restarted.queueDueConnectors('linear');
        assert.equal((await db.select().from(knowledgeConnectorSyncJobs)).length, 2);
        const after = (await restarted.getConnectorById(connector.id)).nextSyncAt;
        assert.ok(after.getTime() > Date.now() + 3590_000 && after.getTime() <= Date.now() + 3600_000);
        await restarted.queueDueConnectors('linear');
        assert.equal((await restarted.getConnectorById(connector.id)).nextSyncAt.getTime(), after.getTime());
    } finally {
        await client.close();
    }
});

test('saving a shared key rebinds migrated connectors and queues all models exactly once', async () => {
    const { client, db, repository, connector, credential } = await fixture();
    try {
        await db.insert(knowledgeModels).values({ id: 'second', name: 'Second', organizationId: 'org' });
        const second = await repository.createLinearConnector({
            organizationId: 'org',
            knowledgeModelId: 'second',
            credentialId: credential.id,
            projectIds: ['project'],
            createdBy: 'admin',
        });
        await repository.applyConnectorSnapshot({ connectorId: connector.id, files: [file] });
        await db.update(knowledgeConnectors).set({ credentialId: null, status: 'disabled' }).where(eq(knowledgeConnectors.id, connector.id));
        await Promise.all(
            [1, 2].map(n => repository.linear.saveCredential({ organizationId: 'org', workspaceId: 'workspace', workspaceName: 'Workspace', apiKeyEncrypted: `key-${n}` })),
        );
        assert.equal((await repository.linear.getCredential('org', credential.id)).version, 3);
        for (const id of [connector.id, second.id]) {
            const bound = await repository.getConnectorById(id);
            assert.equal(bound.credentialId, credential.id);
            assert.equal(bound.status, 'pending');
            const jobs = await db.select().from(knowledgeConnectorSyncJobs).where(eq(knowledgeConnectorSyncJobs.connectorId, id));
            assert.equal(jobs.filter(job => job.status === 'queued').length, 1);
        }
        assert.equal((await repository.listKnowledgeSources({ organizationId: 'org', knowledgeModelId: 'model' })).length, 1);
    } finally {
        await client.close();
    }
});

test('a crash after snapshot commit is recovered and exhausted jobs stop after five attempts', async () => {
    const { client, db, repository, connector } = await fixture();
    try {
        await repository.queueConnectorSync({ connectorId: connector.id });
        const job = (await repository.claimConnectorSyncJob())!;
        await repository.applyConnectorSnapshot({ connectorId: connector.id, files: [file] });
        await db
            .update(knowledgeConnectorSyncJobs)
            .set({ updatedAt: new Date(0) })
            .where(eq(knowledgeConnectorSyncJobs.id, job.id));
        await repository.recoverConnectorSyncJobs();
        assert.equal((await repository.claimConnectorSyncJob())?.attempts, 2);
        await db.update(knowledgeConnectors).set({ status: 'pending' }).where(eq(knowledgeConnectors.id, connector.id));
        await db
            .update(knowledgeConnectorSyncJobs)
            .set({ status: 'queued', attempts: 5, availableAt: new Date(0) })
            .where(eq(knowledgeConnectorSyncJobs.id, job.id));
        assert.equal(await repository.claimConnectorSyncJob(), null);
        assert.equal((await repository.getConnectorById(connector.id)).status, 'error');
    } finally {
        await client.close();
    }
});

test('0033 preserves OAuth connector content, scope and sync history, pauses old work and never converts tokens', async () => {
    const pg = await readFile(new URL('../../src/postgres/migrations/0033_linear_api_key.sql', import.meta.url), 'utf8');
    assert.equal(pg, await readFile(new URL('../../src/pglite/migrations/0033_linear_api_key.sql', import.meta.url), 'utf8'));
    const { client, db, execute } = await storage(true);
    try {
        await execute(`INSERT INTO knowledge_models (id, organization_id, name) VALUES ('model', 'org', 'Model');
            INSERT INTO knowledge_linear_authorizations (id, organization_id, workspace_id, workspace_name, access_token_encrypted, refresh_token_encrypted, expires_at) VALUES ('old-auth', 'org', 'workspace', 'Workspace', 'oauth-token', 'refresh-token', now());
            INSERT INTO knowledge_connectors (id, organization_id, knowledge_model_id, provider, authorization_id, linear_workspace_id, linear_workspace_name, project_ids, status, last_synced_at) VALUES ('linear', 'org', 'model', 'linear', 'old-auth', 'workspace', 'Workspace', '["project"]', 'syncing', '2026-10-01T00:00:00Z');
            INSERT INTO knowledge_connectors (id, organization_id, knowledge_model_id, provider, installation_id, repository_id, repository_full_name, default_branch, status) VALUES ('github', 'org', 'model', 'github', '10', '20', 'dory/docs', 'main', 'ready');
            INSERT INTO knowledge_sources (id, organization_id, knowledge_model_id, file_name, format, content_text, byte_size) VALUES ('old-source', 'org', 'model', 'saved.md', 'markdown', 'Keep this', 9);
            INSERT INTO knowledge_connector_items (connector_id, remote_path, knowledge_source_id, remote_sha, source_url) VALUES ('linear', 'document/stable.md', 'old-source', 'v1', 'https://linear.app/dory/document/stable');
            INSERT INTO knowledge_connector_sync_jobs (id, connector_id, status, lease_token) VALUES ('running', 'linear', 'running', 'old-lease'), ('queued', 'linear', 'queued', NULL), ('github-job', 'github', 'queued', NULL);`);
        for (const statement of pg.split('--> statement-breakpoint')) if (statement.trim()) await execute(statement);
        // Match the migrator's transaction boundary for temporary tables with ON COMMIT DROP.
        const journal = JSON.parse(await readFile(new URL('../../src/postgres/migrations/meta/_journal.json', import.meta.url), 'utf8'));
        for (const entry of journal.entries.filter((entry: { idx: number }) => entry.idx >= 33)) {
            const migration = await readFile(new URL(`../../src/postgres/migrations/${entry.tag}.sql`, import.meta.url), 'utf8');
            await execute(migration);
        }
        const [linear] = await db.select().from(knowledgeConnectors).where(eq(knowledgeConnectors.id, 'linear'));
        assert.equal(linear.status, 'disabled');
        assert.match(linear.lastError!, /API Key/);
        assert.equal(linear.credentialId, null);
        assert.deepEqual(linear.projectIds, ['project']);
        assert.equal(linear.lastSyncedAt?.toISOString(), '2026-10-01T00:00:00.000Z');
        assert.equal(linear.configRevision, 1);
        assert.equal((await db.select().from(knowledgeSources))[0].contentText, 'Keep this');
        const jobs = await db.select().from(knowledgeConnectorSyncJobs);
        assert.ok(jobs.filter(job => job.connectorId === 'linear').every(job => job.status === 'failed' && job.leaseToken === null));
        assert.equal(jobs.find(job => job.id === 'github-job')?.status, 'queued');
        const repository = new PostgresKnowledgeRepository();
        await repository.init(db);
        assert.deepEqual(await repository.linear.listCredentials('org'), []);
        assert.equal((await repository.getConnectorById('github')).status, 'ready');
        await assert.rejects(execute('SELECT * FROM knowledge_linear_authorizations'), /does not exist/);
        await assert.rejects(execute('SELECT * FROM knowledge_linear_oauth_states'), /does not exist/);
        await assert.rejects(execute('SELECT * FROM knowledge_linear_deliveries'), /does not exist/);
    } finally {
        await client.close();
    }
});

test('GitHub create, leased sync and disconnect remain independent of Linear credential updates', async () => {
    const { client, repository, connector, credential } = await fixture();
    try {
        const initial = (await repository.claimConnectorSyncJob())!;
        await repository.applyConnectorSnapshot({
            connectorId: connector.id,
            configRevision: initial.configRevision,
            jobId: initial.id,
            leaseToken: initial.leaseToken!,
            files: [file],
        });
        await repository.finishConnectorSyncJob({ connectorId: connector.id, jobId: initial.id, leaseToken: initial.leaseToken! });
        const github = await repository.createConnector({
            organizationId: 'org',
            knowledgeModelId: 'model',
            installationId: '10',
            repositoryId: '20',
            repositoryFullName: 'dory/docs',
            defaultBranch: 'main',
            rootPath: 'docs',
            createdBy: 'admin',
        });
        assert.equal(github.credentialId, null);
        await repository.queueConnectorSync({ connectorId: github.id, targetSha: 'commit' });
        const job = (await repository.claimConnectorSyncJob())!;
        assert.equal(job.connectorId, github.id);
        await repository.applyConnectorSnapshot({
            connectorId: github.id,
            configRevision: job.configRevision,
            jobId: job.id,
            leaseToken: job.leaseToken!,
            commitSha: 'commit',
            files: [{ path: 'docs/revenue.md', sha: 'blob', contentText: 'GitHub revenue', sourceUrl: 'https://github.com/dory/docs/blob/main/docs/revenue.md' }],
        });
        await repository.finishConnectorSyncJob({ connectorId: github.id, jobId: job.id, leaseToken: job.leaseToken! });
        assert.equal((await repository.getConnectorById(github.id)).lastCommitSha, 'commit');
        await repository.linear.saveCredential({
            organizationId: 'org',
            workspaceId: 'workspace',
            workspaceName: 'Workspace',
            credentialId: credential.id,
            apiKeyEncrypted: 'new-key',
        });
        assert.equal((await repository.getConnectorById(github.id)).status, 'ready');
        assert.equal((await repository.listKnowledgeSources({ organizationId: 'org', knowledgeModelId: 'model' })).length, 2);
        await repository.deleteConnector({ organizationId: 'org', connectorId: github.id });
        const remaining = await repository.listKnowledgeSources({ organizationId: 'org', knowledgeModelId: 'model' });
        assert.equal(remaining.length, 1);
        assert.equal(remaining[0].connectorId, connector.id);
        assert.equal((await repository.linear.getCredential('org', credential.id)).status, 'active');
    } finally {
        await client.close();
    }
});

test('directory writes preserve source identities, enforce ownership and serialize sibling conflicts', async () => {
    const { client, repository, connector, db } = await fixture();
    const scope = { organizationId: 'org', knowledgeModelId: 'model' };
    const directory = repository.directory;
    const create = (name: string, parentId: string | null = null) => directory.change(scope, { operation: 'create', name, parentId }, true);
    try {
        const { id: ops } = await create('Operations');
        const { id: orders } = await create('Orders', ops);
        const { id: refunds } = await create('Refunds', orders);
        const source = await repository.createKnowledgeSource({ ...scope, fileName: 'rules.md', contentText: '# Original' });
        assert.equal(source.folderId, null);
        const same = await repository.createKnowledgeSource({ ...scope, folderId: refunds, fileName: 'rules.md', contentText: 'Nested' });
        await assert.rejects(directory.change(scope, { operation: 'move', kind: 'document', id: source.id, parentId: refunds }, true), /already exists/);
        await assert.rejects(create('rules.md', refunds), /already exists/);
        await assert.rejects(directory.change(scope, { operation: 'delete', kind: 'folder', id: refunds }, true), /contents/);
        await assert.rejects(directory.change(scope, { operation: 'move', kind: 'folder', id: ops, parentId: refunds }, true), /descendants/);
        await assert.rejects(directory.change(scope, { operation: 'rename', kind: 'folder', id: ops, name: 'Changed' }, false), /permission/);
        await assert.rejects(directory.list({ ...scope, organizationId: 'outside' }), /not found/);
        await db.insert(knowledgeModels).values({ id: 'other', name: 'Other', organizationId: 'org' });
        const other = await directory.change({ ...scope, knowledgeModelId: 'other' }, { operation: 'create', parentId: null, name: 'Other' }, true);
        await assert.rejects(directory.change(scope, { operation: 'move', kind: 'folder', id: ops, parentId: other.id }, true), /local folder/);
        await assert.rejects(repository.updateKnowledgeSource({ ...scope, id: source.id, folderId: other.id, contentText: 'Wrong' }), /local folder/);
        const collision = await Promise.allSettled([
            create('collision.md', orders),
            repository.createKnowledgeSource({ ...scope, folderId: orders, fileName: 'collision.md', contentText: 'race' }),
        ]);
        assert.equal(collision.filter(result => result.status === 'fulfilled').length, 1);
        await directory.change(scope, { operation: 'rename', kind: 'document', id: same.id, name: 'new.md' }, true);
        await directory.change(scope, { operation: 'move', kind: 'document', id: source.id, parentId: refunds }, true);
        await directory.change(scope, { operation: 'move', kind: 'folder', id: orders, parentId: null }, true);
        await directory.change(scope, { operation: 'delete', kind: 'folder', id: ops }, true);
        await repository.updateKnowledgeSource({ ...scope, id: source.id, contentText: '# Edited' });
        assert.equal((await repository.getKnowledgeSource({ ...scope, id: source.id })).folderId, refunds);
        assert.equal((await repository.getKnowledgeSource({ ...scope, id: same.id })).fileName, 'new.md');
        await repository.applyConnectorSnapshot({ connectorId: connector.id, files: [file] });
        const synced = (await repository.listKnowledgeSources(scope)).find(item => item.connectorId)!;
        assert.equal(synced.projectId, null);
        await repository.applyConnectorSnapshot({ connectorId: connector.id, files: [{ ...file, projectId: 'p1', projectName: 'Operations' }] });
        assert.deepEqual((await repository.getKnowledgeSource({ ...scope, id: synced.id })).projectId, 'p1');
        await assert.rejects(directory.change(scope, { operation: 'move', kind: 'document', id: synced.id, parentId: refunds }, true), /read-only/);
        await assert.rejects(directory.change(scope, { operation: 'rename', kind: 'folder', id: connector.id, name: 'Managed' }, true), /not found/);
    } finally {
        await client.close();
    }
});

test('folder snapshots isolate same-named files, reject stale writes and preserve Drive source IDs after moves', async () => {
    const { client, repository } = await fixture();
    const owner = { organizationId: 'org', knowledgeModelId: 'model', userId: 'admin' };
    try {
        const files = ['one/notes.md', 'two/notes.md'].map(path => ({ path, title: 'notes.md', sha: '1', contentText: path, format: 'markdown' as const }));
        await repository.applyConnectorSnapshot({
            connectorId: 'local',
            newLocal: { organizationId: 'org', knowledgeModelId: 'model', createdBy: 'admin', displayName: 'Local' },
            files,
        });
        const local = await repository.getConnectorById('local');
        assert.equal(local.configRevision, 1);
        await assert.rejects(repository.applyConnectorSnapshot({ connectorId: 'local', configRevision: 0, files: [] }), /changed/);
        await assert.rejects(repository.applyConnectorSnapshot({ connectorId: 'local', configRevision: 1, files: [files[0], files[0]] }), /Duplicate/);
        assert.equal((await repository.listKnowledgeSources(owner)).length, 2);
        await repository.beginDriveAuthorization({ ...owner, id: 'session', state: 'state', verifier: 'verifier', expiresAt: new Date(Date.now() + 60000) });
        await assert.rejects(repository.getDriveAuthorization({ ...owner, id: 'session', userId: 'other' }));
        await repository.claimDriveCallback('state');
        await assert.rejects(repository.claimDriveCallback('state'));
        await repository.finishDriveCallback('session', 'encrypted');
        const drive = await repository.connectDriveFolder({ ...owner, id: 'session', folderId: 'drive-root', name: 'Docs' });
        await assert.rejects(repository.connectDriveFolder({ ...owner, id: 'session', folderId: 'drive-root', name: 'Docs' }));
        const file = { ...files[0], path: 'google-id', title: 'Original', folderTrail: [{ id: 'A', name: 'Before' }] };
        await repository.applyConnectorSnapshot({ connectorId: drive.id, files: [file] });
        const original = (await repository.listKnowledgeSources(owner)).find(s => s.connectorId === drive.id)!;
        const other = { ...owner, userId: 'another-writer', id: 'other-session', state: 'other-state', verifier: 'v', expiresAt: new Date(Date.now() + 60000) };
        await repository.beginDriveAuthorization(other);
        await repository.claimDriveCallback(other.state);
        await repository.finishDriveCallback(other.id, 'other-token');
        await assert.rejects(
            repository.connectDriveFolder({
                ...other,
                connectorId: drive.id,
                folderId: 'drive-root',
                name: 'Docs',
                revision: 0,
                syncSelection: [{ id: '', include: true, kind: 'folder', ancestors: [] }],
            }),
        );
        assert.equal((await repository.getConnectorById(drive.id)).driveRefreshTokenEncrypted, 'encrypted');
        await repository.applyConnectorSnapshot({ connectorId: drive.id, files: [{ ...file, title: 'Renamed', folderTrail: [{ id: 'B', name: 'After' }] }] });
        const moved = await repository.getKnowledgeSource({ ...owner, id: original.id });
        assert.equal(moved.fileName, 'Renamed');
        assert.deepEqual(moved.folderTrail, [{ id: 'B', name: 'After' }]);
        await repository.deleteConnector({ organizationId: 'org', connectorId: 'local' });
        assert.deepEqual(
            (await repository.listKnowledgeSources(owner)).map(s => s.id),
            [original.id],
        );
    } finally {
        await client.close();
    }
});

test('editing a GitHub selection preserves copies until a complete matching revision commits', async () => {
    const { client, repository } = await fixture();
    const scope = { organizationId: 'org', knowledgeModelId: 'model' };
    const syncSelection = [{ id: 'keep.md', ancestors: [''], kind: 'file' as const, include: true }];
    try {
        const github = await repository.createConnector({
            ...scope,
            installationId: '10',
            repositoryId: '20',
            repositoryFullName: 'org/test',
            defaultBranch: 'main',
            rootPath: '',
            createdBy: 'user',
        });
        const files = ['keep.md', 'remove.md'].map(path => ({ path, sha: 'v1', contentText: '# test' }));
        await repository.applyConnectorSnapshot({ connectorId: github.id, files });
        const before = await repository.listKnowledgeSources(scope);
        const edit = { ...scope, connectorId: github.id, syncSelection, revision: 0 };
        await repository.editGitHubSelection(edit);
        await assert.rejects(repository.editGitHubSelection(edit));
        await assert.rejects(repository.applyConnectorSnapshot({ connectorId: github.id, configRevision: 0, files: [] }));
        assert.deepEqual(
            (await repository.listKnowledgeSources(scope)).map(s => s.id),
            before.map(s => s.id),
        );
        await repository.applyConnectorSnapshot({ connectorId: github.id, configRevision: 1, files: [files[0]] });
        const after = await repository.listKnowledgeSources(scope);
        assert.deepEqual(
            after.map(s => s.id),
            [before.find(s => s.remotePath === 'keep.md')!.id],
        );
        assert.deepEqual((await repository.getConnectorById(github.id)).syncSelection, syncSelection);
    } finally {
        await client.close();
    }
});

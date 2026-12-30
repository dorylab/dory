import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { buildReadSql } from '@dory/files';
import { matchSavedRelations } from '@/app/(app)/[organization]/connections/components/local-files-relations';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

test('Web Local Files imports only the authorized source and reopens restricted after refresh', async t => {
    const root = await mkdtemp(join(tmpdir(), 'dory-file-security-'));
    const saved = { ...process.env };
    process.env.DB_TYPE = 'pglite';
    process.env.PGLITE_DB_PATH = join(root, 'data', 'database');
    process.env.DORY_LOCAL_FILES_STORAGE_DIR = join(root, 'local-files');
    process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = join(root, 'artifacts');
    delete process.env.DATABASE_URL;
    const { bootstrapDoryRuntime, shutdownDoryRuntime } = await import('@dory/server-core/runtime');
    const { destroyDriverPool } = await import('@dory/drivers/core');
    const pools: string[] = [];
    t.after(async () => {
        for (const id of pools) await destroyDriverPool(id);
        await shutdownDoryRuntime();
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        await rm(root, { recursive: true, force: true });
    });
    const { db, identity } = await bootstrapDoryRuntime({ profile: 'headless', userDataDir: root });
    process.env.DORY_RUNTIME = 'web';
    const { matchingLocalFiles, inspectLocalFiles, createLocalFilesDataset, refreshLocalFilesDataset, updateLocalFilesDataset, getLocalFilesDataset } =
        await import('@/lib/local-files/service');
    const { getOrCreateConnectionPool } = await import('@/lib/connection/connection-service');
    const { ensureConnectionPoolForOrganization, ensureConnectionPoolForUser } = await import('@/lib/connection/utils');
    const { connectionConnectAction } = await import('@/lib/actions/server/domains/connection/connect');
    const ctx = { db, ...identity };
    async function connect(connectionId: string) {
        const access = await db.organizations.resolveAccess(identity.organizationId, identity.userId);
        assert.ok(access);
        return connectionConnectAction.handler({ ...identity, runtime: 'web', access, services: { db }, actor: { type: 'user', scopes: ['connections:read'] } }, { connectionId });
    }
    const directory = join(root, 'local-files', identity.organizationId, 'files');
    await mkdir(directory, { recursive: true });
    const source = { backend: 'serverPath' as const, filePath: join(directory, 'orders.csv') };
    const other = { backend: 'serverPath' as const, filePath: join(root, 'other.csv') };
    await writeFile(source.filePath, 'item,amount\nbook,3\n');
    await writeFile(other.filePath, 'item,amount\nother,9\n');
    await assert.rejects(inspectLocalFiles(ctx, { source: other }), /absolute file path/);
    await t.test('only Desktop accepts grouped local paths and preserves each table binding', async () => {
        const json = join(root, 'products.json');
        await writeFile(json, '[{"item":"book","category":"reading"}]');
        const request = {
            name: 'combined',
            files: [
                { filePath: other.filePath, tableName: 'orders' },
                { filePath: json, tableName: 'products' },
            ],
        };
        await assert.rejects(createLocalFilesDataset(ctx, request), { code: 403 });
        process.env.DORY_RUNTIME = 'desktop';
        try {
            await writeFile(other.filePath, 'item,amount\nbook,9\n');
            const group = await createLocalFilesDataset(ctx, request);
            pools.push(group.dataset.connectionId);
            const { entry } = await ensureConnectionPoolForUser(identity.userId, identity.organizationId, group.dataset.connectionId);
            const schema = group.dataset.schemaName;
            assert.deepEqual((await entry.instance.query(`SELECT category FROM ${schema}.orders JOIN ${schema}.products USING (item)`)).rows, [{ category: 'reading' }]);
            const details = await getLocalFilesDataset(ctx, { datasetId: group.dataset.id });
            assert.deepEqual(new Set(details.relations.map(r => r.duckdbPath)), new Set([other.filePath, json]));
            await assert.rejects(updateLocalFilesDataset(ctx, group.dataset.id, { name: 'oops', source: other, relations: details.relations }), { code: 409 });
        } finally {
            process.env.DORY_RUNTIME = 'web';
            await writeFile(other.filePath, 'item,amount\nother,9\n');
        }
    });
    const {
        relations: [relation],
    } = await inspectLocalFiles(ctx, { source });
    const created = await createLocalFilesDataset(ctx, {
        name: 'orders',
        source,
        relations: [{ ...relation, mode: 'virtual', source: other, duckdbPath: other.filePath }],
    });
    const id = created.dataset.connectionId;
    pools.push(id);
    assert.equal(created.relations[0].mode, 'cached');
    const query = `SELECT item FROM "${created.dataset.schemaName}"."${created.relations[0].relationName}"`;
    const pool = await getOrCreateConnectionPool(identity.organizationId, id);
    assert.ok(pool);
    assert.deepEqual((await pool.instance.query(query)).rows, [{ item: 'book' }]);
    await assert.rejects(pool.instance.query(buildReadSql(relation)), /permission|disabled/i);
    const datasetId = created.dataset.id;
    await t.test('limited members cannot read or modify an unassigned dataset or create a connection', async child => {
        const owner = await db.organizations.resolveAccess(identity.organizationId, identity.userId);
        assert.ok(owner);
        const scope: { read: string[]; write: string[] } = { read: [], write: [] };
        child.mock.method(db.organizations, 'resolveAccess', async () => ({
            ...owner,
            sourceScope: scope,
            permissions: { ...owner.permissions, connection: { ...owner.permissions.connection, create: false } },
        }));
        const request = { name: 'new', source, relations: [relation] };
        await assert.rejects(getLocalFilesDataset(ctx, { datasetId }), { code: 403 });
        await assert.rejects(getLocalFilesDataset(ctx, { connectionId: id }), { code: 403 });
        await assert.rejects(createLocalFilesDataset(ctx, request), { code: 403 });
        scope.read.push(id);
        assert.equal((await getLocalFilesDataset(ctx, { datasetId })).dataset.id, datasetId);
        await assert.rejects(refreshLocalFilesDataset(ctx, { datasetId }), { code: 403 });
        await assert.rejects(updateLocalFilesDataset(ctx, datasetId, request), { code: 403 });
        assert.deepEqual((await pool.instance.query(query)).rows, [{ item: 'book' }]);
    });
    await t.test('an invalid second sheet rolls back all replacements and retains source metadata', async () => {
        const workbook = { backend: 'serverPath' as const, filePath: join(directory, 'example.xlsx') };
        await copyFile(new URL('../../../../test-fixtures/open-files/dory-open-files-test.xlsx', import.meta.url), workbook.filePath);
        const { relations: sheets } = await inspectLocalFiles(ctx, { source: workbook });
        assert.equal(sheets[0].duckdbPath, workbook.filePath);
        const matched = matchSavedRelations(sheets, [{ ...sheets[1], duckdbPath: '/previous/workbook.xlsx', relationName: 'saved_sheet' }]);
        assert.deepEqual([...matched.selected], ['saved_sheet']);
        assert.equal(matched.relations[1].duckdbPath, workbook.filePath);
        await assert.rejects(
            updateLocalFilesDataset(ctx, datasetId, {
                name: 'bad',
                source: workbook,
                relations: [sheets[0], { ...sheets[1], sheetName: 'does_not_exist' }],
            }),
            /sheet/i,
        );
        assert.deepEqual((await pool.instance.query(query)).rows, [{ item: 'book' }]);
        assert.equal((await getLocalFilesDataset(ctx, { datasetId })).source.path, source.filePath);
    });
    await writeFile(source.filePath, 'item,amount\npen,6\n');
    await refreshLocalFilesDataset(ctx, { datasetId: created.dataset.id });
    await destroyDriverPool(id);
    const { entry } = await ensureConnectionPoolForOrganization(identity.organizationId, id);
    assert.deepEqual((await entry.instance.query(query)).rows, [{ item: 'pen' }]);
    await assert.rejects(entry.instance.query(buildReadSql(relation)), /permission|disabled/i);
    const replacement = { backend: 'serverPath' as const, filePath: join(directory, 'replaced.csv') };
    await writeFile(replacement.filePath, 'item,amount\nnew,8\n');
    await updateLocalFilesDataset(ctx, datasetId, { name: 'replaced', source: replacement, relations: [relation] });
    assert.equal((await getLocalFilesDataset(ctx, { datasetId })).source.path, replacement.filePath);
    assert.deepEqual((await entry.instance.query(query)).rows, [{ item: 'new' }]);

    // Desktop still creates the virtual views and metadata used by old Web releases.
    async function legacyDataset(name: string, oldSource = source) {
        process.env.DORY_RUNTIME = 'desktop';
        try {
            const legacy = await createLocalFilesDataset(ctx, {
                name,
                source: oldSource,
                relations: [{ ...relation, mode: 'virtual', relationName: 'custom_orders' }],
            });
            const connectionId = legacy.dataset.connectionId;
            pools.push(connectionId);
            assert.equal(legacy.relations[0].mode, 'virtual');
            await destroyDriverPool(connectionId);
            return legacy;
        } finally {
            process.env.DORY_RUNTIME = 'web';
        }
    }

    await t.test('same-path lookup keeps all visible legacy connections and never imports or merges on open', async () => {
        const file = { ...source, filePath: join(directory, 'duplicate.csv') };
        await writeFile(file.filePath, 'id,value\n1,original\n');
        const first = await legacyDataset('duplicate', file);
        const second = await legacyDataset('duplicate', file);
        assert.equal(second.dataset.name, 'duplicate (2)');
        for (const runtime of ['desktop', 'web', 'docker']) {
            process.env.DORY_RUNTIME = runtime;
            assert.deepEqual(await matchingLocalFiles(ctx, file.filePath), [
                { id: first.dataset.connectionId, name: 'duplicate' },
                { id: second.dataset.connectionId, name: 'duplicate (2)' },
            ]);
        }
        process.env.DORY_RUNTIME = 'web';
        await assert.rejects(matchingLocalFiles(ctx, other.filePath), /absolute file path/);
        assert.equal((await getLocalFilesDataset(ctx, { datasetId: first.dataset.id })).relations[0].mode, 'virtual');
    });

    await t.test('opening a legacy dataset only signals a manual refresh, including for read-only members', async child => {
        const legacy = await legacyDataset('legacy');
        const connectionId = legacy.dataset.connectionId;
        const datasetId = legacy.dataset.id;
        const open = () => ensureConnectionPoolForUser(identity.userId, identity.organizationId, connectionId);
        const record = () => db.localFiles.getDataset(identity.organizationId, datasetId);
        const owner = await db.organizations.resolveAccess(identity.organizationId, identity.userId);
        assert.ok(owner);
        const scope = { read: [connectionId], write: [] as string[] };
        const access = child.mock.method(db.organizations, 'resolveAccess', async () => ({ ...owner, sourceScope: scope }));
        const before = await connect(connectionId);
        assert.ok(before && typeof before === 'object' && 'needsLocalFilesRefresh' in before && before.needsLocalFilesRefresh === true);
        await assert.rejects(refreshLocalFilesDataset(ctx, { datasetId }), { code: 403 });
        const q = `SELECT item FROM "${legacy.dataset.schemaName}"."custom_orders"`;
        const { entry } = await open();
        await assert.rejects(entry.instance.query(q), /permission|disabled/i);
        assert.equal((await record())?.relations[0].mode, 'virtual');
        access.mock.restore();
        await Promise.all([open(), open()]);
        assert.equal((await record())?.relations[0].mode, 'virtual');
        await refreshLocalFilesDataset(ctx, { datasetId });
        const after = await connect(connectionId);
        assert.ok(after && typeof after === 'object' && !('needsLocalFilesRefresh' in after));
        const refreshed = await open();
        assert.deepEqual((await refreshed.entry.instance.query(q)).rows, [{ item: 'pen' }]);
        await assert.rejects(refreshed.entry.instance.query(buildReadSql(relation)), /permission|disabled/i);
        const cached = await record();
        assert.equal(cached?.dataset.connectionId, connectionId);
        assert.equal(cached?.relations[0].id, legacy.relations[0].id);
        assert.equal(cached?.relations[0].mode, 'cached');
        assert.ok(cached?.relations[0].physicalTableName);
        await writeFile(source.filePath, 'item,amount\nupdated,7\n');
        await destroyDriverPool(connectionId);
        const reopened = await open();
        assert.deepEqual((await reopened.entry.instance.query(q)).rows, [{ item: 'pen' }]);
        await refreshLocalFilesDataset(ctx, { datasetId: legacy.dataset.id });
        assert.deepEqual((await reopened.entry.instance.query(q)).rows, [{ item: 'updated' }]);
        assert.equal((await record())?.relations[0].physicalTableName, cached.relations[0].physicalTableName);
    });

    await t.test('opening an edited legacy view leaves its definition and data untouched', async () => {
        const legacy = await legacyDataset('edited');
        const { connectionId, schemaName } = legacy.dataset;
        const pool = await getOrCreateConnectionPool(identity.organizationId, connectionId);
        assert.ok(pool);
        const view = `"${schemaName}"."custom_orders"`;
        await pool.instance.command(`CREATE OR REPLACE VIEW ${view} AS SELECT 'custom' AS item`);
        await destroyDriverPool(connectionId);
        await connect(connectionId);
        const { entry } = await ensureConnectionPoolForUser(identity.userId, identity.organizationId, connectionId);
        assert.deepEqual((await entry.instance.query(`SELECT * FROM ${view}`)).rows, [{ item: 'custom' }]);
        assert.equal((await db.localFiles.getDataset(identity.organizationId, legacy.dataset.id))?.relations[0].mode, 'virtual');
    });

    await t.test('scoped writers can refresh the saved source but cannot preview or bind another file', async child => {
        const legacy = await legacyDataset('scoped');
        const { id: datasetId, connectionId } = legacy.dataset;
        const owner = await db.organizations.resolveAccess(identity.organizationId, identity.userId);
        assert.ok(owner);
        child.mock.method(db.organizations, 'resolveAccess', async () => ({ ...owner, sourceScope: { read: [connectionId], write: [connectionId] } }));
        await assert.rejects(inspectLocalFiles(ctx, { source: replacement }), { code: 403 });
        await assert.rejects(updateLocalFilesDataset(ctx, datasetId, { name: 'scoped', source: replacement, relations: [relation] }), { code: 403 });
        const updated = await refreshLocalFilesDataset(ctx, { datasetId });
        assert.equal(updated.relations[0].mode, 'cached');
        assert.equal(updated.fileAssets[0].path, source.filePath);
    });

    await t.test('Docker manual refresh retries a committed cache after a metadata write failure', async child => {
        const legacy = await legacyDataset('manual');
        process.env.DORY_RUNTIME = 'docker';
        try {
            const refresh = () => refreshLocalFilesDataset(ctx, { datasetId: legacy.dataset.id });
            const failure = child.mock.method(db.localFiles, 'markVirtualRelationsCached', async () => {
                throw new Error('metadata unavailable');
            });
            await assert.rejects(refresh(), /metadata unavailable/);
            assert.equal((await db.localFiles.getDataset(identity.organizationId, legacy.dataset.id))?.relations[0].mode, 'virtual');
            failure.mock.restore();
            const updated = await refresh();
            assert.equal(updated.relations[0].id, legacy.relations[0].id);
            assert.equal(updated.relations[0].mode, 'cached');
            assert.ok(updated.relations[0].physicalTableName);
        } finally {
            process.env.DORY_RUNTIME = 'web';
        }
    });

    await t.test('an unavailable source does not block open and refresh is explicit after restoring it', async () => {
        const missing = { ...source, filePath: join(directory, 'retry.csv') };
        await writeFile(missing.filePath, 'item,amount\nretry,3\n');
        const legacy = await legacyDataset('retry', missing);
        const open = () => ensureConnectionPoolForUser(identity.userId, identity.organizationId, legacy.dataset.connectionId);
        await rm(missing.filePath);
        await open();
        await assert.rejects(refreshLocalFilesDataset(ctx, { datasetId: legacy.dataset.id }), /ENOENT/);
        assert.equal((await db.localFiles.getDataset(identity.organizationId, legacy.dataset.id))?.relations[0].mode, 'virtual');
        await writeFile(missing.filePath, 'item,amount\nretry,3\n');
        await open();
        assert.equal((await db.localFiles.getDataset(identity.organizationId, legacy.dataset.id))?.relations[0].mode, 'virtual');
        await refreshLocalFilesDataset(ctx, { datasetId: legacy.dataset.id });
        assert.equal((await db.localFiles.getDataset(identity.organizationId, legacy.dataset.id))?.relations[0].mode, 'cached');
    });

    await t.test('rebind preserves user tables and refuses to replace unrelated views', async () => {
        const legacy = await legacyDataset('collision');
        const { connectionId, schemaName, id: datasetId } = legacy.dataset;
        const { entry } = await ensureConnectionPoolForUser(identity.userId, identity.organizationId, connectionId);
        const db = entry.instance;
        await db.command(`CREATE TABLE "${schemaName}"._custom_orders_cache AS SELECT 'personal' AS item`);
        await db.command(`CREATE VIEW "${schemaName}".other_view AS SELECT 'mine' AS item`);
        const bind = (relationName: string) => updateLocalFilesDataset(ctx, datasetId, { name: 'collision', source: replacement, relations: [{ ...relation, relationName }] });
        await assert.rejects(bind('other_view'), /already exists/i);
        assert.deepEqual((await db.query(`SELECT * FROM "${schemaName}".other_view`)).rows, [{ item: 'mine' }]);
        const updated = await bind('custom_orders');
        assert.match(updated.relations[0].physicalTableName ?? '', /^_dory_.+_cache$/);
        await refreshLocalFilesDataset(ctx, { datasetId });
        const reopened = await ensureConnectionPoolForUser(identity.userId, identity.organizationId, connectionId);
        assert.deepEqual((await reopened.entry.instance.query(`SELECT item FROM "${schemaName}".custom_orders`)).rows, [{ item: 'new' }]);
        assert.deepEqual((await reopened.entry.instance.query(`SELECT * FROM "${schemaName}"._custom_orders_cache`)).rows, [{ item: 'personal' }]);
    });

    await t.test('a failed column snapshot or conflicting connection name rolls back the rebind', async () => {
        const { getClient } = await import('@dory/database/postgres/client');
        const client = await getClient();
        const before = await db.localFiles.getDataset(identity.organizationId, datasetId);
        assert.ok(before);
        const original = await db.connections.getById(identity.organizationId, id);
        const columns = () => db.localFiles.getColumnSnapshotsForRelation(before.relations[0].id);
        const previous = await columns();
        const verify = async () => {
            assert.deepEqual(await db.localFiles.getDataset(identity.organizationId, datasetId), before);
            assert.deepEqual(await columns(), previous);
            assert.deepEqual(await db.connections.getById(identity.organizationId, id), original);
            const reopened = await ensureConnectionPoolForUser(identity.userId, identity.organizationId, id);
            assert.deepEqual((await reopened.entry.instance.query(query)).rows, [{ item: 'new' }]);
        };
        const rebind = (name: string) => updateLocalFilesDataset(ctx, datasetId, { name, source, relations: [relation] });
        await client.execute(sql`ALTER TABLE dataset_relation_columns ADD CONSTRAINT reject_test_snapshot CHECK (false) NOT VALID`);
        try {
            await assert.rejects(rebind('valid name'), /dataset_relation_columns/);
            await verify();
        } finally {
            await client.execute(sql`ALTER TABLE dataset_relation_columns DROP CONSTRAINT reject_test_snapshot`);
        }
        await legacyDataset('taken');
        await assert.rejects(rebind('taken'), /connections/i);
        await verify();
    });

    await t.test('an unapproved legacy path can be rebound without inspecting it or changing SQL names', async () => {
        const legacy = await legacyDataset('retired', other);
        const open = () => ensureConnectionPoolForUser(identity.userId, identity.organizationId, legacy.dataset.connectionId);
        await open();
        const detail = await getLocalFilesDataset(ctx, { datasetId: legacy.dataset.id });
        await assert.rejects(inspectLocalFiles(ctx, { source: other }), /absolute file path/);
        await assert.rejects(refreshLocalFilesDataset(ctx, { datasetId: legacy.dataset.id }), /absolute file path/);
        const preview = await inspectLocalFiles(ctx, { source: replacement });
        const { relations, selected } = matchSavedRelations(preview.relations, detail.relations);
        assert.deepEqual([...selected], ['custom_orders']);
        assert.equal(relations[0].duckdbPath, replacement.filePath);
        const updated = await updateLocalFilesDataset(ctx, legacy.dataset.id, { name: detail.dataset.name, source: replacement, relations });
        assert.equal(updated.dataset.id, legacy.dataset.id);
        assert.equal(updated.dataset.connectionId, legacy.dataset.connectionId);
        assert.equal(updated.relations[0].mode, 'cached');
        const result = await open();
        assert.deepEqual((await result.entry.instance.query(`SELECT item FROM "${legacy.dataset.schemaName}"."custom_orders"`)).rows, [{ item: 'new' }]);
    });
});

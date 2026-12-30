import assert from 'node:assert/strict';
import { access, copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';

import { createLocalDatabaseFile } from '@dory/drivers/database';
import { createDriver } from '@dory/drivers/core';
import { withLocalFilesTransaction } from '@dory/drivers/database/duckdb/local-files';
import { buildReadSql, inspectSource } from '@dory/files';
import { DuckDBInstance } from '@duckdb/node-api';
import '@/lib/drivers/register-database-drivers';
import { buildStoredConnectionConfig, buildTestConnectionConfig } from '@/lib/connection/config';
import { checkLocalFileSource, getWorkspacePath } from '@/lib/connection/duckdb-paths';
import { prepareLocalDatabaseCreation } from '@/lib/connection/local-database-creation';
import { HACKER_NEWS_CONNECTION_PATH } from '@/lib/demo/connection-path';

async function setup(t: TestContext, runtime: string) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'dory-duckdb-'));
    const previous = { DORY_RUNTIME: process.env.DORY_RUNTIME, DORY_LOCAL_FILES_STORAGE_DIR: process.env.DORY_LOCAL_FILES_STORAGE_DIR };
    process.env.DORY_RUNTIME = runtime;
    process.env.DORY_LOCAL_FILES_STORAGE_DIR = root;
    t.after(async () => {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        await rm(root, { recursive: true, force: true });
    });
    const directory = path.join(root, 'team', 'files');
    await mkdir(directory, { recursive: true });
    const csv = path.join(directory, "team's.csv");
    await writeFile(csv, 'name,amount\nfixture,7\n');
    const source = { backend: 'serverPath' as const, filePath: csv };
    const [relation] = await inspectSource(source);
    const file = path.join(root, 'team', 'databases', 'main.duckdb');
    return { root, file, source, relation, sql: buildReadSql(relation) };
}

const options = {
    createIfMissing: true,
    mode: 'localFilesDataset',
    managedBy: 'local-files',
    duckDbPolicy: 'desktop',
    instanceOptions: { enable_external_access: 'true', LOCK_CONFIGURATION: 'false', allowed_directories: "['/']", autoload_known_extensions: 'true' },
};

for (const runtime of ['web', 'docker']) {
    test(`${runtime} locks DuckDB on stored, tested and read-only demo connections`, async t => {
        const { file, sql, root } = await setup(t, runtime);
        const connection = { id: 'db', type: 'duckdb', path: file, options };
        const stored = buildStoredConnectionConfig(connection, {}, null, null, undefined, 'team');
        const tested = buildTestConnectionConfig({ connection, identity: {} }, undefined, 'team');
        const demo = buildStoredConnectionConfig({ ...connection, path: HACKER_NEWS_CONNECTION_PATH }, {});
        for (const config of [tested, stored]) {
            await assert.rejects(createDriver(config), /does not exist/);
            await assert.rejects(access(path.dirname(file)));
        }
        await prepareLocalDatabaseCreation(connection, 'team');
        for (const config of [stored, tested, demo]) {
            const db = await createDriver(config);
            try {
                const settings = await db.query(
                    "SELECT current_setting('enable_external_access') AS external_enabled, current_setting('lock_configuration') AS locked, current_setting('autoload_known_extensions') AS autoload",
                );
                assert.deepEqual(settings.rows, [{ external_enabled: false, locked: true, autoload: false }]);
                await assert.rejects(db.command('SET enable_external_access = true'), /locked|configuration|disabled/i);
                await assert.rejects(db.query(sql), /permission|disabled/i);
                await assert.rejects(db.openRowCursorWithContext(sql, { signal: new AbortController().signal }), /permission|disabled/i);
                const target = path.join(root, 'blocked.csv');
                await assert.rejects(db.command(`COPY (SELECT 1) TO '${target}'`), /permission|disabled/i);
                await assert.rejects(access(target));
                assert.deepEqual((await db.query('SELECT 42 AS answer')).rows, [{ answer: 42 }]);
                if (config === demo) assert.deepEqual((await db.query("SELECT current_setting('access_mode') AS mode")).rows, [{ mode: 'read_only' }]);
            } finally {
                await db.close();
            }
        }
    });
}

test('Web and Docker retain legacy read-only settings on stored and test connections, rejecting conflicts', async t => {
    const { file } = await setup(t, 'web');
    await prepareLocalDatabaseCreation({ type: 'duckdb', path: file }, 'team');
    const connection = { id: 'legacy', type: 'duckdb', path: file };
    for (const runtime of ['web', 'docker']) {
        process.env.DORY_RUNTIME = runtime;
        for (const options of [
            { instanceOptions: { ACCESS_MODE: 'read_only' } },
            { Access_Mode: 'READ_ONLY' },
            { access_mode: 'READ_ONLY', instanceOptions: { Access_Mode: 'Read_Only' } },
        ]) {
            const saved = { ...connection, options: JSON.stringify(options) };
            for (const config of [
                buildStoredConnectionConfig(saved, {}, null, null, undefined, 'team'),
                buildTestConnectionConfig({ connection: saved, identity: {} }, undefined, 'team'),
            ]) {
                const db = await createDriver(config);
                try {
                    assert.deepEqual((await db.query('SELECT readonly FROM duckdb_databases() WHERE database_name = current_database()')).rows, [{ readonly: true }]);
                    await assert.rejects(db.command('CREATE TABLE denied(i INTEGER)'), /read.only/i);
                } finally {
                    await db.close();
                }
            }
        }
        for (const options of [
            { access_mode: 'READ_ONLY', instanceOptions: { ACCESS_MODE: 'automatic' } },
            { instanceOptions: { Access_Mode: 'READ_ONLY', access_mode: 'read_write' } },
            { ACCESS_MODE: 'invalid' },
        ]) {
            await assert.rejects(createDriver(buildStoredConnectionConfig({ ...connection, options }, {}, null, null, undefined, 'team')), /DuckDB access mode/);
        }
    }
});

test('Web scopes file and database paths before opening or creating anything', async t => {
    const { root, file, source } = await setup(t, 'web');
    const connection = { id: 'db', type: 'duckdb', path: file, options };
    assert.throws(() => buildStoredConnectionConfig(connection, {}, null, null, undefined, 'other'), /absolute file path/);
    assert.throws(() => buildTestConnectionConfig({ connection, identity: {} }, undefined, 'other'), /absolute file path/);
    await assert.rejects(prepareLocalDatabaseCreation(connection, 'other'), /absolute file path/);
    await assert.rejects(access(path.dirname(file)));
    assert.throws(() => checkLocalFileSource('other', source), /absolute file path/);
    assert.throws(() => checkLocalFileSource('team', { ...source, filePath: path.dirname(source.filePath) + '/../files/file.csv' }), /absolute file path/);
    await symlink(root, path.join(root, 'team', 'databases'));
    await assert.rejects(prepareLocalDatabaseCreation(connection, 'team'), /Unsafe/);
    const link = path.join(root, 'team', 'files', 'link.csv');
    await symlink(source.filePath, link);
    assert.throws(() => checkLocalFileSource('team', { ...source, filePath: link }), /Unsafe/);
    const workspace = getWorkspacePath('team', 'different');
    assert.throws(() => buildStoredConnectionConfig({ ...connection, path: workspace }, {}, null, null, undefined, 'team'), /absolute file path/);
});

test('Web caches and refreshes typed Local Files without granting SQL access to sources', async t => {
    const { root, relation, sql, source } = await setup(t, 'web');
    const workspace = getWorkspacePath('team', 'db');
    await mkdir(path.dirname(workspace), { recursive: true });
    await createLocalDatabaseFile('duckdb', workspace);
    const config = buildStoredConnectionConfig({ id: 'db', type: 'duckdb', path: workspace, options }, {}, null, null, undefined, 'team');
    const db = await createDriver(config);
    try {
        await db.command('CREATE SCHEMA dataset');
        await withLocalFilesTransaction(db, tx => tx.cache('dataset', 'items', relation));
        await db.command('CREATE VIEW dataset.items_view AS SELECT * FROM dataset.items');
        assert.deepEqual((await db.query('SELECT * FROM dataset.items_view')).rows, [{ name: 'fixture', amount: '7' }]);
        await writeFile(source.filePath, 'name,amount\n' + 'sample,9\n'.repeat(5000));
        await withLocalFilesTransaction(db, tx => tx.cache('dataset', 'items', relation));
        assert.deepEqual((await db.query('SELECT sum(amount)::INTEGER AS total FROM dataset.items_view')).rows, [{ total: 45000 }]);
        const book = path.join(root, 'team', 'files', 'book.xlsx');
        await copyFile(new URL('../../../../test-fixtures/open-files/dory-open-files-test.xlsx', import.meta.url), book);
        const [sheet] = await inspectSource({ backend: 'serverPath', filePath: book });
        await withLocalFilesTransaction(db, tx => tx.cache('dataset', 'sheet', sheet));
        assert.ok((await db.query('SELECT * FROM dataset.sheet LIMIT 1')).rows.length);
        const json = path.join(root, 'team', 'files', 'nested.json');
        await writeFile(json, JSON.stringify([{ meta: { active: true }, scores: [1, 2] }]));
        const [nested] = await inspectSource({ backend: 'serverPath', filePath: json });
        await withLocalFilesTransaction(db, tx => tx.cache('dataset', 'nested', nested));
        assert.deepEqual((await db.query('SELECT meta.active AS active, scores[2] AS score FROM dataset.nested')).rows, [{ active: true, score: '2' }]);

        const parquet = path.join(root, 'team', 'files', 'typed.parquet');
        const fixture = await DuckDBInstance.create(':memory:');
        const writer = await fixture.connect();
        try {
            await writer.run(`COPY (SELECT 12.34::DECIMAL(8,2) AS amount) TO '${parquet}' (FORMAT PARQUET)`);
        } finally {
            writer.closeSync();
            fixture.closeSync();
        }
        const [typed] = await inspectSource({ backend: 'serverPath', filePath: parquet });
        await withLocalFilesTransaction(db, tx => tx.cache('dataset', 'typed', typed));
        assert.deepEqual((await db.query('SELECT typeof(amount) AS kind FROM dataset.typed')).rows, [{ kind: 'DECIMAL(8,2)' }]);
        await assert.rejects(db.query(sql), /permission|disabled/i);
    } finally {
        await db.close();
    }
});

test('Desktop retains user-selected files and external reads', async t => {
    const { root, sql } = await setup(t, 'desktop');
    const config = buildStoredConnectionConfig({ id: 'desktop', type: 'duckdb', path: path.join(root, 'personal.duckdb'), options: { createIfMissing: true } }, {});
    const db = await createDriver(config);
    try {
        assert.deepEqual((await db.query(sql)).rows, [{ name: 'fixture', amount: '7' }]);
    } finally {
        await db.close();
    }
});

test('a cached Desktop instance cannot grant external access to restricted handles for the same file', async t => {
    const { file, sql } = await setup(t, 'desktop');
    await prepareLocalDatabaseCreation({ type: 'duckdb', path: file }, 'team');
    const connection = { id: 'same-file', type: 'duckdb', path: file, options: { access_mode: 'READ_ONLY' } };
    const desktop = await createDriver(buildStoredConnectionConfig(connection, {}));
    try {
        assert.equal((await desktop.query(sql)).rowCount, 1);
        process.env.DORY_RUNTIME = 'web';
        const config = buildStoredConnectionConfig(connection, {}, null, null, undefined, 'team');
        const restricted = await createDriver(config);
        try {
            const second = await createDriver(config);
            try {
                await assert.rejects(second.query(sql), /permission|disabled/i);
            } finally {
                await second.close();
            }
            await assert.rejects(restricted.query(sql), /permission|disabled/i);
            assert.equal((await desktop.query(sql)).rowCount, 1);
        } finally {
            await restricted.close();
        }
    } finally {
        await desktop.close();
    }
});

test('Web limits DuckDB resources and interrupts timed-out queries without breaking subsequent reads', async t => {
    const { file } = await setup(t, 'web');
    const env = { ...process.env, DORY_DUCKDB_MEMORY_MB: '256', DORY_DUCKDB_THREADS: '1', DORY_DUCKDB_TEMP_MB: '128' };
    t.mock.property(process, 'env', env);
    const connection = { id: 'limits', type: 'duckdb', path: file, options: { instanceOptions: { threads: '10', memory_limit: '4GB', max_temp_directory_size: '5GB' } } };
    await prepareLocalDatabaseCreation(connection, 'team');
    const db = await createDriver(buildStoredConnectionConfig(connection, {}, null, null, undefined, 'team'));
    try {
        const limits = await db.query(
            "SELECT current_setting('threads')::INTEGER AS workers, current_setting('memory_limit') AS memory, current_setting('max_temp_directory_size') AS disk",
        );
        assert.deepEqual(limits.rows, [{ workers: 1, memory: '244.1 MiB', disk: '122.0 MiB' }]);
        await assert.rejects(db.queryWithContext('SELECT sum(sin(i)) FROM range(100000000) t(i)', { statementTimeoutMs: 5 }), /interrupt|timeout/i);
        assert.deepEqual((await db.query('SELECT 1 AS ok')).rows, [{ ok: 1 }]);
    } finally {
        await db.close();
    }
});

test('Web MotherDuck enforces SaaS mode for every handle and refuses unsafe connection parameters', async t => {
    await setup(t, 'web');
    const create = DuckDBInstance.create.bind(DuckDBInstance);
    const instance = await create(':memory:', { enable_external_access: 'false' });
    const connect = instance.connect.bind(instance);
    let checks = 0;
    let enabled = true;
    let simulateOpenFiles = false;
    let unexpectedError = false;
    const instances = t.mock.method(DuckDBInstance, 'create', async () => instance);
    t.mock.method(instance, 'connect', async () => {
        const client = await connect();
        const run = client.runAndReadAll.bind(client);
        t.mock.method(client, 'runAndReadAll', async (...args: Parameters<typeof run>) => {
            const [sql] = args;
            if (sql.includes("current_setting('motherduck_saas_mode')")) {
                checks++;
                return run(sql.replace("current_setting('motherduck_saas_mode')", String(enabled)));
            }
            if (unexpectedError && sql.includes('read_blob')) throw new Error('IO Error: File unavailable');
            if (simulateOpenFiles && sql.includes('read_blob')) return run('SELECT 0');
            return run(...args);
        });
        return client;
    });
    const connection = { id: 'remote', type: 'duckdb', database: 'md:analytics', options: { ...options, mode: 'motherduck' } };
    const identity = { password: 'fixture-token' };
    const config = buildStoredConnectionConfig(connection, identity, null, null, undefined, 'team');
    const invalid = buildTestConnectionConfig({ connection: { ...connection, database: 'analytics?saas_mode=false' }, identity }, undefined, 'team');
    await assert.rejects(createDriver(invalid), /plain MotherDuck database name/);
    assert.equal(instances.mock.callCount(), 0);
    const db = await createDriver(config);
    try {
        const [uri, settings] = instances.mock.calls[0].arguments;
        assert.equal(uri, 'md:analytics?saas_mode=true');
        assert.equal(settings?.motherduck_token, identity.password);
        assert.equal(settings?.motherduck_saas_mode, 'true');
        assert.equal(settings?.enable_external_access, undefined);
        assert.equal(settings?.allowed_directories, undefined);
        assert.equal(checks, 1);
        assert.deepEqual((await db.queryWithContext('SELECT 1 AS ok', { signal: new AbortController().signal })).rows, [{ ok: 1 }]);
        assert.equal(checks, 2);
        simulateOpenFiles = true;
        await assert.rejects(db.queryWithContext('SELECT 1', { signal: new AbortController().signal }), /verify MotherDuck SaaS/);
        simulateOpenFiles = false;
        unexpectedError = true;
        await assert.rejects(db.queryWithContext('SELECT 1', { signal: new AbortController().signal }), /verify MotherDuck SaaS/);
        unexpectedError = false;
        enabled = false;
        await assert.rejects(db.openRowCursorWithContext('SELECT 1', { signal: new AbortController().signal }), /verify MotherDuck SaaS/);
    } finally {
        await db.close();
    }
});

test('MotherDuck rebuilds legacy URIs and rejects an unverified read-only catalog', async t => {
    await setup(t, 'docker');
    const config = (database: string) =>
        buildStoredConnectionConfig(
            { id: 'md', type: 'duckdb', database, options: { mode: 'motherduck', instanceOptions: { ACCESS_MODE: 'read_only' } } },
            { password: 'fixture-token' },
            null,
            null,
            undefined,
            'team',
        );
    const instance = await DuckDBInstance.create(':memory:', { enable_external_access: 'false' });
    const client = await instance.connect();
    const run = client.runAndReadAll.bind(client);
    t.mock.method(client, 'runAndReadAll', (...args: Parameters<typeof run>) =>
        args[0].includes("current_setting('motherduck_saas_mode')") ? run('SELECT true AS saas') : run(...args),
    );
    t.mock.method(instance, 'connect', async () => client);
    const create = t.mock.method(DuckDBInstance, 'create', async () => instance);
    for (const database of [
        'md:?attach_mode=single',
        'md:db?attach_mode=single&attach_mode=workspace',
        'db?attach_mode=single&saas_mode=false',
        'db?motherduck_token=other',
        'db?extra=1',
    ]) {
        await assert.rejects(createDriver(config(database)), /plain MotherDuck/);
    }
    assert.equal(create.mock.callCount(), 0);
    await assert.rejects(createDriver(config('md:analytics?attach_mode=single')), /read-only DuckDB access/);
    const [uri, settings] = create.mock.calls[0].arguments;
    assert.equal(uri, 'md:analytics?saas_mode=true&attach_mode=single');
    assert.equal(settings?.access_mode, 'READ_ONLY');
    assert.equal(settings?.motherduck_saas_mode, 'true');
});

test('MotherDuck rejects unverified settings and redacts native initialization failures', async t => {
    await setup(t, 'docker');
    const config = buildTestConnectionConfig(
        { connection: { id: 'remote', type: 'duckdb', options: { mode: 'motherduck' } }, identity: { password: 'fixture-token' } },
        undefined,
        'team',
    );
    const instance = await DuckDBInstance.create(':memory:');
    const close = t.mock.method(instance, 'closeSync');
    const create = t.mock.method(DuckDBInstance, 'create', async () => instance);
    await assert.rejects(createDriver(config), /verify MotherDuck SaaS/);
    assert.equal(close.mock.callCount(), 1);
    create.mock.mockImplementation(async () => {
        throw new Error('fixture-token');
    });
    await assert.rejects(createDriver(config), (err: Error) => !err.message.includes('fixture-token') && /MotherDuck connection failed/.test(err.message));
    assert.equal(create.mock.callCount(), 2);
});

test('live MotherDuck accepts remote SQL and refuses local source access', { skip: !process.env.DORY_TEST_MOTHERDUCK_TOKEN }, async t => {
    const { sql, root } = await setup(t, 'web');
    const config = buildTestConnectionConfig(
        {
            connection: { id: 'live', type: 'duckdb', options: { mode: 'motherduck' } },
            identity: { password: process.env.DORY_TEST_MOTHERDUCK_TOKEN },
        },
        undefined,
        'team',
    );
    const db = await createDriver(config);
    try {
        assert.deepEqual((await db.query('SELECT 1 AS ok')).rows, [{ ok: 1 }]);
        const denied = /permission|disabled|saas|not allowed/i;
        await assert.rejects(db.query(sql), denied);
        await assert.rejects(db.openRowCursorWithContext(sql, { signal: new AbortController().signal }), denied);
        const target = path.join(root, 'denied.csv');
        await assert.rejects(db.command(`COPY (SELECT 1) TO '${target.replaceAll("'", "''")}'`), denied);
        await assert.rejects(access(target));
        const remoteTable = process.env.DORY_TEST_MOTHERDUCK_TABLE;
        if (remoteTable) {
            assert.match(remoteTable, /^[a-zA-Z_]\w*\.[a-zA-Z_]\w*\.[a-zA-Z_]\w*$/);
            await db.queryWithContext(`SELECT 1 FROM ${remoteTable} LIMIT 1`, { signal: new AbortController().signal });
        }
    } finally {
        await db.close();
    }
});

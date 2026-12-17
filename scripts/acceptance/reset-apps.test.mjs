import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import pg from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { drizzle as postgres } from 'drizzle-orm/node-postgres';
import { DesktopAppStore } from '../../packages/database/src/desktop-apps.ts';
import { resetApps } from '../reset-apps.mjs';

test('offline reset deletes only retired apps, retains audit, builtin, third-party and original data, and repeats cleanly', async t => {
    const base = await realpath(await mkdtemp(join(tmpdir(), 'apps-reset-')));
    t.after(() => rm(base, { recursive: true, force: true }));
    const root = join(base, 'data/apps');
    const id = 'dory.lancedb-studio';
    const path = join(root, 'installed', id, '0.1.0');
    await mkdir(path, { recursive: true });
    const file = join(path, 'dory.manifest.json');
    const registry = join(root, 'registry.json');
    await writeFile(
        registry,
        JSON.stringify({
            apps: [
                { id, enabled: true },
                { id: 'other.app', enabled: true },
            ],
        }),
    );
    const directory = join(base, 'database.lance');
    await writeFile(directory, 'unchanged');
    const store = new DesktopAppStore(root, 'u', 'org');
    for (const appId of [id, 'other.app']) store.save({ appId, appName: 'app', name: 'Test', driverId: 'test' }, directory);
    const options = { root, environment: 'test' };
    await symlink(directory, file);
    await assert.rejects(resetApps(options), /UNSAFE_PATH/);
    await rm(file);
    await writeFile(file, JSON.stringify({ id, schemaVersion: 2 }));
    await assert.rejects(resetApps(options), /NOT_A_LEGACY_INSTALL/);
    await writeFile(file, JSON.stringify({ id, schemaVersion: 1 }));
    const url = process.env.BACKEND_TEST_PG;
    const name = 'reset_' + randomUUID().replaceAll('-', '');
    const client = url ? new pg.Pool({ connectionString: url, options: '-c search_path=' + name }) : new PGlite();
    const exec = sql => (url ? client.query(sql) : client.exec(sql));
    if (url) await exec('CREATE SCHEMA ' + name);
    t.after(async () => {
        if (url) {
            await exec('DROP SCHEMA ' + name + ' CASCADE');
            await client.end();
        } else await client.close();
    });
    const query = async table => (await client.query('SELECT * FROM ' + table)).rows.length;
    options.db = url ? postgres(client) : drizzle(client);
    await exec(
        'CREATE TABLE organization_ai_providers(id text PRIMARY KEY); CREATE TABLE organizations(id text PRIMARY KEY); CREATE TABLE connections(id text PRIMARY KEY); CREATE TABLE source_access_tags(id text PRIMARY KEY); CREATE TABLE "user"(id text PRIMARY KEY); INSERT INTO connections VALUES (\'keep\');',
    );
    for (const tag of ['0064_app_connections', '0065_connection_app_views', '0066_app_backend', '0067_backend_consent_id', '0068_backend_policy', '0071_retrieval_models']) {
        await exec(await readFile(new URL('../../packages/database/src/' + (url ? 'postgres' : 'pglite') + '/migrations/' + tag + '.sql', import.meta.url), 'utf8'));
    }
    await exec(
        "INSERT INTO connection_app_views VALUES ('v','org','keep','dory.discover','logs','{}',1,'u'); INSERT INTO app_backend_documents (organization_id,app_id,connection_id,user_id,key,document,bytes,version) VALUES ('org','dory.discover','keep','u','x','{}',2,1),('org','other.app','keep','u','x','{}',2,1); INSERT INTO app_backend_audit VALUES ('org','dory.discover','keep','u','id','r','get','ok',null,1,1,now());",
    );
    const plan = await resetApps(options);
    assert.equal(plan.connections, 1);
    assert.equal(plan.rows.connectionAppViews, 1);
    assert.equal(store.list().length, 2);
    await assert.rejects(resetApps({ ...options, apply: plan.confirmation }), /HOST_MUST_BE_STOPPED/);
    await assert.rejects(resetApps({ ...options, apply: 'bad', offline: true }), /PREVIEW_CHANGED/);
    await resetApps({ ...options, apply: plan.confirmation, offline: true });
    assert.equal(await query('connection_app_views'), 0);
    for (const table of ['connections', 'app_backend_documents', 'app_backend_audit']) assert.equal(await query(table), 1);
    assert.equal(store.list().length, 1);
    assert.equal(store.list()[0].appId, 'other.app');
    assert.equal(await readFile(directory, 'utf8'), 'unchanged');
    assert.equal(JSON.parse(await readFile(registry)).apps[0].id, 'other.app');
    const second = await resetApps(options);
    assert.equal(second.files, 0);
    await resetApps({ ...options, apply: second.confirmation, offline: true });
});

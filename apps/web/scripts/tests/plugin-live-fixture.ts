import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { ActionContext } from '@dory/actions';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { z } from 'zod';
import type { WebActionServices } from '@/lib/actions/server/types';

// Run only with trusted local builds and disposable fixture services.
export async function pluginFixture(t: TestContext, postgres?: string) {
    const require = createRequire(import.meta.url);
    const id = require.resolve('server-only');
    require.cache[id] = { id, filename: id, loaded: true, exports: {} } as NodeJS.Module;
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'pr-')));
    const admin = postgres ? new Pool({ connectionString: postgres }) : null;
    const name = 'dory_orders_' + randomUUID().replaceAll('-', '');
    Object.assign(process.env, {
        NODE_ENV: 'development',
        DORY_RUNTIME: 'web',
        NEXT_PUBLIC_DORY_RUNTIME: 'web',
        DORY_APPS_ENABLED: 'true',
        DB_TYPE: postgres ? 'postgres' : 'pglite',
        PGLITE_DB_PATH: join(dir, 'db'),
        DORY_APPS_STORAGE_DIR: join(dir, 'apps'),
        DS_SECRET_KEY: randomBytes(32).toString('base64'),
        DORY_LOCAL_FILES_STORAGE_DIR: join(dir, 'files'),
        DORY_ARTIFACTS_FILESYSTEM_DIR: join(dir, 'artifacts'),
    });
    delete process.env.DATABASE_URL;
    if (postgres) {
        await admin!.query('CREATE DATABASE ' + name);
        const url = new URL(postgres);
        url.pathname = '/' + name;
        process.env.DATABASE_URL = url.toString();
    }
    const { getClient } = await import('@dory/database/postgres/client');
    const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
    const { getAppHost, stopAppHost } = await import('@/lib/server/apps/host');
    const schema = await import('@dory/database/postgres/schemas');
    const database = await getClient();
    const client = (database as unknown as { $client: Pool | PGlite }).$client;
    t.after(async () => {
        stopAppHost();
        if (client instanceof Pool) await client.end();
        else await resetPgliteClient();
        if (admin) {
            await admin.query('DROP DATABASE ' + name);
            await admin.end();
        }
        await rm(dir, { recursive: true, force: true });
    });
    if (client instanceof PGlite) await migrate(drizzle(client), { migrationsFolder: '../../packages/database/src/pglite/migrations' });
    else await migratePg(database, { migrationsFolder: '../../packages/database/src/postgres/migrations' });
    const db = await (await import('@dory/database')).getDBService();
    const { handleAppRequest } = await import('@/lib/server/apps/service');
    const { resolveBackgroundAccess } = await import('@/lib/server/authz/background');
    const owner = { organizationId: 'org', userId: 'user' };
    await database.insert(schema.user).values({ id: 'user', name: 'User', email: 'user@example.test', isAnonymous: false });
    await database.insert(schema.organizations).values({ id: 'org', name: 'Test', ownerUserId: 'user' });
    await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
    const host = await getAppHost();
    const actor = { ...owner, loginId: 'test' };
    await host.setNativeTrust(true);
    const app = { scope: owner, db: db.apps, host, admin: true, loginId: actor.loginId, resolveAccess: (org: string, user: string) => resolveBackgroundAccess(db, org, user) };

    async function install(path: string, target: { fields: Record<string, string> } | { directory: string }) {
        const bytes = await readFile(path);
        const token = await host.startImport('archive', actor);
        for (let offset = 0; offset < bytes.length; offset += 131072) await host.importChunk(token, 'package.doryapp', offset, bytes.subarray(offset, offset + 131072), actor);
        const { manifest } = await host.prepareImport(token, actor);
        assert.ok(manifest.type === 'datasource');
        await host.approveImport(token, true, actor);
        for (let i = 0; ; i++) {
            const state = await host.list(owner.userId);
            assert.deepEqual(state.failures, {});
            // The isolated integration test runs without an iframe. Browser
            // behavior is covered in the individual plugin Playwright suites.
            if (state.probe) await host.probe(owner.userId, state.probe.token, true);
            if (!state.jobs?.length) {
                assert.ok(state.installed.some(item => item.manifest.id === manifest.id && item.enabled));
                break;
            }
            assert.ok(i < 400);
            await delay(25);
        }

        let binding: { handle: string } | { fields: Record<string, string> };
        if ('directory' in target) {
            const { discoverDirectories } = await import('@/lib/server/apps/directory');
            const found = [...(await discoverDirectories())].find(([, value]) => value.directory === target.directory);
            assert.ok(found, 'Fixture directory must be a direct child of the test data root');
            const [handle] = found;
            await handleAppRequest(app, { action: 'assign', appId: manifest.id, handle, organizationId: owner.organizationId, label: 'Fixture', version: 0 });
            binding = { handle };
        } else binding = target;
        const connection = await handleAppRequest(app, { action: 'saveConnection', input: { appId: manifest.id, name: manifest.name, ...binding } });
        const connectionId = z.object({ id: z.string() }).parse(connection).id;
        const connectionIds = [connectionId];
        const access = await resolveBackgroundAccess(db, 'org', 'user');
        assert.ok(access);
        const ctx: ActionContext<WebActionServices> = {
            ...owner,
            access,
            actor: { type: 'user', id: owner.userId, scopes: ['read', 'write'] },
            services: { db },
            runtime: 'web',
            locale: 'en',
            requestId: randomUUID(),
        };

        return { manifest, connectionId, connectionIds, access, ctx };
    }
    return { owner, db, install };
}

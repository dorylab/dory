import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import type { ActionAuditRecord, ActionContext } from '@dory/actions';
import type { DBService } from '@dory/database';
import { PostgresChatRepository } from '@dory/database/postgres/impl/chat';
import { PostgresConnectionsRepository } from '@dory/database/postgres/impl/connections';
import * as schema from '@dory/database/postgres/schemas';
import { PGlite } from '@electric-sql/pglite';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { WebActionServices } from '@/lib/actions/server/types';
import { getOrganizationPermissionMap } from '@/lib/auth/organization-ac';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { executeAction } = await import('@/lib/actions/server/execute');
const { createManagedSqlite } = await import('@/lib/connection/managed-sqlite');

const action = 'connection.createLocalSample';
const confirmed = { confirmationToken: 'approved' };
type Created = { connectionId: string; database: string; name: string; table: string | null; rowCount: number };

test('internal and external agents can bootstrap an isolated SQLite database with an approved, verified sample', async t => {
    const root = await mkdtemp(join(tmpdir(), 'dory-managed-sqlite-'));
    const before = process.env.DORY_LOCAL_FILES_STORAGE_DIR;
    process.env.DORY_LOCAL_FILES_STORAGE_DIR = root;
    const client = new PGlite();
    t.after(async () => {
        if (before === undefined) delete process.env.DORY_LOCAL_FILES_STORAGE_DIR;
        else process.env.DORY_LOCAL_FILES_STORAGE_DIR = before;
        await client.close();
        await rm(root, { force: true, recursive: true });
    });

    const database = drizzle({ client, schema });
    await migrate(database, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    const chat = new PostgresChatRepository();
    const connections = new PostgresConnectionsRepository();
    Object.defineProperty(chat, 'db', { value: database });
    Object.defineProperty(connections, 'db', { value: database });
    const events: ActionAuditRecord[] = [];
    const context = (type: 'agent' | 'mcp'): ActionContext<WebActionServices> => ({
        userId: 'user',
        organizationId: 'org',
        actor: { type, scopes: ['write'] },
        access: { isMember: true, role: 'owner', permissions: getOrganizationPermissionMap('owner') },
        services: { db: { chat, connections } as DBService },
        audit: {
            record(event) {
                events.push(event);
            },
        },
    });
    await database.insert(schema.user).values({ id: 'user', name: 'User', email: 'user@example.test' });
    await database.insert(schema.organizations).values({ id: 'org', name: 'Test', ownerUserId: 'user' });
    await database.insert(schema.organizationMembers).values({ organizationId: 'org', userId: 'user', role: 'owner', status: 'active' });
    const input = { name: 'Example', count: 10 };

    await t.test('read-only policy, missing confirmation, restricted grants and invalid requests leave no files', async () => {
        const ctx = context('mcp');
        await assert.rejects(executeAction(ctx, action, input, confirmed), { code: 'ACTION_FORBIDDEN' });
        await chat.writes.setPolicy('org', { writable: true, allowFull: false });
        await assert.rejects(executeAction(ctx, action, input), { code: 'ACTION_CONFIRMATION_REQUIRED' });
        const restricted = { ...ctx, actor: { ...ctx.actor, metadata: { allowedConnectionIds: [] } } };
        await assert.rejects(executeAction(restricted, action, input, confirmed), { code: 'ACTION_RESOURCE_FORBIDDEN' });
        const readOnly = { ...ctx, actor: { ...ctx.actor, scopes: ['read'] } };
        await assert.rejects(executeAction(readOnly, action, input, confirmed), { code: 'ACTION_SCOPE_MISSING' });
        const permissions = { ...ctx.access.permissions, sql: { ...ctx.access.permissions.sql, write: false } };
        await assert.rejects(executeAction({ ...ctx, access: { ...ctx.access, permissions } }, action, input, confirmed), { code: 'ACTION_FORBIDDEN' });
        for (const arg of [{ path: '/tmp/demo.sqlite' }, { name: '../db' }, { table: 'sqlite_master' }, { table: 't; DROP TABLE t' }, { count: 0 }, { count: 501 }]) {
            await assert.rejects(executeAction(ctx, action, { ...input, ...arg }, confirmed), { code: 'ACTION_INPUT_INVALID' });
        }
        assert.deepEqual(await readdir(root), []);
        assert.deepEqual(await connections.list('org'), []);
    });

    await t.test('policy changes during preparation discard the staged database', async () => {
        const ctx = context('agent');
        const previous = await chat.writes.policy('org');
        await chat.writes.setPolicy('org', { writable: true, allowFull: true });
        await assert.rejects(
            createManagedSqlite(ctx.services.db, {
                ...input,
                table: 'samples',
                organizationId: 'org',
                userId: 'user',
                signal: new AbortController().signal,
                policyRevision: previous.revision,
            }),
            { code: 'ACTION_FORBIDDEN' },
        );
        assert.deepEqual(await readdir(root), []);
        assert.deepEqual(await connections.list('org'), []);
    });

    for (const type of ['agent', 'mcp'] as const) {
        await t.test(type + ' creates a new file, registers the identity and verifies the exact count', async () => {
            const ctx = context(type);
            const { data } = await executeAction<Created>(ctx, action, { name: type, count: 10 }, confirmed);
            assert.deepEqual(data, { name: type, connectionId: data.connectionId, database: 'main', table: 'samples', rowCount: 10 });
            const stored = await connections.getById('org', data.connectionId);
            assert.equal(stored?.identities[0]?.database, 'main');
            assert.equal(stored?.identities[0]?.isDefault, true);
            assert.equal(await connections.getById('elsewhere', data.connectionId), null);
            const file = stored?.connection.path;
            assert.ok(file);
            assert.equal(dirname(dirname(file)), root);
            if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o077, 0);
            assert.equal(JSON.stringify(events).includes(root), false);
            assert.equal(events.at(-1)?.status, 'success');
            assert.equal(events.at(-1)?.actorType, type);
            const dirs = await readdir(root);
            await assert.rejects(executeAction(ctx, action, { name: type, count: 1 }, confirmed), { code: 'ACTION_INPUT_INVALID' });
            assert.deepEqual(await readdir(root), dirs);
            const db = new Database(file, { readonly: true, fileMustExist: true });
            try {
                assert.deepEqual(db.prepare('SELECT COUNT(*) n, COUNT(DISTINCT email) uniqueEmails FROM samples').get(), { n: 10, uniqueEmails: 10 });
            } finally {
                db.close();
            }
        });
    }

    await t.test('concurrent Work requests with the same name register separate verified files', async () => {
        const policy = await chat.writes.policy('org', 'work');
        const name = '库'.repeat(123) + '𠮷数据库';
        const create = () =>
            createManagedSqlite(context('agent').services.db, {
                channel: 'work',
                policyRevision: policy.revision,
                organizationId: 'org',
                userId: 'user',
                name,
                table: '样例',
                count: 10,
                signal: new AbortController().signal,
            });
        const results = await Promise.all([create(), create(), create()]);
        assert.deepEqual(new Set(results.map(row => row.name)), new Set([name, '库'.repeat(123) + ' (2)', '库'.repeat(123) + ' (3)']));
        const files = new Set<string>();
        for (const result of results) {
            const file = (await connections.getById('org', result.connectionId))?.connection.path;
            assert.ok(file);
            files.add(file);
            const db = new Database(file, { readonly: true, fileMustExist: true });
            try {
                assert.equal(db.prepare('SELECT COUNT(*) FROM "样例"').pluck().get(), 10);
            } finally {
                db.close();
            }
        }
        assert.equal(files.size, 3);
    });

    await t.test('an omitted count never creates synthetic data', async () => {
        for (const table of [undefined, 'contacts']) {
            const { data } = await executeAction<Created>(context('agent'), action, { name: table ?? 'empty', table }, confirmed);
            assert.equal(data.table, table ?? null);
            assert.equal(data.rowCount, 0);
            const file = (await connections.getById('org', data.connectionId))?.connection.path;
            assert.ok(file);
            const db = new Database(file, { readonly: true, fileMustExist: true });
            try {
                assert.equal(db.prepare("SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'").pluck().get(), table ? 1 : 0);
                if (table) assert.equal(db.prepare('SELECT COUNT(*) FROM contacts').pluck().get(), 0);
            } finally {
                db.close();
            }
        }
    });

    await t.test('losing a response after registration preserves the committed file and all its rows', async t => {
        const create = connections.create.bind(connections);
        t.mock.method(connections, 'create', async (...args: Parameters<typeof create>) => {
            await create(...args);
            throw new Error('Lost response');
        });
        await assert.rejects(executeAction(context('mcp'), action, { name: 'Lost', table: '订单', count: 500 }, confirmed), /Check the new SQLite connection/);
        const records = (await connections.list('org')).filter(row => row.connection.name === 'Lost');
        assert.equal(records.length, 1);
        const file = records[0].connection.path;
        assert.ok(file);
        const db = new Database(file, { readonly: true, fileMustExist: true });
        try {
            assert.equal(db.prepare('SELECT COUNT(DISTINCT id) FROM "订单"').pluck().get(), 500);
        } finally {
            db.close();
        }
    });
});

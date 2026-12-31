import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ActionContext } from '@dory/actions';
import type { DBService } from '@dory/database';
import { PostgresActionAuditRepository } from '@dory/database/postgres/impl/action-audit';
import { PostgresChatRepository } from '@dory/database/postgres/impl/chat';
import { PostgresConnectionsRepository } from '@dory/database/postgres/impl/connections';
import { PostgresOrganizationsRepository } from '@dory/database/postgres/impl/organization';
import { PostgresWorksRepository } from '@dory/database/postgres/impl/works';
import * as schema from '@dory/database/postgres/schemas';
import type { PostgresDBClient } from '@dory/shared';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { PGlite } from '@electric-sql/pglite';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { NextRequest } from 'next/server';
import { Pool } from 'pg';
import type { WebActionServices } from '@/lib/actions/server/types';
import { workActivity } from '@/lib/work-documents/work-summary';
import { getOrganizationPermissionMap } from '@/lib/auth/organization-ac';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { queueWorkAction, workActionStatus, decideWorkAction } = await import('@/lib/server/work-action-approval');
const { proposeWorkAction } = await import('@/lib/server/agent-actions');
const { webActionRegistry } = await import('@/lib/actions/server/registry');

test('Work action approvals are private, turn-bound and single use even with no existing database', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'dory-action-approval-'));
    const previous = process.env.DORY_LOCAL_FILES_STORAGE_DIR;
    process.env.DORY_LOCAL_FILES_STORAGE_DIR = dir;
    const url = process.env.DORY_TEST_POSTGRES_URL ? new URL(process.env.DORY_TEST_POSTGRES_URL) : null;
    const admin = url && new Pool({ connectionString: url.toString() });
    const databaseName = 'dory_approval_' + randomUUID().replaceAll('-', '');
    if (admin && url) {
        await admin.query(`CREATE DATABASE "${databaseName}"`);
        url.pathname = '/' + databaseName;
    }
    const client = url ? null : new PGlite();
    const pool = url && new Pool({ connectionString: url.toString() });
    t.after(async () => {
        if (previous === undefined) delete process.env.DORY_LOCAL_FILES_STORAGE_DIR;
        else process.env.DORY_LOCAL_FILES_STORAGE_DIR = previous;
        await client?.close();
        await pool?.end();
        if (admin) {
            await admin.query(`DROP DATABASE "${databaseName}"`);
            await admin.end();
        }
        await rm(dir, { recursive: true, force: true });
    });
    const database = await (async () => {
        if (pool) {
            const connection = drizzlePg({ client: pool, schema });
            await migratePg(connection, { migrationsFolder: new URL('../../../../packages/database/src/postgres/migrations', import.meta.url).pathname });
            return connection;
        }
        assert.ok(client);
        const connection = drizzle({ client, schema });
        await migrate(connection, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
        return connection;
    })();
    const pg = database as unknown as PostgresDBClient;
    const chat = new PostgresChatRepository();
    const works = new PostgresWorksRepository();
    const connections = new PostgresConnectionsRepository();
    const organizations = new PostgresOrganizationsRepository();
    await chat.init(pg);
    await works.init(pg);
    await organizations.init(pg);
    Object.defineProperty(connections, 'db', { value: database });
    const db = { chat, works, connections, organizations, actionAudit: new PostgresActionAuditRepository(pg) } as DBService;
    const owner = { organizationId: 'org', userId: 'user' };
    const sessionId = 'chat';
    const analysisScope = { connectionIds: [], connectionMode: 'auto' as const };
    await database.insert(schema.user).values({ id: 'user', name: 'User', email: 'user@example.test', isAnonymous: isDesktopRuntime() });
    await database.insert(schema.organizations).values({ id: 'org', name: 'Test', ownerUserId: 'user' });
    await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
    await chat.createGlobalSession({ ...owner, id: sessionId, metadata: { analysisScope } });
    const begin = (requestId: string) =>
        works.startChatTurn({ ...owner, requestId, externalSessionId: 'chat:chat', metadata: { source: 'internal_chat', chatId: sessionId, analysisScope } });
    const { workId } = await begin('request');
    const ctx: ActionContext<WebActionServices> = {
        ...owner,
        actor: { type: 'agent', id: owner.userId, scopes: ['read', 'write'] },
        access: { isMember: true, role: 'owner', permissions: getOrganizationPermissionMap('owner') },
        services: { db, analysisScope, agentTurn: { workId, requestId: 'request', responseMessageId: 'msg_request' } },
    };
    const user = { ...owner, db, sessionId, req: new NextRequest('http://localhost/api/chat/work-writes') };
    const action = webActionRegistry.get('connection.createLocalSample')!;
    const proposal = async (name: string) => {
        const item = await proposeWorkAction(ctx, action, { name, count: 10 });
        assert.equal(item.status, 'pending');
        assert.ok(item.id);
        return item.id;
    };
    await chat.writes.setPolicy('org', { writable: false, allowFull: false });
    assert.equal((await chat.writes.policy('org')).writable, false);
    await assert.rejects(queueWorkAction(ctx, 'connection.create', { payload: { identities: [{ password: 'secret' }] } }), /sensitive/);
    await assert.rejects(queueWorkAction(ctx, 'connection.update', { options: '{"api_key":"secret"}' }), /sensitive/);
    assert.deepEqual(await workActionStatus(user), []);
    const bind = async (mode: 'read' | 'ask' | 'full') => {
        const previous = await chat.writes.session(user);
        const policy = await chat.writes.policy('org', 'work');
        const revision = randomUUID();
        await chat.writes.save(
            { ...owner, sessionId, requestId: ctx.services.agentTurn!.requestId, mode, revision, policyRevision: policy.revision, targets: [] },
            previous?.revision,
        );
        ctx.services.workGrant = mode === 'read' ? undefined : { mode, revision, req: user.req };
    };
    await bind('ask');
    const revoked = await proposal('Read only');
    const oldGrant = ctx.services.workGrant;
    await bind('read');
    await assert.rejects(proposal('Blocked'), /read-only/);
    await assert.rejects(decideWorkAction(user, revoked, true));
    ctx.services.workGrant = oldGrant;
    await assert.rejects(proposal('Stale turn'), /permission unavailable/);
    assert.equal((await workActionStatus(user)).find(item => item.id === revoked)?.status, 'expired');
    await bind('ask');
    const changed = await proposal('Changed');
    await bind('full');
    await assert.rejects(decideWorkAction(user, changed, true));
    await bind('ask');
    await decideWorkAction(user, changed, true);
    assert.equal((await workActionStatus(user)).find(item => item.id === changed)?.status, 'failed');
    assert.deepEqual(await connections.list('org'), []);
    const stale = await proposal('Revoked');
    await chat.writes.setPolicy('org', { writable: false, allowFull: false });
    await chat.writes.setPolicy('org', { writable: true, allowFull: false });
    await assert.rejects(decideWorkAction(user, stale, true));
    await bind('ask');
    const declined = await proposal('Decline');
    await decideWorkAction(user, declined, false);
    await assert.rejects(decideWorkAction(user, declined, true));
    const expired = await proposal('Expired');
    await database
        .update(schema.workActionApprovals)
        .set({ updatedAt: new Date(Date.now() - 16 * 60 * 1000) })
        .where(eq(schema.workActionApprovals.id, expired));
    await assert.rejects(decideWorkAction(user, expired, true));
    const id = await proposal('Approve this');
    const repeated = await queueWorkAction(ctx, action.id, { count: 10, name: 'Approve this' });
    assert.equal(repeated.status, 'duplicate');
    assert.equal(repeated.id, id);
    assert.equal('originalStatus' in repeated && repeated.originalStatus, 'pending');
    const all = await workActionStatus(user);
    assert.equal(all.find(item => item.id === declined)?.status, 'rejected');
    assert.equal(all.find(item => item.id === expired)?.status, 'expired');
    assert.deepEqual(all.find(item => item.id === id)?.input, { name: 'Approve this', count: 10 });
    const rows = await database.select().from(schema.workActionApprovals);
    assert.equal(JSON.stringify(rows).includes('Approve this'), false);
    assert.ok(rows.every(row => row.id === id || row.encryptedInput === null));
    for (const other of [{ userId: 'outsider' }, { organizationId: 'another' }, { sessionId: 'other' }]) {
        await assert.rejects(decideWorkAction({ ...user, ...other }, id, true));
        assert.deepEqual(await workActionStatus({ ...user, ...other }), []);
    }
    assert.deepEqual(await connections.list('org'), []);
    const sidebarActivity = async () => {
        const [run] = (await chat.listWorkSources(owner, [sessionId])).runs;
        return workActivity(run.status, run.metadata);
    };
    await works.setChatCompletion({
        ...owner,
        workId,
        requestId: 'request',
        completion: { status: 'partial', unfinished: ['APPROVAL_PENDING'], completed: [], canContinue: false },
    });
    await works.finishChatTurn({ ...owner, workId, requestId: 'request', outcome: 'completed' });
    assert.equal((await sidebarActivity()).needsInput, 'approval');
    const results = await Promise.allSettled([decideWorkAction(user, id, true), decideWorkAction(user, id, true)]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const completed = (await workActionStatus(user)).find(item => item.id === id);
    assert.equal(completed?.status, 'success', JSON.stringify(completed));
    assert.equal(completed.requestId, 'request');
    assert.equal(completed.input, undefined);
    assert.equal((await sidebarActivity()).needsInput, undefined);
    assert.ok(completed.result && completed.result.kind !== 'studio');
    assert.equal(completed.result.rowCount, 10);
    assert.equal(completed.result?.table, 'samples');
    const [saved] = await connections.list('org');
    assert.equal(saved.connection.id, completed.result.connectionId);
    const file = saved.connection.path;
    assert.ok(file);
    const sqlite = new Database(file, { readonly: true, fileMustExist: true });
    try {
        assert.deepEqual(sqlite.prepare('SELECT COUNT(*) AS rows FROM samples').get(), { rows: 10 });
    } finally {
        sqlite.close();
    }
    await assert.rejects(decideWorkAction(user, id, true));
    await assert.rejects(proposal('Finished'));
    await begin('next');
    ctx.services.agentTurn = { workId, requestId: 'next', responseMessageId: 'msg_next' };
    await bind('ask');
    const duplicate = await proposal('Approve this');
    await decideWorkAction(user, duplicate, true);
    const renamed = (await workActionStatus(user)).find(item => item.id === duplicate);
    assert.equal(renamed?.status, 'success', JSON.stringify(renamed));
    assert.ok(renamed.result && renamed.result.kind !== 'studio');
    assert.equal(renamed.result.name, 'Approve this (2)');
    assert.equal(renamed.result.renamed, true);
    assert.equal(renamed.result.rowCount, 10);
    assert.notEqual(renamed.result.connectionId, saved.connection.id);
    await assert.rejects(decideWorkAction(user, duplicate, true));
    assert.equal((await connections.getById('org', saved.connection.id))?.connection.name, 'Approve this');
    const directory = process.env.DORY_LOCAL_FILES_STORAGE_DIR;
    try {
        // Supply a regular file as the storage directory to trigger a deterministic creation failure.
        process.env.DORY_LOCAL_FILES_STORAGE_DIR = file;
        const denied = await proposal('No writable directory');
        await decideWorkAction(user, denied, true);
        assert.equal((await workActionStatus(user)).find(item => item.id === denied)?.reason, 'sqliteCreation');
    } finally {
        process.env.DORY_LOCAL_FILES_STORAGE_DIR = directory;
    }
    const superseded = await proposal('Superseded');
    await begin('new-request');
    await assert.rejects(decideWorkAction(user, superseded, true));
    assert.equal((await workActionStatus(user)).find(item => item.id === superseded)?.status, 'expired');
    assert.equal((await connections.list('org')).length, 2);

    // Pre-summary approvals must match the original tool payload even after the input was erased.
    const source = { id: 'app_mongo', type: 'mongodb' as const, name: 'Orders DB', configVersion: 1, version: '0.3.0', writable: true };
    const actionId = 'query.studioChange';
    const input = { connectionId: source.id, driver: source.type, id: 'abc', operation: 'update', table: 'shop.orders', values: { status: 'paid' } };
    const fingerprint = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const legacy = { ...owner, sessionId, workId, requestId: 'legacy', actionId, status: 'success' as const };
    await chat.actions.propose({ ...legacy, id: 'original', fingerprint });
    await chat.actions.propose({ ...legacy, id: 'different', fingerprint: 'does-not-match' });
    await chat.appendMessage({
        ...owner,
        sessionId,
        message: {
            ...owner,
            sessionId,
            id: 'legacy-answer',
            role: 'assistant',
            parts: ['original', 'different'].map(id => ({
                type: 'tool-dory_write' as const,
                toolCallId: id,
                state: 'output-available' as const,
                input: { actionId, input },
                output: { id, status: 'pending' },
            })),
        },
    });
    const history = await workActionStatus(user, [{ connectionId: source.id, connection: source.name }]);
    assert.deepEqual(history.find(item => item.id === 'original')?.result, {
        kind: 'studio',
        connectionId: source.id,
        name: source.name,
        table: 'shop.orders',
        operation: 'update',
        affected: 1,
    });
    assert.equal(history.find(item => item.id === 'different')?.result, undefined);
    assert.equal((await workActionStatus(user)).find(item => item.id === 'original')?.result, undefined);
});

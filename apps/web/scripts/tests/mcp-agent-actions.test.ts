import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

async function call(client: Client, name: string, args: Record<string, unknown>, errorCode?: string) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(Boolean(result.isError), Boolean(errorCode), JSON.stringify(result.content));
    if (errorCode) assert.equal(z.object({ error: z.object({ code: z.string() }) }).parse(result.structuredContent).error.code, errorCode, JSON.stringify(result.content));
    return result.structuredContent;
}

const create = 'connection.createLocalSample';
const change = 'query.change';
const catalog = z.object({ actions: z.array(z.object({ id: z.string(), runnable: z.boolean() })) });
const description = z.object({
    action: z.object({ id: z.string(), requiresConfirmation: z.boolean(), inputSchema: z.object({ properties: z.object({}) }) }),
    availability: z.object({ runnable: z.boolean() }),
});

test('external MCP clients discover actions, create SQLite and verify controlled mutations via the read-only SQL action', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'dory-mcp-action-'));
    const saved = { ...process.env };
    process.env.DB_TYPE = 'pglite';
    process.env.PGLITE_DB_PATH = join(directory, 'data', 'database');
    process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = join(directory, 'artifacts');
    process.env.DORY_LOCAL_FILES_STORAGE_DIR = join(directory, 'local-files');
    delete process.env.DATABASE_URL;
    const { bootstrapDoryRuntime, createHeadlessActionContext, shutdownDoryRuntime } = await import('@dory/server-core/runtime');
    const { createDoryMcpServer } = await import('@dory/server-core/mcp');
    const { authenticateDoryMcpToken, createDoryMcpToken } = await import('@dory/server-core/tokens');
    const { destroyDriverPool } = await import('@dory/drivers/core');
    const cleanup: Array<() => Promise<void>> = [];
    t.after(async () => {
        for (const close of cleanup.reverse()) await close();
        await shutdownDoryRuntime();
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        await rm(directory, { recursive: true, force: true });
    });

    const { db, identity } = await bootstrapDoryRuntime({ profile: 'headless', userDataDir: directory });
    const { getClient } = await import('@dory/database/postgres/client');
    const { user, organizationMembers } = await import('@dory/database/postgres/schemas');
    const storage = await getClient();
    for (const role of ['viewer', 'admin'] as const) {
        await storage.insert(user).values({ id: role, name: role, email: role + '@example.test' });
        await storage.insert(organizationMembers).values({ userId: role, organizationId: identity.organizationId, role, status: 'active' });
    }
    async function connect(scopes: string[], userId = identity.userId) {
        const { token } = await createDoryMcpToken({ db, organizationId: identity.organizationId, userId, scopes });
        const { auth } = await authenticateDoryMcpToken(db, token);
        const client = new Client({ name: 'dory-mcp-test', version: '1' });
        const server = createDoryMcpServer({ db, auth, locale: 'en' });
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        await server.connect(serverSide);
        cleanup.push(() => server.close());
        await client.connect(clientSide);
        cleanup.push(() => client.close());
        return client;
    }
    const owner = await connect(['read', 'write']);
    const reader = await connect(['read']);
    const viewer = await connect(['read', 'write'], 'viewer');
    const names = (await owner.listTools()).tools.map(tool => tool.name);
    assert.ok(names.includes('dory_write') && names.includes('dory_read'));
    assert.ok(!names.includes('dory_work_write'));
    const request = { operation: 'run', actionId: create, input: { name: 'MCP Sample', count: 10 } };
    await call(owner, 'dory_write', request, 'ACTION_FORBIDDEN');
    assert.deepEqual(await db.connections.list(identity.organizationId), []);
    await db.chat.writes.setPolicy(identity.organizationId, { writable: true, allowFull: false });

    for (const client of [owner, reader, viewer]) {
        const listed = catalog.parse(await call(client, 'dory_write', { operation: 'catalog' }));
        for (const actionId of [create, change]) {
            assert.equal(listed.actions.find(action => action.id === actionId)?.runnable, client === owner);
            const detail = description.parse(await call(client, 'dory_write', { operation: 'describe', actionId }));
            assert.equal(detail.action.id, actionId);
            assert.equal(detail.action.requiresConfirmation, true);
            assert.equal(detail.availability.runnable, client === owner);
        }
    }
    await call(reader, 'dory_write', request, 'ACTION_SCOPE_MISSING');
    await call(viewer, 'dory_write', request, 'ACTION_FORBIDDEN');
    await call(owner, 'dory_read', request, 'ACTION_NOT_AVAILABLE');
    const created = z
        .object({ data: z.object({ connectionId: z.string(), table: z.literal('samples'), rowCount: z.literal(10) }) })
        .parse(await call(owner, 'dory_write', request));
    const { connectionId } = created.data;
    cleanup.push(() => destroyDriverPool(connectionId));
    const source = { connectionId, database: 'main' };
    const verify = async (count: number) => {
        const result = await call(reader, 'dory_read', { operation: 'run', actionId: 'query.readOnlyExecute', input: { ...source, sql: 'SELECT COUNT(*) AS n FROM samples' } });
        const rows = z.object({ data: z.object({ results: z.array(z.array(z.object({ n: z.number() }))) }) }).parse(result);
        assert.deepEqual(rows.data.results, [[{ n: count }]]);
    };
    await verify(10);
    const insert = {
        operation: 'run',
        actionId: change,
        input: { ...source, operations: [{ kind: 'insert', table: 'samples', columns: ['id', 'name', 'email'], rows: [[11, 'MCP', 'mcp@example.com']] }] },
    };
    await call(reader, 'dory_write', insert, 'ACTION_SCOPE_MISSING');
    await call(viewer, 'dory_write', insert, 'ACTION_FORBIDDEN');
    await call(owner, 'dory_write', { ...insert, input: { ...source, sql: 'DELETE FROM samples' } }, 'ACTION_INPUT_INVALID');
    await verify(10);
    const mutation = await call(owner, 'dory_write', insert);
    z.object({ data: z.object({ status: z.literal('success') }) }).parse(mutation);
    await verify(11);
    await db.chat.writes.setPolicy(identity.organizationId, { writable: false, allowFull: false });
    await call(owner, 'dory_write', insert, 'ACTION_RESOURCE_FORBIDDEN');
    await verify(11);

    await t.test('personal Work projects respect account, source, database and revision boundaries', async () => {
        const run = (action: string, input: Record<string, unknown>) => ({ operation: 'run', actionId: 'work.project.' + action, input });
        const settings = {
            name: 'Personal project',
            instructions: 'Use monthly totals.',
            connectionIds: [connectionId],
            databasesByConnection: { [connectionId]: ['main'] },
        };
        const result = z.object({
            data: z.object({
                project: z.object({
                    id: z.string(),
                    revision: z.number(),
                    name: z.string(),
                    instructions: z.string(),
                    databasesByConnection: z.record(z.string(), z.array(z.string())),
                }),
            }),
        });
        const create = run('create', settings);
        await call(reader, 'dory_write', create, 'ACTION_SCOPE_MISSING');
        await call(owner, 'dory_write', run('create', { ...settings, userId: 'viewer' }), 'ACTION_INPUT_INVALID');
        await call(owner, 'dory_write', run('create', { name: settings.name, connectionIds: ['missing'] }), 'ACTION_RESOURCE_FORBIDDEN');
        const created = result.parse(await call(owner, 'dory_write', create)).data.project;
        const projectId = created.id;
        const list = run('list', {});
        const get = run('get', { projectId });
        const listed = z.object({ data: z.object({ projects: z.array(z.object({ id: z.string() }).passthrough()) }) });
        const projects = listed.parse(await call(reader, 'dory_read', list)).data.projects;
        assert.deepEqual(
            projects.map(item => item.id),
            [projectId],
        );
        assert.equal('instructions' in projects[0], false);
        await call(viewer, 'dory_read', list, 'ACTION_FORBIDDEN');
        const admin = await connect(['read', 'write'], 'admin');
        assert.deepEqual(listed.parse(await call(admin, 'dory_read', list)).data.projects, []);
        await call(admin, 'dory_read', get, 'ACTION_INPUT_INVALID');
        assert.deepEqual(result.parse(await call(reader, 'dory_read', get)).data.project, created);

        const { token } = await createDoryMcpToken({ db, organizationId: identity.organizationId, userId: identity.userId, scopes: ['read', 'write'] });
        const { auth } = await authenticateDoryMcpToken(db, token);
        const context = createHeadlessActionContext({ db, auth });
        const agent = { ...context, actor: { ...context.actor, type: 'agent' as const } };
        const { executeAction } = await import('@/lib/actions/server/execute');
        const rejected = { code: 'ACTION_RESOURCE_FORBIDDEN' };
        const limited = { ...agent, actor: { ...agent.actor, metadata: { allowedConnectionIds: [] } } };
        assert.deepEqual((await executeAction(limited, 'work.project.list', {})).data, { projects: [] });
        await assert.rejects(executeAction(limited, 'work.project.get', { projectId }), rejected);
        await assert.rejects(executeAction({ ...agent, actor: { ...agent.actor, metadata: { principalType: 'service' } } }, 'work.project.list', {}), rejected);
        const scope = { connectionIds: [connectionId], databasesByConnection: { [connectionId]: ['other'] } };
        await assert.rejects(executeAction({ ...agent, services: { db, analysisScope: scope } }, 'work.project.get', { projectId }), rejected);
        const differentProject = { ...agent, services: { db, analysisScope: { connectionIds: [connectionId], projectId: 'another' } } };
        assert.deepEqual((await executeAction(differentProject, 'work.project.list', {})).data, { projects: [] });
        await assert.rejects(executeAction(differentProject, 'work.project.get', { projectId }), rejected);
        const target = { projectId, revision: created.revision };
        const update = { ...target, patch: { name: 'Renamed' } };
        await assert.rejects(executeAction(agent, 'work.project.update', update), { code: 'ACTION_CONFIRMATION_REQUIRED' });
        await assert.rejects(executeAction(limited, 'work.project.update', update, { confirmationToken: 'approved' }), rejected);
        const edited = result.parse(await call(owner, 'dory_write', run('update', update))).data.project;
        assert.deepEqual(edited, { ...created, name: 'Renamed', revision: created.revision + 1 });
        await assert.rejects(db.workProjects.delete({ organizationId: identity.organizationId, userId: identity.userId, ...target }), { code: 409 });
        await call(owner, 'dory_write', run('update', update), 'ACTION_INPUT_INVALID');
        await call(owner, 'dory_write', run('delete', target), 'ACTION_INPUT_INVALID');
        const remove = run('delete', { projectId, revision: edited.revision });
        await call(reader, 'dory_write', remove, 'ACTION_SCOPE_MISSING');
        await call(owner, 'dory_write', remove);
        await call(owner, 'dory_write', run('create', { ...settings, databasesByConnection: { [connectionId]: ['missing'] } }), 'ACTION_INPUT_INVALID');
        assert.deepEqual(listed.parse(await call(reader, 'dory_read', list)).data.projects, []);

        const base = await db.knowledge.createModel({ organizationId: identity.organizationId, name: 'Sample knowledge', connectionIds: [connectionId] });
        const knowledgeOnly = run('create', { name: 'Knowledge only', knowledgeModelIds: [base.id] });
        const knowledgeProject = result.parse(await call(owner, 'dory_write', knowledgeOnly)).data.project;
        const knowledgeTarget = { projectId: knowledgeProject.id };
        const disabled = { ...agent, services: { db, analysisScope: { connectionIds: [], knowledgeMode: 'none' as const } } };
        await assert.rejects(executeAction(disabled, 'work.project.get', knowledgeTarget), rejected);
        await assert.rejects(executeAction(limited, 'work.project.get', knowledgeTarget), rejected);
        const analysisScope = {
            connectionIds: [],
            connectionMode: 'none' as const,
            knowledgeMode: 'manual' as const,
            knowledgeModelIds: [base.id],
            knowledgeSourceIds: [connectionId],
        };
        const scoped = { ...agent, services: { db, analysisScope } };
        const detail = await executeAction(scoped, 'work.project.get', knowledgeTarget);
        z.object({ project: z.object({ connectionIds: z.array(z.string()).length(0), knowledgeModelIds: z.tuple([z.literal(base.id)]) }) }).parse(detail.data);
        await executeAction(scoped, 'work.project.delete', { ...knowledgeTarget, revision: knowledgeProject.revision }, { confirmationToken: 'approved' });
        assert.deepEqual(listed.parse(await call(reader, 'dory_read', list)).data.projects, []);
    });
});

import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import type { AppContext } from '@/lib/server/apps/service';
import type { Tool } from 'ai';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { NextRequest } from 'next/server';
import { z } from 'zod';

// This test writes to disposable remote fixtures. Require explicit ports instead of using local database defaults.
const lance = process.env.DORY_STUDIO_TEST_LANCE;
// The generated projects must be owned by the test runner. Import executes native driver code.
const projects = process.env.DORY_EXPLORER_TEST_PROJECTS;
const scenario = projects
    ? 'Work uses packaged Explorer drivers without a custom page'
    : 'Work Studio actions use the installed drivers and review every change to the demo orders';
test(scenario, { skip: !projects && !lance }, async t => {
    const require = createRequire(import.meta.url);
    const serverOnlyPath = require.resolve('server-only');
    require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'ws-')));
    const storage = join(dir, 'apps');
    const root = join(dir, 'datasets');
    t.after(() => rm(dir, { recursive: true, force: true }));
    if (projects) {
        await cp(join(projects, 'directory-driver/fixtures/data'), join(root, 'demo'), { recursive: true });
    } else {
        for (const file of ['installed', 'registry.json']) await cp(join('localdata/apps', file), join(storage, file), { recursive: true });
        await cp(join(lance!, 'orders.lance'), join(root, 'demo/orders.lance'), { recursive: true });
    }
    Object.assign(process.env, {
        NODE_ENV: 'development',
        DORY_RUNTIME: 'web',
        NEXT_PUBLIC_DORY_RUNTIME: 'web',
        DORY_APPS_ENABLED: 'true',
        DB_TYPE: 'pglite',
        PGLITE_DB_PATH: join(dir, 'db'),
        DORY_APPS_STORAGE_DIR: storage,
        DORY_APP_DATA_ROOT: root,
        DS_SECRET_KEY: randomBytes(32).toString('base64'),
        DORY_LOCAL_FILES_STORAGE_DIR: join(dir, 'files'),
    });
    delete process.env.DATABASE_URL;
    const { getClient } = await import('@dory/database/postgres/client');
    const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
    const schema = await import('@dory/database/postgres/schemas');
    const client = await getClient();
    const native = (client as unknown as { $client: PGlite }).$client;
    assert.ok(native instanceof PGlite);
    const database = drizzle({ client: native, schema });
    await migrate(database, { migrationsFolder: '../../packages/database/src/pglite/migrations' });
    const db = await (await import('@dory/database')).getDBService();
    const { getAppHost, stopAppHost } = await import('@/lib/server/apps/host');
    const { handleAppRequest } = await import('@/lib/server/apps/service');
    const { discoverDirectories } = await import('@/lib/server/apps/directory');
    const { resolveBackgroundAccess } = await import('@/lib/server/authz/background');
    const { validateAnalysisScope } = await import('@/lib/server/work-documents');
    const { createChatAnalysis } = await import('@/lib/server/chat-analysis');
    const { prepareWorkWriteTurn, decideWrite } = await import('@/lib/server/work-writes');
    const { withPluginOutcomes } = await import('@/lib/server/work-plugin-verification');
    const { writeStatus } = await import('@/lib/server/work-write-access');
    const owner = { organizationId: 'org', userId: 'user' };
    await database.insert(schema.user).values({ id: 'user', name: 'User', email: 'user@example.test', isAnonymous: false });
    await database.insert(schema.organizations).values({ id: 'org', name: 'Test', ownerUserId: 'user' });
    await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
    const app: AppContext = {
        scope: owner,
        db: db.apps,
        host: await getAppHost(),
        admin: true,
        loginId: 'test',
        resolveAccess: (org, user) => resolveBackgroundAccess(db, org, user),
    };
    t.after(async () => {
        stopAppHost();
        await resetPgliteClient();
    });
    const sources: { driver: string; table: string; connectionId: string }[] = [];
    const handle = [...(await discoverDirectories()).keys()][0];
    const rows = [
        { id: 'apple', name: 'Apple' },
        { id: 'pear', name: 'Pear' },
    ];
    if (projects) {
        const server = createServer(async (req, res) => {
            if (req.url !== '/items') return res.writeHead(404).end();
            if (req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(rows));
            if (req.method !== 'POST') return res.writeHead(405).end();
            let body = '';
            for await (const chunk of req) body += chunk;
            const item = z.strictObject({ id: z.string(), name: z.string() }).parse(JSON.parse(body));
            if (rows.some(row => row.id === item.id)) return res.writeHead(409).end();
            rows.push(item);
            res.writeHead(201).end();
        });
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        t.after(() => {
            server.close();
        });
        const address = server.address();
        assert.ok(address && typeof address !== 'string');
        const actor = { ...owner, loginId: app.loginId };
        const host = app.host;
        await host.setNativeTrust(true);
        for (const driver of ['directory-driver', 'remote-driver']) {
            const dist = join(projects, driver, 'dist');
            const files = (await readdir(dist)).filter(name => name.endsWith('.doryapp'));
            assert.equal(files.length, 1);
            const bytes = await readFile(join(dist, files[0]));
            const token = await host.startImport('archive', actor);
            const size = 128 * 1024;
            for (let offset = 0; offset < bytes.length; offset += size) await host.importChunk(token, 'package.doryapp', offset, bytes.subarray(offset, offset + size), actor);
            const { manifest } = await host.prepareImport(token, actor);
            assert.equal(manifest.id, 'local.' + driver);
            assert.equal(manifest.workspace.defaultView, 'explorer');
            await host.approveImport(token, true, actor);
            for (let i = 0; i < 400; i++) {
                const state = await host.list(owner.userId);
                assert.equal(state.probe, undefined);
                assert.deepEqual(state.failures, {});
                if (!state.jobs?.length) {
                    assert.ok(state.installed.some(item => item.manifest.id === manifest.id && item.enabled));
                    break;
                }
                assert.ok(i < 399, 'Explorer installation timed out');
                await delay(25);
            }
            const config = driver === 'directory-driver' ? { handle } : { fields: { endpoint: 'http://127.0.0.1:' + address.port } };
            const result = await handleAppRequest(app, { action: 'saveConnection', input: { appId: manifest.id, name: driver, ...config } });
            sources.push({ driver, table: 'items', connectionId: z.object({ id: z.string() }).parse(result).id });
        }
    } else {
        const esPort = z.coerce.number().int().min(1).max(65535).parse(process.env.DORY_STUDIO_TEST_ES_PORT);
        const mongoPort = z.coerce.number().int().min(1).max(65535).parse(process.env.DORY_STUDIO_TEST_MONGO_PORT);
        for (const [driver, table, config] of [
            ['elasticsearch', 'dory-orders', { fields: { endpoint: `http://127.0.0.1:${esPort}`, auth: 'None', index: 'dory-orders', privateNetwork: 'true' } }],
            ['mongodb', 'dory_work.orders', { fields: { mode: 'URI', uri: `mongodb://127.0.0.1:${mongoPort}/dory_work`, database: 'dory_work', privateNetwork: 'true' } }],
            ['lancedb', 'orders', { handle }],
        ] as const) {
            const result = await handleAppRequest(app, { action: 'saveConnection', input: { appId: 'dory.' + driver + '-studio', name: driver, ...config } });
            sources.push({ driver, table, connectionId: z.object({ id: z.string() }).parse(result).id });
        }
    }
    const ids = sources.map(s => s.connectionId);
    process.env.DORY_WORK_PLUGIN_WRITE_IDS = ids.join(',');
    const analysisScope = await validateAnalysisScope(db, owner, { connectionIds: ids, connectionMode: 'manual', knowledgeMode: 'none' });
    assert.deepEqual(new Set(analysisScope.connectionIds), new Set(ids));
    for (const source of sources) {
        await t.test(source.driver, async () => {
            const sessionId = randomUUID();
            await db.chat.createGlobalSession({ ...owner, id: sessionId, metadata: { analysisScope } });
            const ctx = { db, ...owner, sessionId, req: new NextRequest('http://localhost/api/chat/work-writes') };
            const requestId = randomUUID();
            const work = await db.works.startChatTurn({
                ...owner,
                requestId,
                externalSessionId: 'chat:' + sessionId,
                metadata: { source: 'internal_chat', chatId: sessionId, progressCheckpoints: true, workspaceActions: true, analysisScope },
            });
            const sdk = createChatAnalysis({
                db,
                ...owner,
                chatId: sessionId,
                requestId,
                connectionId: null,
                analysisScope,
                progressCheckpoints: true,
                workspaceActions: true,
                locale: 'en',
                requestOrigin: 'http://localhost:3000',
                signal: new AbortController().signal,
                resolveWork: async () => work,
                access: (await resolveBackgroundAccess(db, 'org', 'user')) ?? undefined,
            });
            const bind = await prepareWorkWriteTurn(ctx, requestId, { mode: 'ask' });
            assert.ok(bind);
            sdk.bindWorkWrites(bind(work.workId, 'message'));
            const invoke = async (name: string, input: Record<string, unknown>) =>
                sdk.tools[name]!.execute!(input, { toolCallId: randomUUID(), context: undefined, messages: [], abortSignal: new AbortController().signal });
            const listed = JSON.stringify(await invoke('pluginSource', { operation: 'list' }));
            for (const id of ids) assert.ok(listed.includes(id));
            const { driver } = source;
            const key = 'work_test_' + randomUUID();
            const connectionId = source.connectionId;
            const description = await invoke('pluginSource', { operation: 'describe', connectionId });
            const standard = JSON.stringify(description).includes('"method":"insert"');
            if (!standard) assert.match(JSON.stringify(description), /workWrite_insert/);
            const target = standard
                ? { table: source.table }
                : driver === 'lancedb'
                  ? { table: 'orders' }
                  : driver === 'mongodb'
                    ? { database: 'dory_work', collection: 'orders' }
                    : { index: 'dory-orders' };
            // Send only fixture inputs to the model. Require exactly one matching call
            // before dispatching it through the real scoped Work tool.
            const modelInput = async <T extends { connectionId: string; method: string; args: string }>(name: string, definition: Tool, expected: T) => {
                const { resolveAiLanguageModel } = await import('@/lib/ai/execution/resolver');
                const { generateText } = await import('@/lib/ai/gateway');
                const execution = await resolveAiLanguageModel({ db, req: ctx.req, organizationId: owner.organizationId, role: 'chat' });
                const response = await generateText({
                    model: execution.model,
                    prompt:
                        'Call ' +
                        name +
                        ' exactly once on this test database. Use the following input. Keep args a JSON string. Do not approve anything.\n' +
                        JSON.stringify(expected),
                    tools: { [name]: { description: definition.description, inputSchema: definition.inputSchema } },
                    toolChoice: 'required',
                    maxOutputTokens: 768,
                    maxRetries: 0,
                    context: { ...owner, feature: 'work_driver_test', provider: execution.providerKey, model: execution.modelName, gateway: execution.gateway },
                });
                assert.equal(response.toolCalls.length, 1);
                const [call] = response.toolCalls;
                assert.equal(call.toolName, name);
                const input = z.looseObject({ connectionId: z.string(), method: z.string(), args: z.string() }).parse(call.input);
                assert.deepEqual({ ...input, args: JSON.parse(input.args) }, { ...expected, args: JSON.parse(expected.args) });
                t.diagnostic([driver, name, input.method, execution.modelName].join(' '));
                return input;
            };
            let modelQuery = standard && !!process.env.DORY_STUDIO_MODEL_ACTIONS;
            const query = async (method: string, args: object) => {
                const input = { connectionId, operation: 'read', method, args: JSON.stringify({ ...target, ...args }) };
                const result = await invoke('pluginSource', modelQuery ? await modelInput('pluginSource', sdk.tools.pluginSource!, input) : input);
                modelQuery = false;
                assert.ok(result && typeof result === 'object' && 'data' in result, JSON.stringify(result).slice(0, 240));
                return z.object({ data: z.unknown() }).parse(result).data;
            };
            const read = async (filter: Record<string, string>) => {
                if (standard) {
                    const page = z
                        .object({ version: z.number().optional(), rows: z.array(z.object({ id: z.unknown(), values: z.record(z.string(), z.unknown()) })) })
                        .parse(await query('query', { filter, limit: 3 }));
                    return { version: page.version, rows: page.rows.map(r => ({ ...r.values, rowId: r.id })) };
                }
                const version =
                    driver === 'lancedb'
                        ? Math.max(
                              ...z
                                  .array(z.object({ version: z.number() }))
                                  .parse(await query('listVersions', {}))
                                  .map(v => v.version),
                          )
                        : undefined;
                const data =
                    driver === 'lancedb'
                        ? await query('queryRows', {
                              version,
                              offset: 0,
                              limit: 3,
                              columns: ['order_id', 'status'],
                              filter: Object.entries(filter).map(([column, value]) => ({ column, op: 'eq', value })),
                          })
                        : driver === 'mongodb'
                          ? await query('find', { body: { filter, limit: 3 } })
                          : await query('search', { body: { size: 3, query: { term: filter } } });
                return {
                    version,
                    rows: z
                        .object({ rows: z.array(z.record(z.string(), z.unknown())) })
                        .parse(data)
                        .rows.slice(0, 3),
                };
            };
            const propose = async (operation: string, args: Record<string, unknown>, useModel = false) => {
                const tool = bind(work.workId, randomUUID()).plugin!;
                const params = standard ? { id: args.rowId ?? args.id, version: args.version, values: args.document ?? args.row ?? args.patch } : args;
                const input = { connectionId, method: standard ? operation : 'workWrite_' + operation, args: JSON.stringify({ ...target, ...params }) };
                if (standard && operation === 'insert') {
                    const before = await writeStatus(ctx);
                    const record = args.document ?? args.row;
                    for (const values of [[record], [record, record]]) {
                        const invalid = await tool.execute({ ...input, args: JSON.stringify({ ...target, ...params, values }) });
                        assert.ok(invalid.status === 'denied' && 'retryable' in invalid);
                        assert.equal(invalid.retryable, values.length === 1);
                        assert.equal(invalid.error?.code, 'INVALID_INPUT');
                    }
                    assert.deepEqual((await writeStatus(ctx)).batches, before.batches);
                }
                const modelWrite = standard && useModel && !!process.env.DORY_STUDIO_MODEL_ACTIONS;
                const result = await tool.execute(modelWrite ? await modelInput('pluginWrite', tool.definition, input) : input);
                assert.equal(result.status, 'pending', JSON.stringify(result));
                const { id } = z.object({ id: z.string() }).parse(result);
                const batch = (await writeStatus(ctx)).batches.find(b => b.id === id);
                assert.equal(batch?.status, 'pending');
                assert.equal(batch.connection, driver);
                assert.equal(batch.steps[0].table, source.table);
                return id;
            };
            if (projects) {
                assert.equal(standard, true);
                const id = 'orange';
                const values = { id, name: 'Orange' };
                const probe = async () => (await read({ id })).rows;
                const outside = async () =>
                    driver === 'directory-driver' ? (await readdir(join(root, 'demo'))).filter(name => name === id + '.json').length : rows.filter(row => row.id === id).length;
                assert.ok((await read({ id: 'apple' })).rows.length);
                assert.deepEqual(await probe(), []);
                for (const allow of [false, true]) {
                    const batch = await propose('insert', { id, document: values }, allow);
                    assert.equal(await outside(), 0);
                    const decision = await decideWrite(ctx, batch, allow);
                    assert.equal(decision.status, allow ? 'success' : 'rejected');
                    await assert.rejects(decideWrite(ctx, batch, true));
                    assert.equal(await outside(), Number(allow));
                    assert.equal((await probe()).length, Number(allow));
                    const step = (await writeStatus(ctx)).batches.find(b => b.id === batch)?.steps[0];
                    assert.equal(step?.verification?.status, allow ? 'matched' : undefined);
                    if (allow) {
                        assert.equal(step?.affected, 1);
                        if (process.env.DORY_STUDIO_REQUIRE_MODEL) assert.ok(step?.verification?.model);
                    }
                }
                return;
            }
            const sample = await read({ status: 'paid' });
            assert.equal(sample.rows.length, 3);
            assert.ok(sample.rows.every(row => JSON.stringify(row).includes('"status":"paid"')));
            const probe = () => read({ order_id: key });
            let snapshot = await probe();
            const values = { order_id: key, amount: 18, sku: 'coffee', region: 'east', quantity: 1, status: 'paid', ...(driver === 'lancedb' && { vector: [1, 1.8, 1] }) };
            const change = async (operation: string, fields?: object, approve = true, affected = 1) => {
                const version =
                    driver !== 'lancedb' && operation !== 'insert'
                        ? standard
                            ? z.object({ rows: z.array(z.object({ version: z.unknown() })).length(1) }).parse(await query('query', { id: key })).rows[0].version
                            : z.object({ version: z.unknown() }).parse(await query('getDocument', { id: key })).version
                        : undefined;
                const id = await propose(
                    operation,
                    {
                        ...(driver === 'lancedb'
                            ? { version: snapshot.version, ...(operation !== 'insert' && { rowId: snapshot.rows[0].rowId }) }
                            : { id: key, ...(version !== undefined && { version }) }),
                        ...(fields && { [operation === 'update' ? 'patch' : driver === 'lancedb' ? 'row' : 'document']: fields }),
                    },
                    approve && operation === 'insert',
                );
                if (operation === 'insert') assert.deepEqual(await probe(), snapshot);
                const decision = await decideWrite(ctx, id, approve);
                if (approve) assert.equal(decision.status, 'success', JSON.stringify(decision));
                await assert.rejects(decideWrite(ctx, id, true));
                const saved = (await writeStatus(ctx)).batches.find(a => a.id === id);
                assert.equal(saved?.status, approve ? 'success' : 'rejected');
                const step = saved.steps[0];
                if (approve) {
                    assert.equal(step.table, source.table);
                    assert.equal(step.pluginMethod, standard ? operation : 'workWrite_' + operation);
                    assert.equal(step.affected, affected);
                    assert.deepEqual(step.params, []);
                }
                const verification = step?.verification;
                assert.equal(verification?.status, approve ? 'matched' : undefined, JSON.stringify(saved));
                if (approve && process.env.DORY_STUDIO_REQUIRE_MODEL) {
                    assert.ok(verification?.model, JSON.stringify(verification));
                    t.diagnostic([driver, operation, affected, verification.model].join(' '));
                }
                const history = [
                    {
                        id: 'reply',
                        role: 'assistant' as const,
                        parts: [{ type: 'tool-pluginWrite' as const, toolCallId: 'propose', state: 'output-available' as const, input: {}, output: { status: 'pending', id } }],
                    },
                ];
                const followup = await withPluginOutcomes(ctx, history, ids);
                assert.equal(followup[0].parts.length, approve ? 2 : 1);
                if (approve) assert.match(JSON.stringify(followup[0].parts.at(-1)), /matched/);
                assert.deepEqual(await withPluginOutcomes(ctx, history, []), history);
                // Elasticsearch search is near real time. Poll reads only, never repeat a submission.
                for (let attempt = 0; ; attempt++) {
                    snapshot = await probe();
                    if (
                        !approve ||
                        driver !== 'elasticsearch' ||
                        attempt >= 3 ||
                        (operation === 'delete' ? !snapshot.rows.length : JSON.stringify(snapshot.rows).includes(operation === 'insert' ? 'paid' : 'refunded'))
                    )
                        break;
                    await new Promise(resolve => setTimeout(resolve, 500));
                }
            };
            assert.equal(snapshot.rows.length, 0);
            await change('insert', { ...values, status: 'rejected' }, false);
            assert.equal(snapshot.rows.length, 0);
            await change('insert', values);
            assert.equal(snapshot.rows.length, 1);
            assert.match(JSON.stringify(snapshot.rows), /"status":"paid"/);
            if (driver === 'lancedb') {
                const id = await propose('delete', { version: sample.version, rowId: snapshot.rows[0].rowId });
                const decision = await decideWrite(ctx, id, true);
                assert.ok(decision && decision.status !== 'success');
                assert.deepEqual(await probe(), snapshot);
            }
            await change('update', { status: 'refunded' });
            assert.match(JSON.stringify(snapshot.rows), /"status":"refunded"/);
            if (driver === 'mongodb') await change('update', { status: 'refunded', amount: 18 }, true, 0);
            await change('delete');
            assert.equal(snapshot.rows.length, 0);
            await assert.rejects(invoke('pluginSource', { operation: 'read', connectionId: 'app_other', method: 'listTables' }));
            const id = await propose('insert', driver === 'lancedb' ? { version: snapshot.version, row: values } : { id: key, document: values });
            process.env.DORY_WORK_PLUGIN_WRITE_IDS = ids.filter(i => i !== source.connectionId).join(',');
            try {
                await assert.rejects(decideWrite(ctx, id, true));
                assert.deepEqual(await probe(), snapshot);
            } finally {
                process.env.DORY_WORK_PLUGIN_WRITE_IDS = ids.join(',');
            }
        });
    }
});

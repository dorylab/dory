import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { LanguageModelV4GenerateResult } from '@ai-sdk/provider';
import { createDoryArtifactStore } from '@dory/artifacts';
import type { DBService } from '@dory/database';
import { PostgresArtifactsRepository } from '@dory/database/postgres/impl/artifacts';
import { PostgresResultSetsRepository } from '@dory/database/postgres/impl/result-sets';
import { PostgresSqlNamingRepository } from '@dory/database/postgres/impl/sql-naming';
import { PostgresOrganizationAiProvidersRepository } from '@dory/database/postgres/impl/organization-ai-providers';
import { PostgresOrganizationsRepository } from '@dory/database/postgres/impl/organization';
import { PostgresChatRepository } from '@dory/database/postgres/impl/chat';
import { PostgresTabStateRepository } from '@dory/database/postgres/impl/sql-console/tabs/tab-states';
import { PostgresKnowledgeRepository } from '@dory/database/postgres/impl/knowledge';
import { PostgresWorksRepository } from '@dory/database/postgres/impl/works';
import * as schema from '@dory/database/postgres/schemas';
import type { PostgresDBClient } from '@dory/shared';
import { isDesktopRuntime } from '@dory/shared/runtime';
import { PGlite } from '@electric-sql/pglite';
import { createAgentUIStream, type ToolExecutionOptions } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { eq } from 'drizzle-orm';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { Pool } from 'pg';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const [{ createChatAnalysis }, { buildDoryChatAgent }, { catalogSearchAction, catalogReadAction }, { queryReadOnlyExecuteAction }, { getOrganizationPermissionMap }] =
    await Promise.all([
        import('@/lib/server/chat-analysis'),
        import('@/lib/ai/agents/chat-agent'),
        import('@/lib/actions/server/domains/catalog'),
        import('@/lib/actions/server/domains/query/read-only-execute'),
        import('@/lib/auth/organization-ac'),
    ]);
const { schemaGetGraphAction } = await import('@/lib/actions/server/domains/schema/graph');
const { schemaListTablesAction } = await import('@/lib/actions/server/domains/schema/list-tables');
const { schemaListDatabasesAction } = await import('@/lib/actions/server/domains/schema/list-databases');
const { schemaDescribeTableAction } = await import('@/lib/actions/server/domains/schema/describe-table');
const { getAgentExecutionTools } = await import('@/lib/server/agent-execution');
const { getChatResponseText } = await import('@/lib/agent-runs/chat-response');

const scope = { organizationId: 'org', userId: 'user' };
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } };

async function fixture(progressCheckpoints = false, selectedDatabase?: string) {
    const dir = await mkdtemp(join(tmpdir(), 'dory-chat-analysis-'));
    const previous = process.env.DORY_ARTIFACTS_FILESYSTEM_DIR;
    process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = dir;
    const store = createDoryArtifactStore();
    if (previous === undefined) delete process.env.DORY_ARTIFACTS_FILESYSTEM_DIR;
    else process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = previous;
    const postgresUrl = process.env.DORY_TEST_POSTGRES_URL;
    const client = postgresUrl ? null : new PGlite();
    const admin = postgresUrl ? new Pool({ connectionString: postgresUrl }) : null;
    const databaseName = `dory_analysis_${randomUUID().replaceAll('-', '')}`;
    if (admin) await admin.query(`CREATE DATABASE "${databaseName}"`);
    const url = postgresUrl ? new URL(postgresUrl) : null;
    if (url) url.pathname = `/${databaseName}`;
    const pool = url ? new Pool({ connectionString: url.toString() }) : null;
    const pg = pool ? drizzlePg({ client: pool, schema }) : null;
    const database = pg ? (pg as unknown as ReturnType<typeof drizzle<typeof schema>>) : drizzle({ client: client!, schema });
    if (pg) await migratePg(pg, { migrationsFolder: new URL('../../../../packages/database/src/postgres/migrations', import.meta.url).pathname });
    else await migrate(database, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    const works = new PostgresWorksRepository(store);
    await works.init(database as unknown as PostgresDBClient);
    const chat = new PostgresChatRepository();
    const tabState = new PostgresTabStateRepository();
    Object.defineProperty(chat, 'db', { value: database });
    Object.defineProperty(tabState, 'db', { value: database });
    const artifacts = new PostgresArtifactsRepository();
    const resultSets = new PostgresResultSetsRepository(store);
    Object.defineProperty(artifacts, 'db', { value: database });
    Object.defineProperty(resultSets, 'db', { value: database });
    const sqlNaming = new PostgresSqlNamingRepository();
    Object.defineProperty(sqlNaming, 'db', { value: database });
    const knowledge = new PostgresKnowledgeRepository();
    await knowledge.init(database as unknown as PostgresDBClient);
    const organizations = new PostgresOrganizationsRepository();
    await organizations.init(database as unknown as PostgresDBClient);
    const db = { organizations, knowledge, works, chat, tabState, artifacts, resultSets, sqlNaming } as DBService;
    await database.insert(schema.user).values({ id: 'user', name: 'User', email: 'user@example.test', isAnonymous: isDesktopRuntime() });
    // Work history visibility checks the active membership even in an isolated Web test.
    await database.insert(schema.organizations).values({ id: scope.organizationId, ownerUserId: scope.userId, name: 'Test' });
    await database.insert(schema.organizationMembers).values({ ...scope, role: 'owner', status: 'active' });
    await chat.createGlobalSession({ ...scope, id: 'chat', connectionId: 'connection' });
    const start = (requestId: string, connectionIds?: string[], databasesByConnection?: Record<string, string | string[]>, knowledgeModelId?: string) =>
        works.startChatTurn({
            ...scope,
            requestId,
            connectionId: connectionIds ? null : 'connection',
            externalSessionId: 'chat:chat',
            metadata: {
                source: 'internal_chat',
                progressCheckpoints,
                database: selectedDatabase,
                chatId: 'chat',
                ...(connectionIds ? { analysisScope: { connectionIds, knowledgeModelId, ...(databasesByConnection ? { databasesByConnection } : {}) } } : {}),
            },
        });
    const makeAnalysis = (
        requestId: string,
        signal = new AbortController().signal,
        connectionIds?: string[],
        databasesByConnection?: Record<string, string | string[]>,
        reportRequested = false,
        inspectMemory?: Parameters<typeof createChatAnalysis>[0]['inspectMemory'],
        knowledgeModelId?: string,
    ) => {
        // Match the request-local lifecycle: resolving an old Run must not restart its turn.
        let work: ReturnType<typeof start> | undefined;
        return createChatAnalysis({
            progressCheckpoints,
            inspectMemory,
            database: selectedDatabase,
            reportRequested,
            db,
            ...scope,
            chatId: 'chat',
            requestId,
            connectionId: connectionIds ? null : 'connection',
            ...(connectionIds
                ? {
                      analysisScope: {
                          connectionIds: connectionIds ?? ['connection'],
                          knowledgeModelId,
                          ...(databasesByConnection ? { databasesByConnection } : {}),
                      },
                  }
                : {}),
            locale: 'en',
            requestOrigin: 'https://dory.test',
            signal,
            access: {
                source: 'local',
                userId: 'user',
                organization: { id: 'org' },
                organizationId: 'org',
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
            resolveWork: () => (work ??= start(requestId, connectionIds, databasesByConnection, knowledgeModelId)),
        });
    };
    return {
        db,
        client,
        database,
        works,
        chat,
        start,
        makeAnalysis,
        close: async () => {
            await client?.close();
            await pool?.end();
            if (admin) {
                await admin.query(`DROP DATABASE "${databaseName}"`);
                await admin.end();
            }
            await rm(dir, { recursive: true, force: true });
        },
    };
}

test('Work SDK and bound MCP share discovery, per-chat permissions, selected sources, and approval boundaries', async t => {
    const f = await fixture(true);
    t.after(f.close);
    const analysisScope = { connectionMode: 'auto' as const, connectionIds: [] };
    const requestId = 'agent-actions';
    const work = await f.works.startChatTurn({
        ...scope,
        requestId,
        externalSessionId: 'chat:chat',
        metadata: { source: 'internal_chat', chatId: 'chat', progressCheckpoints: true, workspaceActions: true, analysisScope },
    });
    const access = { source: 'local' as const, ...scope, organization: { id: 'org' }, isMember: true, role: 'owner' as const, permissions: getOrganizationPermissionMap('owner') };
    const options = {
        db: f.db,
        ...scope,
        chatId: 'chat',
        requestId,
        connectionId: null,
        analysisScope,
        progressCheckpoints: true,
        locale: 'en' as const,
        requestOrigin: 'https://dory.test',
        signal: new AbortController().signal,
        resolveWork: async () => work,
        access,
    };
    const sdk = createChatAnalysis(options);
    const report = createChatAnalysis({ ...options, workspaceActions: false });
    assert.equal(report.tools.dory_write, undefined);
    const { NextRequest } = await import('next/server');
    const req = new NextRequest('https://dory.test/api/chat');
    const grant = { mode: 'ask' as const, revision: 'rev', req };
    let enabled = false;
    const invoke = (name: string, input: Record<string, unknown>, scopes = ['read', 'write']) =>
        getAgentExecutionTools()
            .find(tool => tool.name === name)!
            .execute(
                {
                    ...scope,
                    access,
                    actor: { type: 'mcp', scopes },
                    services: { db: f.db, workGrant: enabled ? grant : undefined, agentTurn: { workId: work.workId, requestId, responseMessageId: 'msg_' + requestId } },
                },
                input,
            );
    for (const name of ['dory_read', 'dory_write']) {
        const input = { operation: 'catalog' };
        const internal = await sdk.tools[name]!.execute!(input, call('catalog-' + name));
        const external = await invoke(name, input);
        assert.deepEqual(internal, external);
    }
    const describe = { operation: 'describe', actionId: 'connection.createLocalSample' };
    const availability = async () => ((await invoke('dory_write', describe)) as { availability: { runnable: boolean; reason?: string } }).availability;
    assert.equal((await f.chat.writes.policy(scope.organizationId)).writable, false);
    assert.equal((await availability()).runnable, false);
    const create = { operation: 'run', actionId: describe.actionId, input: { name: 'Demo', count: 10 } };
    await assert.rejects(async () => invoke('dory_write', create), /read-only/);
    await assert.rejects(async () => sdk.tools.dory_write!.execute!(create, call('read-only')), /read-only/);
    assert.deepEqual(await f.chat.actions.list({ ...scope, sessionId: 'chat' }), []);
    await f.chat.writes.save({ ...scope, sessionId: 'chat', requestId, mode: 'ask', revision: grant.revision, policyRevision: 'default', targets: [] });
    enabled = true;
    sdk.bindWorkWrites({ grant });
    assert.equal((await availability()).runnable, true);
    const blocked = { operation: 'run', actionId: 'query.change', input: { connectionId: 'other', database: 'main' } };
    await assert.rejects(async () => invoke('dory_write', blocked), /outside the selected/);
    const change = (await invoke('dory_write', { ...describe, actionId: 'query.change' })) as { availability: { runnable: boolean } };
    assert.equal(change.availability.runnable, false);
    const approval = (await invoke('dory_write', create)) as { status: string; id: string };
    assert.equal(approval.status, 'pending', JSON.stringify(approval));
    assert.ok(approval.id);
    const duplicate = await sdk.tools.dory_write!.execute!(create, call('same-approval'));
    assert.equal((duplicate as { status: string }).status, 'duplicate');
    assert.equal((duplicate as { id: string }).id, approval.id);
    assert.equal((duplicate as { originalStatus: string }).originalStatus, 'pending');
    const pending = await f.chat.actions.list({ ...scope, sessionId: 'chat' });
    assert.equal(pending.length, 1);
    assert.equal(pending[0]?.id, approval.id);
    await f.chat.actions.claim({ ...scope, sessionId: 'chat' }, approval.id, false);
    const declined = await sdk.tools.dory_write!.execute!(create, call('same-after-decision'));
    assert.equal((declined as { originalStatus: string }).originalStatus, 'rejected');
    assert.equal((await f.chat.actions.list({ ...scope, sessionId: 'chat' })).length, 1);
    await assert.rejects(async () => invoke('dory_write', { ...create, input: { name: 'No access' } }, ['read']), /scope/);
    sdk.bindWorkWrites({ grant: { ...grant, mode: 'full' } });
    const catalog = (await sdk.tools.dory_write!.execute!({ operation: 'catalog' }, call('full-catalog'))) as {
        actions: { id: string; requiresConfirmation: boolean; runnable: boolean }[];
    };
    const permitted = catalog.actions.filter(action => action.runnable);
    assert.ok(permitted.some(action => action.id === 'work.project.create'));
    assert.ok(permitted.some(action => action.id === 'connection.delete'));
    assert.deepEqual(
        permitted.filter(action => action.requiresConfirmation),
        [],
    );
    assert.equal(catalog.actions.find(action => action.id === 'query.change')?.runnable, false);
    await assert.rejects(async () => sdk.tools.dory_write!.execute!(blocked, call('full-outside-scope')), /outside the selected/);
    enabled = false;
    const unbound = (await invoke('dory_write', { ...describe, actionId: 'work.project.create' })) as { action: { requiresConfirmation: boolean } };
    assert.equal(unbound.action.requiresConfirmation, false);

    const retryId = 'edited-action';
    const retryWork = await f.works.startChatTurn({
        ...scope,
        requestId: retryId,
        externalSessionId: 'chat:chat',
        metadata: { source: 'internal_chat', chatId: 'chat', progressCheckpoints: true, workspaceActions: true, analysisScope },
    });
    const owner = { ...scope, sessionId: 'chat' };
    await f.chat.writes.save(
        { ...owner, mode: 'full', requestId: retryId, approvalOnlyRequestId: retryId, revision: grant.revision, policyRevision: 'default', targets: [] },
        grant.revision,
    );
    const agentTurn = { workId: retryWork.workId, requestId: retryId, responseMessageId: 'msg_' + retryId };
    const retryAction = { ...create, input: { name: 'Edited', count: 10 } };
    const { queueWorkAction, workActionStatus, decideWorkAction } = await import('@/lib/server/work-action-approval');
    await assert.rejects(
        queueWorkAction(
            {
                ...scope,
                access,
                actor: { type: 'agent', scopes: ['read', 'write'] },
                services: { db: f.db, workGrant: { ...grant, mode: 'full' }, agentTurn },
            },
            'connection.createLocalSample',
            retryAction.input,
        ),
        /permission unavailable or changed/,
    );
    const mcp = await boundMcp(t, f.db, agentTurn, { grant });
    const retry = await mcp('dory_write', retryAction);
    assert.equal(retry.status, 'pending', JSON.stringify(retry));
    assert.ok(typeof retry.id === 'string');
    const review = { ...owner, req, db: f.db };
    assert.deepEqual((await workActionStatus(review)).find(row => row.id === retry.id)?.input, retryAction.input);
    const retrySdk = createChatAnalysis({ ...options, requestId: retryId, resolveWork: async () => retryWork });
    retrySdk.bindWorkWrites({ grant });
    assert.equal(((await retrySdk.tools.dory_write!.execute!(retryAction, call('same-retry'))) as { status: string }).status, 'duplicate');
    await decideWorkAction(review, retry.id, false);
    assert.equal((await workActionStatus(review)).find(row => row.id === retry.id)?.status, 'rejected');
    await assert.rejects(decideWorkAction(review, retry.id, true));

    const readOnlyId = 'read-only-outputs';
    const readOnlyWork = await f.works.startChatTurn({
        ...scope,
        requestId: readOnlyId,
        externalSessionId: 'chat:chat',
        metadata: { source: 'internal_chat', chatId: 'chat', workReadOnly: true, reportReadOnly: true, analysisScope },
    });
    const readOnly = createChatAnalysis({ ...options, requestId: readOnlyId, resolveWork: async () => readOnlyWork });
    await assert.rejects(async () => readOnly.tools.finishAnalysis!.execute!({ findings: [], finalAnswer: 'Save this' }, call('blocked-save')), /read-only/);
    const restricted = await f.start('manual', ['connection'], { connection: ['db'] });
    const { scopeAgentAction, workActionScope } = await import('@/lib/server/agent-actions');
    const { webActionRegistry } = await import('@/lib/actions/server/registry');
    const scoped = workActionScope({ connectionId: 'connection', metadata: { chatTurn: { database: 'db' } } });
    const ctx = {
        ...scope,
        access,
        actor: { type: 'agent' as const, scopes: ['read', 'write'] },
        services: { db: f.db, analysisScope: scoped, agentTurn: { workId: restricted.workId, requestId: 'manual', responseMessageId: 'msg_manual' } },
    };
    const schema = webActionRegistry.get('schema.listTables')!;
    const scopedInput = { connectionId: 'connection', database: 'db' };
    assert.deepEqual(scopeAgentAction(ctx, schema, scopedInput).actor.metadata?.allowedConnectionIds, ['connection']);
    assert.throws(() => scopeAgentAction(ctx, schema, { ...scopedInput, database: 'outside' }), /outside/);
    assert.throws(() => scopeAgentAction(ctx, schema, { ...scopedInput, identityId: 'other' }), /identity/);
    assert.throws(() => scopeAgentAction(ctx, schema, { connectionId: 'connection' }), /database/);
    await assert.rejects(
        async () =>
            getAgentExecutionTools()
                .find(tool => tool.name === 'dory_write')!
                .execute(
                    {
                        ...scope,
                        access,
                        actor: { type: 'mcp', scopes: ['read', 'write'] },
                        services: { db: f.db, agentTurn: { workId: restricted.workId, requestId: 'manual', responseMessageId: 'msg_manual' } },
                    },
                    create,
                ),
        /ordinary Work|global Work/,
    );
});

test('Work persists a scoped config and uses its endpoint even when another config serves the same model', async t => {
    const f = await fixture();
    t.after(f.close);
    const previousLicense = process.env.DORY_LICENSE;
    process.env.DORY_LICENSE = 'enterprise';
    t.after(() => {
        if (previousLicense === undefined) delete process.env.DORY_LICENSE;
        else process.env.DORY_LICENSE = previousLicense;
    });
    const providers = new PostgresOrganizationAiProvidersRepository();
    Object.defineProperty(providers, 'db', { value: f.database });
    const db = { ...f.db, organizationAiProviders: providers };
    const { configureWorkModels, listWorkModels, saveWorkModel } = await import('@/lib/server/work-model-selection');
    const { resolveAiExecutionTargetForOrganization } = await import('@/lib/ai/model/execution');
    const input = { organizationId: scope.organizationId, provider: 'openai-compatible' as const, model: 'shared-model' };
    const primary = await providers.create({ ...input, baseUrl: 'https://first.example.test/v1' });
    const selected = await providers.create({ ...input, baseUrl: 'https://second.example.test/v1', isDefault: false });
    const catalog = await listWorkModels(db, scope.organizationId, scope.userId);
    assert.equal(new Set(catalog.aiModelOptions.filter(option => [primary.id, selected.id].includes(option.id)).map(option => option.providerLabel)).size, 2);
    const target = { ...scope, sessionId: 'model-history' };
    await f.chat.createGlobalSession({ ...scope, id: target.sessionId, settings: { model: 'legacy' } });
    await saveWorkModel(db, scope, target.sessionId, selected.id);
    const stored = await f.chat.readSession(target);
    assert.deepEqual(stored?.settings, { model: 'legacy', workModelConfigId: selected.id });
    const resolve = (workModelConfigId?: string | null) => resolveAiExecutionTargetForOrganization('chat', { db, organizationId: scope.organizationId, workModelConfigId });
    assert.equal((await resolve()).organizationProviderId, primary.id);
    const execution = await resolve(stored?.settings?.workModelConfigId);
    assert.ok(execution.model);
    const fetch = t.mock.method(globalThis, 'fetch', async () =>
        Response.json({
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        }),
    );
    await execution.model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }] });
    assert.equal(String(fetch.mock.calls[0].arguments[0]), 'https://second.example.test/v1/chat/completions');
    const alternative = 'upstream/another-model';
    await configureWorkModels(db, scope.organizationId, selected.id, input.provider, [
        { id: alternative, label: 'Alternative' },
        { id: input.model, label: 'Original' },
        { id: 'gpt-5.2', label: 'Reasoning model' },
        { id: 'gpt-6.2-sol', label: 'gpt-6.2-sol' },
        { id: 'openai/gpt-6.2-astra', label: 'gpt-6.2-astra' },
    ]);
    const options = (await listWorkModels(db, scope.organizationId, scope.userId)).aiModelOptions.filter(option => option.id === selected.id);
    assert.deepEqual(
        options.map(option => [option.modelId, option.label]),
        [
            [alternative, 'Alternative'],
            [input.model, 'Original'],
            ['gpt-5.2', 'Reasoning model'],
            ['gpt-6.2-sol', 'GPT-6.2 Sol'],
            ['openai/gpt-6.2-astra', 'GPT-6.2 Astra'],
        ],
    );
    await saveWorkModel(db, scope, target.sessionId, selected.id, 'gpt-5.2', 'high');
    await assert.rejects(saveWorkModel(db, scope, target.sessionId, selected.id, alternative, 'high'), { code: 400 });
    assert.equal((await f.chat.readSession(target))?.settings?.workReasoningEffort, 'high');
    await saveWorkModel(db, scope, target.sessionId, selected.id, alternative);
    assert.equal((await f.chat.readSession(target))?.settings?.workReasoningEffort, undefined);
    assert.equal((await f.chat.readSession(target))?.settings?.workModelId, alternative);
    const alt = await resolveAiExecutionTargetForOrganization('chat', { db, organizationId: scope.organizationId, workModelConfigId: selected.id, workModelId: alternative });
    await alt.model!.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }] });
    assert.equal(String(fetch.mock.calls[1].arguments[0]), String(fetch.mock.calls[0].arguments[0]));
    assert.equal(JSON.parse(String(fetch.mock.calls[1].arguments[1]?.body)).model, alternative);
    await configureWorkModels(db, scope.organizationId, selected.id, input.provider, [{ id: input.model, label: 'Original' }]);
    await assert.rejects(saveWorkModel(db, scope, target.sessionId, selected.id, alternative), { code: 409 });
    await assert.rejects(saveWorkModel(db, { ...scope, userId: 'another-user' }, target.sessionId, null), { code: 404 });
    const savedEnv = {
        DORY_AI_PROVIDER: process.env.DORY_AI_PROVIDER,
        DORY_AI_CF_ACCOUNT_ID: process.env.DORY_AI_CF_ACCOUNT_ID,
        DORY_AI_CF_GATEWAY: process.env.DORY_AI_CF_GATEWAY,
        DORY_AI_CF_AIG_TOKEN: process.env.DORY_AI_CF_AIG_TOKEN,
    };
    Object.assign(process.env, {
        DORY_AI_PROVIDER: 'cloudflare',
        DORY_AI_CF_ACCOUNT_ID: 'fixture-account',
        DORY_AI_CF_GATEWAY: 'fixture-gateway',
        DORY_AI_CF_AIG_TOKEN: 'fixture-token',
    });
    t.after(() => {
        for (const [key, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    });
    const cloudId = 'system/cloudflare';
    const routes = ['openai/example', 'custom-test/analysis'];
    await configureWorkModels(
        db,
        scope.organizationId,
        cloudId,
        'cloudflare',
        routes.map(id => ({ id, label: id })),
    );
    await providers.clearDefault(scope.organizationId);
    assert.equal((await resolve(null)).modelName, routes[0]);
    await assert.rejects(resolveAiExecutionTargetForOrganization('chat', { db, organizationId: 'another-org', workModelConfigId: cloudId, workModelId: routes[1] }), { code: 409 });
    for (const id of routes) {
        const target = await resolveAiExecutionTargetForOrganization('chat', { db, organizationId: scope.organizationId, workModelConfigId: cloudId, workModelId: id });
        await target.model!.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }] });
        const call = fetch.mock.calls.at(-1)!;
        assert.equal(String(call.arguments[0]), 'https://gateway.ai.cloudflare.com/v1/fixture-account/fixture-gateway');
        assert.equal(JSON.parse(String(call.arguments[1]?.body))[0].query.model, id);
    }
    await configureWorkModels(db, scope.organizationId, cloudId, 'cloudflare', null);
    const automatic = await resolveAiExecutionTargetForOrganization('chat', {
        db,
        organizationId: scope.organizationId,
        workModelConfigId: cloudId,
        workModelId: 'moonshotai/kimi-k3.1-pro',
    });
    await automatic.model!.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }], temperature: 0.7 });
    const wire = fetch.mock.calls.at(-1)!;
    assert.equal(String(wire.arguments[0]), 'https://gateway.ai.cloudflare.com/v1/fixture-account/fixture-gateway/compat/chat/completions');
    const body = JSON.parse(String(wire.arguments[1]?.body));
    assert.equal(body.model, 'workers-ai/moonshotai/kimi-k3.1-pro');
    assert.equal('temperature' in body, false);
    await assert.rejects(saveWorkModel(db, scope, target.sessionId, cloudId, routes[1]), { code: 409 });
    await providers.update({ organizationId: scope.organizationId, id: selected.id, enabled: false });
    await assert.rejects(resolve(selected.id), { code: 409 });
    await saveWorkModel(db, scope, target.sessionId, null);
    assert.deepEqual((await f.chat.readSession(target))?.settings, { model: 'legacy', workModelConfigId: null });
});

const asset = {
    ref: 'dory://knowledge/model/sources/net-revenue',
    kind: 'knowledge_source' as const,
    title: 'Net revenue',
    summary: 'Revenue after refunds',
    connectionIds: ['connection'],
    knowledgeModelId: 'model',
    knowledgeModelName: 'Commerce',
    trustLevel: 'verified' as const,
    updatedAt: '2026-01-01T00:00:00Z',
    revision: 'v1',
    deepLink: '/org/knowledge/model',
};
const call = (id: string): ToolExecutionOptions<unknown> => ({ toolCallId: id, messages: [], context: {} });

// The model and datasource are controlled; authorization, tools, SQL workspace, snapshots,
// Findings, evidence validation and chat persistence use the actual production code.
test('built-in analysis closes the Knowledge → SQL → chart → Findings loop and preserves follow-ups', async t => {
    const f = await fixture();
    t.mock.method(catalogSearchAction, 'handler', async () => ({ assets: [asset], total: 1, nextCursor: null }));
    t.mock.method(catalogReadAction, 'handler', async () => ({
        asset,
        content: { definition: 'SUM(amount - refunded_amount)', checkedAt: new Date('2026-10-23T00:00:00Z') },
        relatedRefs: [],
        citation: { markdown: `[${asset.title}](${asset.deepLink})`, ref: asset.ref, title: asset.title, revision: 'v1', deepLink: asset.deepLink },
    }));
    let sqlCalls = 0;
    let failNextSql = false;
    t.mock.method(queryReadOnlyExecuteAction, 'handler', async () => {
        sqlCalls++;
        if (failNextSql) {
            failNextSql = false;
            throw new Error('Temporary SQL failure');
        }
        const sessionId = `sql-${sqlCalls}`;
        return {
            session: {
                sessionId,
                userId: 'user',
                connectionId: 'connection',
                sqlText: 'SELECT month, revenue, orders FROM monthly',
                status: 'success',
                source: 'ai',
                durationMs: 10,
            },
            queryResultSets: [
                {
                    sessionId,
                    setIndex: 0,
                    sqlText: 'SELECT month, revenue, orders FROM monthly',
                    columns: [
                        { name: 'month', type: 'text' },
                        { name: 'revenue', type: 'numeric' },
                        { name: 'orders', type: 'integer' },
                    ],
                    rowCount: 2,
                    status: 'success',
                },
            ],
            results: [
                [
                    { month: '2026-01', revenue: 180000, orders: 400 },
                    { month: '2026-02', revenue: 160000, orders: 350 },
                ],
            ],
            meta: {},
        };
    });
    try {
        const work = await f.start('turn-1');
        const analysis = f.makeAnalysis('turn-1');
        assert.match(JSON.stringify(await analysis.tools.search_assets!.execute!({ query: '月度净收入与订单数' }, call('knowledge-search'))), /net-revenue/);
        const initialRead = await analysis.readInitialKnowledge(asset.ref);
        if (initialRead.state === 'output-error') assert.fail(initialRead.errorText);
        let step = 0;
        const answer = 'February net revenue was 160,000; orders were 350. Revenue fell from January. Currency is not established.';
        const model = new MockLanguageModelV4({
            doGenerate: async options => {
                if (step === 0) {
                    assert.ok(options.tools?.some(tool => tool.name === 'sqlRunner'));
                    assert.match(JSON.stringify(options.prompt.at(-1)), /SUM\(amount - refunded_amount\)/);
                }
                const outputs = await f.database.select().from(schema.artifacts);
                const actions = [
                    ['sqlRunner', { sql: 'SELECT month, revenue, orders FROM monthly', database: 'main' }],
                    ['chartBuilder', { chartType: 'line', xKey: 'month', yKeys: [{ key: 'revenue' }] }],
                    [
                        'finishAnalysis',
                        {
                            status: 'completed',
                            summaryTitle: 'Monthly revenue',
                            finalAnswer: answer,
                            findings: [{ title: 'February revenue declined', content: answer, evidenceArtifactIds: outputs.map(item => item.id), isPrimary: true }],
                            steps: ['Read net revenue definition', 'Compared monthly revenue and orders'],
                        },
                    ],
                ] as const;
                const [toolName, input] = actions[step++]!;
                return {
                    content: [{ type: 'tool-call', toolCallId: `call-${step}`, toolName, input: JSON.stringify(input) }],
                    finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                    usage,
                    warnings: [],
                } satisfies LanguageModelV4GenerateResult;
            },
        });
        const agent = buildDoryChatAgent({
            model,
            tools: analysis.tools,
            instructions: 'Analyze monthly net revenue and orders.',
            structuredCompletion: true,
            requestId: 'turn-1',
            context: {},
            recordUsage: async () => {},
        });
        model.doStream = async options => {
            const generated = await model.doGenerate(options);
            return {
                stream: new ReadableStream({
                    start(controller) {
                        controller.enqueue({ type: 'stream-start', warnings: [] });
                        for (const content of generated.content) if (content.type === 'tool-call') controller.enqueue(content);
                        controller.enqueue({ type: 'finish', finishReason: generated.finishReason, usage: generated.usage });
                        controller.close();
                    },
                }),
            };
        };
        const stream = await createAgentUIStream({
            agent,
            uiMessages: [
                { id: 'question', role: 'user', parts: [{ type: 'text', text: 'Analyze monthly revenue' }] },
                { id: 'msg_turn-1', role: 'assistant', parts: [initialRead] },
            ],
            generateMessageId: () => 'msg_turn-1',
            onEnd: async event => {
                assert.deepEqual(event.responseMessage.parts[0], initialRead);
                await f.chat.appendMessage({
                    ...scope,
                    sessionId: 'chat',
                    updateExistingAssistant: true,
                    message: {
                        id: event.responseMessage.id,
                        ...scope,
                        sessionId: 'chat',
                        role: 'assistant',
                        parts: event.responseMessage.parts as unknown as Parameters<typeof f.chat.appendMessage>[0]['message']['parts'],
                        metadata: { requestId: 'turn-1', agentRunId: work.workId, summarySaved: true },
                    },
                });
            },
        });
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        assert.ok(chunks.some(chunk => chunk.type === 'tool-output-available'));
        assert.ok(!chunks.some(chunk => chunk.type === 'error'));
        assert.equal(step, 3, 'chart generation must not stop the loop');
        const chartOutput = chunks.find(chunk => chunk.type === 'tool-output-available' && chunk.toolCallId === 'call-2');
        assert.ok(chartOutput && chartOutput.type === 'tool-output-available');
        assert.deepEqual((chartOutput.output as { data: unknown[] }).data, [
            { month: '2026-01', revenue: 180000, orders: 400 },
            { month: '2026-02', revenue: 160000, orders: 350 },
        ]);
        assert.equal(analysis.getFinalAnswer(), answer);
        await f.works.finishChatTurn({ ...scope, workId: work.workId, requestId: 'turn-1', outcome: 'completed', requireSummary: true });
        assert.equal((await f.works.getById({ ...scope, workId: work.workId }))?.status, 'completed');
        const snapshot = await f.works.getSnapshot({ ...scope, workId: work.workId });
        assert.equal(snapshot?.sessions.length, 1);
        assert.equal(snapshot?.tabs.length, 1);
        const findings = await f.works.listFindings({ ...scope, workId: work.workId });
        assert.equal(findings.length, 1);
        assert.equal(findings[0]?.evidence.length, 1);
        const summary = (await f.works.getById({ ...scope, workId: work.workId }))?.metadata?.agentRunSummary as {
            sections: Array<{ findingIds: string[]; responseMessageId: string }>;
        };
        assert.deepEqual(summary.sections[0]?.findingIds, [findings[0]?.id]);
        assert.equal(summary.sections[0]?.responseMessageId, 'msg_turn-1');
        const responses = await f.works.listChatResponses({ ...scope, workId: work.workId });
        assert.equal(getChatResponseText(responses[0]?.parts), answer);
        const events = await f.works.listEvents({ ...scope, workId: work.workId });
        assert.equal(events.find(event => event.toolName === 'dory_search_assets')?.inputSummary?.activitySource, 'tool');
        for (const [toolName, toolCallId] of [
            ['dory_read_asset', 'turn-1'],
            ['dory_run_readonly_sql', 'call-1'],
            ['chartBuilder', 'call-2'],
            ['dory_finish_work', 'call-3'],
        ]) {
            assert.equal(events.find(event => event.toolName === toolName)?.inputSummary?.toolCallId, toolCallId);
        }
        for (const toolName of ['dory_search_assets', 'dory_read_asset', 'dory_run_readonly_sql', 'chartBuilder', 'dory_finish_work']) {
            assert.ok(events.some(event => event.toolName === toolName && event.inputSummary?.requestId === 'turn-1'));
        }
        assert.equal((await f.start('turn-2')).workId, work.workId);
        const next = f.makeAnalysis('turn-2');
        const sql = next.tools.sqlRunner!;
        failNextSql = true;
        const failed = await sql.execute!({ sql: 'SELECT revenue FROM monthly' }, call('failed-query'));
        assert.equal((failed as { ok: boolean }).ok, false);
        await Promise.all([sql.execute!({ sql: 'SELECT revenue FROM monthly' }, call('same-call')), sql.execute!({ sql: 'SELECT revenue FROM monthly' }, call('same-call'))]);
        assert.equal(sqlCalls, 3, 'a retry executes once and duplicate SDK execution must not repeat SQL');
        const followup = { status: 'completed', finalAnswer: 'The prior result remains valid.', findings: [], steps: ['Reviewed prior evidence'] };
        await next.tools.finishAnalysis!.execute!(followup, call('finish-2'));
        await next.tools.finishAnalysis!.execute!(followup, call('finish-2-retry'));
        assert.equal((await f.works.listChatResponses({ ...scope, workId: work.workId })).length, 2);
        assert.equal((await f.works.listFindings({ ...scope, workId: work.workId })).length, 1);
        await assert.rejects(analysis.tools.finishAnalysis!.execute!(followup, call('old')) as Promise<unknown>, /no longer active/);
    } finally {
        await f.close();
    }
});

test('report SQL preflight rejects a truncated SQLite ratio within the selected data source only', async () => {
    const f = await fixture();
    try {
        const lookups: string[] = [];
        Object.defineProperty(f.db, 'connections', {
            value: {
                getById: async (organizationId: string, id: string) => {
                    lookups.push(organizationId + '/' + id);
                    return { connection: { type: 'sqlite' } };
                },
            },
        });
        const analysis = f.makeAnalysis('report-sql', undefined, ['connection'], undefined, true);
        const sql = 'SELECT (SUM(paid_cents) - SUM(cost_cents)) / NULLIF(SUM(paid_cents), 0) * 100.0 AS margin_pct FROM daily_sales';
        const run = (connectionId: string) => analysis.tools.sqlRunner.execute!({ connectionId, database: 'main', sql }, call('report-ratio')) as Promise<unknown>;
        await assert.rejects(run('outside'), /outside the selected analysis scope/);
        await assert.rejects(run('connection'), /TOOL_INPUT_INVALID: SQLite/);
        assert.deepEqual(lookups, [scope.organizationId + '/connection']);
    } finally {
        await f.close();
    }
});

test('a pending definition blocks SQL and stale replies cannot unlock the next turn', async () => {
    const f = await fixture();
    try {
        const requestId = 'definition-check';
        const work = await f.works.startChatTurn({
            ...scope,
            requestId,
            externalSessionId: 'chat:chat',
            connectionId: null,
            metadata: { source: 'internal_chat', reviewDefinitions: true, analysisScope: { connectionIds: ['connection'] } },
        });
        const owner = { ...scope, requestId, workId: work.workId };
        const analysis = f.makeAnalysis(requestId, undefined, ['connection']);
        const execute = () => analysis.tools.sqlRunner.execute!({ connectionId: 'connection', database: 'main', sql: 'select 1' }, call('sql')) as Promise<unknown>;
        await assert.rejects(execute, /Resolve the business definition/);
        const review = { question: 'active customers?', options: ['logins', 'orders'] };
        await f.works.setChatDefinitionReview({ ...owner, review, awaitingChoice: true });
        await assert.rejects(execute, /Resolve the business definition/);
        const next = await f.start('definition-choice', ['connection']);
        assert.equal(next.workId, work.workId);
        assert.deepEqual(next.metadata?.definitionReview, review);
        await assert.rejects(f.works.setChatDefinitionReview({ ...owner, review: null, awaitingChoice: false }), /no longer active/);
    } finally {
        await f.close();
    }
});

test('missing Knowledge, failed SQL, invalid evidence, cancellation and stale turns remain honest', async t => {
    const f = await fixture();
    try {
        t.mock.method(catalogSearchAction, 'handler', async () => ({ assets: [], total: 0, nextCursor: null }));
        const work = await f.start('errors');
        const analysis = f.makeAnalysis('errors');
        assert.match(JSON.stringify(await analysis.tools.search_assets!.execute!({ query: 'unknown metric' }, call('empty-search'))), /"assets":\[\]/);
        t.mock.method(queryReadOnlyExecuteAction, 'handler', async () => {
            throw new Error('Only read-only SQL is allowed');
        });
        const denied = await analysis.tools.sqlRunner!.execute!({ sql: 'DELETE FROM orders' }, call('denied'));
        assert.equal((denied as { ok: boolean }).ok, false);
        assert.equal((denied as { manualExecution: { required: boolean } }).manualExecution.required, true);
        await assert.rejects(
            analysis.tools.finishAnalysis!.execute!(
                { status: 'completed', finalAnswer: 'Wrong', findings: [{ title: 'Invalid', evidenceArtifactIds: ['invented'] }], steps: ['Tried analysis'] },
                call('invalid'),
            ) as Promise<unknown>,
            /Evidence|evidence/,
        );
        assert.equal((await f.works.listFindings({ ...scope, workId: work.workId })).length, 0);
        await f.works.finishChatTurn({ ...scope, workId: work.workId, requestId: 'errors', outcome: 'completed', requireSummary: true });
        assert.equal((await f.works.getById({ ...scope, workId: work.workId }))?.status, 'error');
        await f.start('cancel');
        const controller = new AbortController();
        controller.abort();
        await assert.rejects(f.makeAnalysis('cancel', controller.signal).tools.read_asset!.execute!({ ref: asset.ref }, call('aborted')) as Promise<unknown>, /abort/i);
        await assert.rejects(f.works.listChatResponses({ ...scope, userId: 'other', workId: work.workId }), /not found/i);
        await assert.rejects(f.works.startChatTurn({ ...scope, requestId: 'other-connection', connectionId: 'different', externalSessionId: 'chat:chat' }), /already bound/);
    } finally {
        await f.close();
    }
});

test('concurrent starts share one Run and a missing answer cannot complete a turn', async t => {
    const f = await fixture();
    try {
        const [first, second] = await Promise.all([f.start('first'), f.start('first')]);
        assert.equal(first.workId, second.workId);
        assert.equal((await f.database.select().from(schema.works)).length, 1);
        await f.works.bindChatBridgeJob({ ...scope, workId: first.workId, requestId: 'first', jobId: 'job' });
        assert.deepEqual(await f.works.getChatBridgeTurn({ ...scope, jobId: 'job' }), { workId: first.workId, requestId: 'first' });
        assert.equal(await f.works.getChatBridgeTurn({ ...scope, userId: 'other', jobId: 'job' }), null);
        const append = t.mock.method(f.chat, 'appendMessage', async () => {
            throw new Error('Message storage unavailable');
        });
        const analysis = f.makeAnalysis('first');
        await assert.rejects(
            analysis.tools.finishAnalysis!.execute!(
                { status: 'completed', finalAnswer: 'Knowledge answer', findings: [{ title: 'Verified definition', content: 'Knowledge answer' }], steps: ['Read knowledge'] },
                call('finish'),
            ) as Promise<unknown>,
            /storage unavailable/,
        );
        assert.equal(analysis.getFinalAnswer(), null);
        assert.equal((await f.works.listFindings({ ...scope, workId: first.workId })).length, 1);
        await f.works.finishChatTurn({ ...scope, workId: first.workId, requestId: 'first', outcome: 'completed', requireSummary: true });
        assert.equal((await f.works.getById({ ...scope, workId: first.workId }))?.status, 'error');
        append.mock.restore();
        await f.start('second');
        assert.equal(await f.works.getChatBridgeTurn({ ...scope, jobId: 'job' }), null);
        assert.equal(await f.works.finishChatTurn({ ...scope, workId: first.workId, requestId: 'first', outcome: 'failed' }), null);
        assert.equal((await f.works.getById({ ...scope, workId: first.workId }))?.status, 'active');
    } finally {
        await f.close();
    }
});

test('Knowledge failure is distinct from no hits and running activity keeps the same event ID', async t => {
    const f = await fixture();
    try {
        const work = await f.start('search');
        let release!: () => void;
        const wait = new Promise<void>(resolve => {
            release = resolve;
        });
        let entered!: () => void;
        const ready = new Promise<void>(resolve => {
            entered = resolve;
        });
        t.mock.method(catalogSearchAction, 'handler', async () => {
            entered();
            await wait;
            throw new Error('Search unavailable');
        });
        const pending = f.makeAnalysis('search').tools.search_assets!.execute!({ query: 'monthly revenue' }, call('search-call')) as Promise<unknown>;
        const failure = assert.rejects(pending, /Search unavailable/);
        await ready;
        const running = await f.works.listEvents({ ...scope, workId: work.workId });
        assert.equal(running.length, 1);
        assert.equal(running[0]?.status, 'running');
        release();
        await failure;
        const events = await f.works.listEvents({ ...scope, workId: work.workId });
        assert.equal(events.length, 1);
        assert.equal(events[0]?.eventId, running[0]?.eventId);
        assert.equal(events[0]?.status, 'error');
    } finally {
        await f.close();
    }
});

test('ordinary answers, tool budget and failed saves finish with text without forcing or retrying conclusions', async t => {
    const { tool } = await import('ai');
    const { z } = await import('zod');
    for (const scenario of ['ordinary', 'budget', 'failed-save', 'invalid-save'] as const) {
        await t.test(scenario, async () => {
            let calls = 0;
            let finishes = 0;
            let invalid = 0;
            const model = new MockLanguageModelV4({
                doGenerate: async options => {
                    const index = calls++;
                    if (scenario === 'ordinary' || (scenario === 'budget' ? index >= 2 : index >= 1)) {
                        assert.equal(options.toolChoice?.type, scenario === 'ordinary' ? 'auto' : 'none');
                        return {
                            content: [{ type: 'text', text: 'Available analysis. Saving was not requested or did not succeed.' }],
                            finishReason: { unified: 'stop', raw: 'stop' },
                            usage,
                            warnings: [],
                        };
                    }
                    return {
                        content: [
                            {
                                type: 'tool-call',
                                toolCallId: String(index),
                                toolName: scenario === 'budget' ? 'inspect' : 'finishAnalysis',
                                input: scenario === 'invalid-save' ? '{}' : '{"answer":"analysis"}',
                            },
                        ],
                        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                        usage,
                        warnings: [],
                    };
                },
            });
            const agent = buildDoryChatAgent({
                model,
                tools: {
                    inspect: tool({ inputSchema: z.object({}), execute: async () => ({ ok: true }) }),
                    finishAnalysis: tool({
                        inputSchema: z.object({ answer: z.string() }),
                        execute: async (): Promise<{ ok: boolean }> => {
                            finishes++;
                            throw new Error('Evidence unavailable');
                        },
                    }),
                },
                instructions: 'Answer, saving only if explicitly requested.',
                maxSteps: 2,
                structuredCompletion: true,
                onSummaryInputError: async () => {
                    invalid++;
                },
                requestId: scenario,
                context: {},
                recordUsage: async () => {},
            });
            const result = await agent.generate({ prompt: 'Analyze' });
            assert.match(result.text, /Available analysis/);
            assert.equal(finishes, scenario === 'failed-save' ? 1 : 0);
            assert.equal(invalid, scenario === 'invalid-save' ? 1 : 0);
            assert.equal(calls, scenario === 'ordinary' ? 1 : scenario === 'budget' ? 3 : 2);
        });
    }
});

function successfulIdQuery(input: Parameters<typeof queryReadOnlyExecuteAction.handler>[1]) {
    const sessionId = randomUUID();
    return {
        session: { sessionId, userId: scope.userId, connectionId: input.connectionId, database: input.database, sqlText: input.sql, status: 'success', source: 'ai' },
        queryResultSets: [{ sessionId, setIndex: 0, sqlText: input.sql, columns: [{ name: 'id', type: 'integer' }], rowCount: 1, status: 'success' }],
        results: [[{ id: 42 }]],
        meta: {},
    };
}

test('Work isolates orders definitions before retrieval, applies the selected revision and never combines two bases', async t => {
    const { default: Sqlite } = await import('better-sqlite3');
    const { createTurnMemory } = await import('@/lib/server/knowledge-memory/turn');
    const { relationCatalog } = await import('@/lib/server/knowledge-memory/targets');
    t.mock.method(relationCatalog, 'load', async () => ({ tables: [{ name: 'orders' }, { name: 'customers' }], views: [] }));
    const { knowledgeChoices, singleKnowledgeScope } = await import('@/lib/server/knowledge-selection');
    const { resolveSemanticModelContext } = await import('@/lib/server/semantic-model-context');
    const f = await fixture(true);
    t.after(f.close);
    const rows = new Sqlite(':memory:');
    t.after(() => {
        rows.close();
    });
    rows.exec('CREATE TABLE orders (paid_amount INTEGER, refund_amount INTEGER); INSERT INTO orders VALUES (100,20), (80,0)');
    const connectionId = 'sales';
    const connection = { id: connectionId, organizationId: scope.organizationId, name: 'Sales', type: 'sqlite', engine: 'sqlite' };
    await f.database.insert(schema.connections).values(connection);
    Object.defineProperty(f.db, 'connections', { value: { getById: async () => ({ connection }) } });
    const create = (name: string) => f.db.knowledge.createModel({ ...scope, name, connectionIds: [connectionId] });
    const finance = await create('Finance');
    const ops = await create('Operations');
    await f.database.update(schema.knowledgeModelSources).set({ schemaCheckedAt: new Date() });
    const target = { connectionId, database: 'main', table: 'orders', schema: null };
    const update = (knowledgeModelId: string, contentText: string, expectedRevision: number | null = null) =>
        f.db.knowledge.objects.saveDocument({ ...scope, target, knowledgeModelId, contentText, expectedRevision });
    const net = 'SUM(paid_amount - refund_amount)';
    const gross = 'SUM(paid_amount)';
    const initialFinance = await update(finance.id, net);
    const initialOps = await update(ops.id, gross);
    const question = '上个月销售额是多少？';
    const sources = [connectionId];
    const auto = { connectionIds: sources, knowledgeMode: 'auto' as const };
    const rules = t.mock.method(f.db.knowledge, 'listAnalysisRuleCandidates');
    const search = t.mock.method(f.db.knowledge, 'searchCatalog');
    const objects = t.mock.method(f.db.knowledge.objects, 'readContext');
    const choices = await knowledgeChoices(f.db, { ...scope, scope: auto, question, tableConnections: sources, allowed: sources });
    assert.deepEqual(new Set(choices.map(c => c.id)), new Set([finance.id, ops.id]));
    for (const candidate of [auto, { ...auto, knowledgeMode: 'manual' as const, knowledgeModelIds: [finance.id, ops.id] }]) {
        const initial = await resolveSemanticModelContext(f.db, { ...scope, scope: singleKnowledgeScope(candidate), question });
        assert.equal(initial.context, null);
    }
    assert.equal(search.mock.callCount() + rules.mock.callCount() + objects.mock.callCount(), 0);
    const totals: number[] = [];
    const calculate = async (id: string, expected: string, revision: number) => {
        const turn = createTurnMemory(f.db, { ...scope, includeTeam: true, includePersonal: true, allowedConnectionIds: sources, modelIds: [id], question }, 'zh');
        await turn.inspect(connectionId, false, { operation: 'describe_table', database: 'main', table: 'customers' });
        assert.doesNotMatch(turn.instruction(), /paid_amount/);
        await assert.rejects(turn.inspect(connectionId, true, { database: 'main', sql: 'SELECT * FROM orders' }), /Review/);
        const context = turn.instruction();
        const formulas = context.match(/SUM\(paid_amount(?: - refund_amount)?\)/g);
        assert.ok(formulas);
        assert.deepEqual(formulas, [expected]);
        assert.ok(context.includes('"revision":' + revision));
        // Execute only the fixture's two known expressions. No live provider or user data.
        const sql = 'SELECT ' + (formulas[0] === net ? net : gross) + ' FROM orders';
        await turn.inspect(connectionId, true, { database: 'main', sql });
        totals.push(rows.prepare(sql).pluck().get() as number);
    };
    await calculate(finance.id, net, initialFinance.revision);
    await calculate(ops.id, gross, initialOps.revision);
    const newOps = await update(ops.id, net, initialOps.revision);
    await calculate(ops.id, net, newOps.revision);
    await calculate(finance.id, net, initialFinance.revision);
    assert.deepEqual(totals, [160, 180, 160, 160]);
    // Object documentation can inform SQL but cannot attest an asset read.
    // Reject even a plausible ref containing a real source ID, then retry without it.
    const analysis = f.makeAnalysis('object-claim', undefined, sources, { [connectionId]: 'main' }, false, undefined, finance.id);
    const query = { connectionId, database: 'main', sql: 'SELECT ' + net + ' AS id FROM orders', workspaceMode: 'none' };
    const execute = t.mock.method(queryReadOnlyExecuteAction, 'handler', async (_ctx: unknown, input: Parameters<typeof queryReadOnlyExecuteAction.handler>[1]) => ({
        ...successfulIdQuery(input),
        results: [[rows.prepare(input.sql).get()]],
    }));
    const claim = { ref: 'dory://knowledge/' + finance.id + '/sources/' + initialFinance.sourceId, sourceVersion: initialFinance.revision, reason: 'Metric definition' };
    await assert.rejects(
        async () => analysis.tools.sqlRunner!.execute!({ ...query, usedKnowledgeRefs: [claim] }, call('object-unread')),
        /TOOL_INPUT_INVALID: usedKnowledgeRefs.*knowledgeNotUsedReason/,
    );
    assert.equal(execute.mock.callCount(), 0);
    analysis.prepareRetry('object-unread');
    const retry = await analysis.tools.sqlRunner!.execute!({ ...query, usedKnowledgeRefs: [], knowledgeNotUsedReason: 'No versioned asset applied' }, call('object-corrected'));
    assert.equal(execute.mock.callCount(), 1);
    assert.doesNotMatch(JSON.stringify(retry), /appliedKnowledge|dory:\/\/knowledge/);
    const revoked = createTurnMemory(
        f.db,
        { ...scope, question, modelIds: [ops.id], references: [target], includePersonal: true, includeTeam: true, allowedConnectionIds: [] },
        'zh',
    );
    assert.deepEqual(await revoked.definitions(connectionId), []);
    assert.equal(revoked.instruction(), '');
});

test('confirmed table memory reaches a fresh Work before SQL and distinguishes stories from snapshots', async t => {
    const { default: Sqlite } = await import('better-sqlite3');
    const { createTurnMemory } = await import('@/lib/server/knowledge-memory/turn');
    const { relationCatalog } = await import('@/lib/server/knowledge-memory/targets');
    t.mock.method(relationCatalog, 'load', async () => ({ tables: [{ name: 'rankings' }], views: [] }));
    const { detectSqlCorrection, suggestSqlCorrection } = await import('@/lib/server/knowledge-memory/sql-correction');
    const f = await fixture();
    t.after(f.close);
    const rows = new Sqlite(':memory:');
    t.after(() => {
        rows.close();
    });
    rows.exec('CREATE TABLE rankings (story_id INTEGER); INSERT INTO rankings VALUES (10), (20), (10), (30)');
    const connectionId = 'news',
        database = 'hacker_news';
    const connection = { id: connectionId, organizationId: scope.organizationId, name: 'News', type: 'sqlite', engine: 'sqlite' };
    await f.database.insert(schema.connections).values(connection);
    Object.defineProperty(f.db, 'connections', { value: { getById: async () => ({ connection }) } });
    const base = await f.db.knowledge.createModel({ ...scope, name: 'News', connectionIds: [connectionId] });
    // Suppress the unrelated background catalog refresh for this isolated, in-memory source.
    await f.database.update(schema.knowledgeModelSources).set({ schemaCheckedAt: new Date() });
    const target = { connectionId, database, table: 'rankings', schema: null };
    const owner = { ...scope, knowledgeModelId: base.id, target };
    const turnScope = {
        ...scope,
        includeTeam: true,
        includePersonal: true,
        allowedConnectionIds: [connectionId],
        modelIds: [base.id],
        question: 'Count independent stories and snapshot rows.',
    };
    const initial = 'SELECT count(*) AS id FROM rankings';
    const revised = 'SELECT count(DISTINCT story_id) AS id FROM rankings';
    const correction = await detectSqlCorrection({ connectionId, database, dialect: 'sqlite' }, initial, revised);
    assert.ok(correction);
    const selection = { connectionIds: [connectionId], knowledgeMode: 'manual' as const, knowledgeModelId: base.id };
    const suggestion = await suggestSqlCorrection(f.db, scope, correction, 'en', selection);
    assert.equal(suggestion?.knowledgeModelId, base.id);
    assert.deepEqual(suggestion?.target, target);
    assert.match(suggestion!.text, /story_id/);
    assert.equal(await suggestSqlCorrection(f.db, scope, correction, 'en', selection), null);
    const readFresh = async () => {
        const turn = createTurnMemory(f.db, { ...turnScope, references: [target] }, 'en');
        await turn.definitions(connectionId);
        return turn.instruction();
    };
    assert.equal(await readFresh(), '', 'a suggestion alone has no effect');
    const saved = await f.db.knowledge.objects.saveMemory({ ...owner, text: suggestion!.text, origin: 'sql', requestId: randomUUID(), expectedRevision: null });
    assert.match(await readFresh(), /story_id/);
    const turn = createTurnMemory(f.db, turnScope, 'en');
    const requestId = 'news-count';
    const analysis = f.makeAnalysis(requestId, undefined, [connectionId], { [connectionId]: database }, false, turn.inspect);
    const executed: string[] = [],
        values: number[] = [];
    t.mock.method(queryReadOnlyExecuteAction, 'handler', async (_ctx: unknown, input: Parameters<typeof queryReadOnlyExecuteAction.handler>[1]) => {
        executed.push(input.sql);
        const result = rows.prepare(input.sql).get() as { id: number };
        values.push(result.id);
        return { ...successfulIdQuery(input), results: [[result]] };
    });
    let step = 0;
    const model = new MockLanguageModelV4({
        doGenerate: async options => {
            const index = step++;
            assert.ok(index <= 3);
            const prompt = JSON.stringify(options.prompt);
            if (index === 0) assert.doesNotMatch(prompt, /story_id/);
            if (index === 1) {
                assert.deepEqual(executed, [], 'the proposed SQL must wait for a model step');
                assert.match(prompt, /story_id/);
                assert.match(prompt, /rankings/);
            }
            if (index === 3) return { content: [{ type: 'text', text: values.join('/') }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
            const input = { connectionId, database, sql: index === 1 ? revised : initial, workspaceMode: 'none' };
            return {
                content: [{ type: 'tool-call', toolCallId: 'sql-' + index, toolName: 'sqlRunner', input: JSON.stringify(input) }],
                finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                usage,
                warnings: [],
            };
        },
    });
    const agent = buildDoryChatAgent({
        model,
        requestId,
        tools: analysis.tools,
        instructions: 'Query news.',
        context: {},
        recordUsage: async () => {},
        memory: () => ({ instruction: turn.instruction(), blocked: turn.blocked }),
    });
    const result = await agent.generate({ prompt: turnScope.question });
    assert.equal(result.text, '3/4');
    assert.deepEqual(executed, [revised, initial]);
    assert.ok(turn.references[0]?.excerpt.includes('story_id'));
    assert.ok(!JSON.stringify(result.steps.flatMap(step => step.toolResults)).includes(suggestion!.text));
    await f.db.knowledge.objects.deleteMemory({ ...owner, id: saved.id, expectedRevision: saved.revision });
    assert.equal(await readFresh(), '');
});

async function boundMcp(t: TestContext, db: DBService, agentTurn: { workId: string; requestId: string }, workWrite?: import('@/lib/actions/server/types').WorkWriteTurn) {
    // Headless MCP defers AI naming. Never resolve an external provider in this fixture.
    t.mock.method(db.sqlNaming, 'claim', async () => false);
    const { createDoryMcpServer } = await import('@dory/server-core/mcp');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const access = { source: 'local' as const, ...scope, organization: { id: 'org' }, isMember: true, role: 'owner' as const, permissions: getOrganizationPermissionMap('owner') };
    const server = createDoryMcpServer({
        db,
        locale: 'en',
        requestOrigin: 'https://dory.test',
        agentTurn,
        workWrite,
        auth: { ...scope, tokenId: 'test', scopes: ['read', 'write'], access },
    });
    const client = new Client({ name: 'test', version: '1' });
    const [front, back] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(back), client.connect(front)]);
    t.after(async () => {
        await client.close();
        await server.close();
    });
    return async (name: string, input: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: input });
        const text = (result.content as { text: string }[])[0]!.text;
        assert.ok(!result.isError, text);
        return (result.structuredContent ?? JSON.parse(text)) as Record<string, unknown>;
    };
}

test('bound MCP, SDK schema and SQL share one database selection and preserve explicit workspace instructions', async t => {
    const f = await fixture(true, 'sales');
    t.after(f.close);
    const databases: unknown[] = [];
    t.mock.method(queryReadOnlyExecuteAction, 'handler', async (_ctx: unknown, input: Parameters<typeof queryReadOnlyExecuteAction.handler>[1]) => {
        databases.push(input.database);
        return successfulIdQuery(input);
    });
    t.mock.method(schemaListTablesAction, 'handler', async (_ctx: unknown, input: { database: string }) => {
        databases.push(input.database);
        return { tables: [] };
    });
    t.mock.method(schemaGetGraphAction, 'handler', async (_ctx: unknown, input: { database: string }) => {
        databases.push(input.database);
        return { tables: [], edges: [] };
    });
    const requestId = 'shared';
    const sdk = f.makeAnalysis(requestId);
    const initial = (await sdk.tools.sqlRunner.execute!({ sql: 'SELECT 1' }, call('initial'))) as { tabId: string; work: { workId: string } };
    const { workId } = initial.work;
    const mcp = await boundMcp(t, f.db, { workId, requestId });
    const targetTabId = initial.tabId;
    assert.ok(targetTabId);
    const tabs = () => f.db.tabState.loadAllTab('user', 'connection', workId);
    const before = await tabs();
    const query = { connectionId: 'connection', sql: 'SELECT 2', targetTabId };
    const none = await mcp('dory_run_readonly_sql', { ...query, workspaceMode: 'none' });
    assert.deepEqual(none.workspaceAction, { mode: 'none', status: 'skipped' });
    assert.deepEqual(await tabs(), before);
    assert.ok((none.artifacts as unknown[]).length);
    assert.equal(none.previewSetIndex, 0);
    assert.deepEqual(none.resultSetIds, [{ sessionId: none.sessionId, setIndex: 0 }]);
    const next = await mcp('dory_run_readonly_sql', { ...query, database: 'analytics' });
    assert.notEqual(next.tabId, targetTabId);
    assert.equal((await tabs()).length, 2);
    const explicit = await mcp('dory_run_readonly_sql', { ...query, workspaceMode: 'replace_tab' });
    assert.equal(explicit.tabId, targetTabId);
    assert.match(JSON.stringify(await f.db.tabState.loadTabStateById(targetTabId, 'user', 'connection')), /SELECT 2/);
    await assert.rejects(async () => sdk.tools.sqlRunner.execute!({ sql: 'SELECT 3', workspaceMode: 'replace_tab' }, call('missing-tab')), /targetTabId/);
    await sdk.tools.exploreSchema.execute!({ operation: 'list_tables' }, call('sdk-schema'));
    await mcp('dory_explore_schema', { connectionId: 'connection', operation: 'list_tables' });
    await sdk.tools.getSchemaGraph.execute!({}, call('sdk-graph'));
    await mcp('dory_get_schema_graph', { connectionId: 'connection' });
    assert.deepEqual(databases, ['sales', 'sales', 'analytics', 'sales', 'sales', 'sales', 'sales', 'sales']);
});

test('unqualified SQL reads the selected MySQL database in both SDK and bound MCP', { skip: !process.env.DORY_TEST_CHAT_MYSQL_URL }, async t => {
    const url = new URL(process.env.DORY_TEST_CHAT_MYSQL_URL!);
    assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname));
    const { registerDatabaseDrivers } = await import('@dory/drivers/database/register');
    const { getDriver } = await import('@dory/drivers/core');
    registerDatabaseDrivers();
    const Driver = await getDriver('mysql');
    assert.ok(Driver);
    const driver = new Driver({ type: 'mysql', id: 'connection', host: url.hostname, port: url.port, username: url.username, password: decodeURIComponent(url.password) });
    await driver.init();
    t.after(() => driver.close());
    const suffix = randomUUID().replaceAll('-', '');
    const first = 'chat_a_' + suffix;
    const second = 'chat_b_' + suffix;
    const created: string[] = [];
    try {
        for (const [database, value] of [
            [first, 111],
            [second, 222],
        ] as const) {
            await driver.query('CREATE DATABASE ' + database);
            created.push(database);
            await driver.query('CREATE TABLE ' + database + '.REVINFO (id INTEGER)');
            await driver.query('INSERT INTO ' + database + '.REVINFO VALUES (' + value + ')');
        }
        const sql = 'SELECT id FROM REVINFO';
        await assert.rejects(driver.queryWithContext(sql, {}), /No database selected/);
        const f = await fixture(true, first);
        t.after(f.close);
        // Inject only the isolated driver in place of the global connection pool.
        t.mock.method(queryReadOnlyExecuteAction, 'handler', async (_ctx: unknown, input: Parameters<typeof queryReadOnlyExecuteAction.handler>[1]) => {
            const result = await driver.queryWithContext<{ id: number }>(input.sql, { database: input.database ?? undefined });
            return { ...successfulIdQuery(input), results: [result.rows] };
        });
        const requestId = 'mysql';
        const sdk = f.makeAnalysis(requestId);
        const run = (database?: string) =>
            sdk.tools.sqlRunner.execute!({ sql, database, workspaceMode: 'none' }, call(randomUUID())) as Promise<{ result: unknown; work: { workId: string } }>;
        const selected = await run();
        assert.deepEqual(selected.result, [{ id: 111 }]);
        assert.deepEqual((await run(second)).result, [{ id: 222 }]);
        const mcp = await boundMcp(t, f.db, { workId: selected.work.workId, requestId });
        const query = { connectionId: 'connection', sql, workspaceMode: 'none' };
        assert.deepEqual((await mcp('dory_run_readonly_sql', query)).result, [{ id: 111 }]);
        assert.deepEqual((await mcp('dory_run_readonly_sql', { ...query, database: second })).result, [{ id: 222 }]);
    } finally {
        for (const database of created) await driver.query('DROP DATABASE ' + database);
    }
});

test('SDK and bound MCP require an explicit decision on each applicable query and correlate corrected knowledge calls', async t => {
    const f = await fixture(true);
    t.after(f.close);
    const { summarizeChatCompletion } = await import('@/lib/ai/chat-response-state');
    const connectionId = 'connection';
    await f.database.insert(schema.connections).values({ id: connectionId, organizationId: scope.organizationId, name: 'Orders', type: 'sqlite', engine: 'sqlite' });
    const base = await f.db.knowledge.createModel({ ...scope, name: 'Metrics', connectionIds: [connectionId] });
    const source = await f.db.knowledge.createKnowledgeSource({
        ...scope,
        knowledgeModelId: base.id,
        connectionId,
        fileName: 'Orders.md',
        contentText: 'Count distinct buyers.',
        createdBy: scope.userId,
    });
    const ref = 'dory://knowledge/' + base.id + '/sources/' + source.id;
    const requestId = 'knowledge-correction';
    const analysis = f.makeAnalysis(requestId, undefined, [connectionId], { [connectionId]: 'main' }, false, undefined, base.id);
    const read = await analysis.readInitialKnowledge(ref);
    assert.equal(read.state, 'output-available', JSON.stringify(read));
    const executed: string[] = [];
    t.mock.method(queryReadOnlyExecuteAction, 'handler', async (_ctx: unknown, input: Parameters<typeof queryReadOnlyExecuteAction.handler>[1]) => {
        executed.push(input.sql);
        return successfulIdQuery(input);
    });
    const decision = { usedKnowledgeRefs: [], knowledgeNotUsedReason: 'Connection check only.' };
    let step = 0;
    const model = new MockLanguageModelV4({
        doGenerate: async options => {
            const index = step++;
            if (index === 2) return { content: [{ type: 'text', text: '42' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
            assert.ok(index < 2);
            if (index === 1) {
                assert.equal(executed.length, 0);
                assert.equal(options.toolChoice?.type, 'required');
                assert.match(JSON.stringify(options.prompt.at(-1)), /KNOWLEDGE_USAGE_REQUIRED/);
            }
            const input = { connectionId, sql: 'SELECT 42', workspaceMode: 'none', ...(index === 1 ? decision : {}) };
            return {
                content: [{ type: 'tool-call', toolCallId: 'sql-' + index, toolName: 'sqlRunner', input: JSON.stringify(input) }],
                finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                usage,
                warnings: [],
            };
        },
    });
    const agent = buildDoryChatAgent({
        model,
        requestId,
        tools: analysis.tools,
        instructions: 'Check the connection.',
        context: {},
        recordUsage: async () => {},
        checkpoint: { inspect: analysis.inspectCheckpoint, invalid: analysis.invalidProgress, prepareRetry: analysis.prepareRetry },
    });
    assert.equal((await agent.generate({ prompt: 'Check connection' })).text, '42');
    const afterSdk = await analysis.inspectCheckpoint();
    assert.equal(afterSdk?.recoveryActions, 1);
    const completion = () => summarizeChatCompletion({ message: { id: 'answer', role: 'assistant', parts: [] }, actions: afterSdk?.actions ?? [], aborted: false });
    assert.equal(completion().status, 'completed');
    const { workId } = await f.start(requestId, [connectionId], { [connectionId]: 'main' }, base.id);
    const mcp = await boundMcp(t, f.db, { workId, requestId });
    const query = { connectionId, workspaceMode: 'none', sql: 'SELECT 43' };
    const [one, two] = await Promise.all([
        mcp('dory_run_readonly_sql', query),
        mcp('dory_run_readonly_sql', { ...query, sql: 'SELECT 44', usedKnowledgeRefs: [], knowledgeNotUsedReason: '   ' }),
    ]);
    for (const result of [one, two]) {
        assert.equal(result.code, 'KNOWLEDGE_USAGE_REQUIRED');
        assert.equal(result.ok, false);
        assert.ok(result.activityEventId);
    }
    assert.deepEqual(executed, ['SELECT 42']);
    await mcp('dory_run_readonly_sql', { ...query, ...decision, retryOf: one.activityEventId });
    await mcp('dory_run_readonly_sql', {
        ...query,
        sql: 'SELECT 44',
        usedKnowledgeRefs: [{ ref, sourceVersion: 1, reason: 'Count unique buyers.' }],
        retryOf: two.activityEventId,
    });
    assert.deepEqual(executed, ['SELECT 42', 'SELECT 43', 'SELECT 44']);
    const final = await analysis.inspectCheckpoint();
    assert.equal(final?.recoveryActions, 3);
    assert.equal(summarizeChatCompletion({ message: { id: 'final', role: 'assistant', parts: [] }, actions: final?.actions ?? [], aborted: false }).status, 'completed');
});

test('bound MCP plugin and database writes share the SDK reservation before entering any submitter', async t => {
    const f = await fixture(true);
    t.after(f.close);
    const { runChatStageAction, chatCheckpoints } = await import('@/lib/server/chat-checkpoints');
    const { NextRequest } = await import('next/server');
    const requestId = 'concurrent-writes';
    const { workId } = await f.start(requestId);
    const owner = { db: f.db, ...scope, requestId, workId };
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let submissions = 0;
    const submit = async () => {
        submissions++;
        started.resolve();
        await release.promise;
        return { status: 'pending', id: 'receipt' };
    };
    const mcp = await boundMcp(
        t,
        f.db,
        { workId, requestId },
        {
            grant: { mode: 'ask', revision: 'rev', req: new NextRequest('https://dory.test') },
            plugin: { description: 'Plugin write', execute: submit },
            database: { description: 'Database import', importOnly: true, execute: submit },
        },
    );
    const input = { connectionId: 'app_notes', method: 'insert', args: '{"table":"notes","values":{"id":1}}' };
    const first = mcp('dory_plugin_write', input);
    await Promise.race([started.promise, first]);
    const blocked = await runChatStageAction({ ...owner, toolName: 'workWrite', toolCallId: 'sdk-submit' }, submit);
    assert.equal((blocked as { control: string }).control, 'answer_required');
    release.resolve();
    assert.equal((await first).status, 'pending');
    const duplicate = await mcp('dory_plugin_write', input);
    assert.equal(duplicate.status, 'duplicate');
    assert.equal(duplicate.id, 'receipt');
    assert.equal(duplicate.originalStatus, 'pending');
    assert.equal((await mcp('dory_work_write', { table: 'orders', count: 10 })).control, 'answer_required');
    assert.equal(submissions, 1);
    const checkpoint = await chatCheckpoints(f.db, owner).inspect();
    assert.equal(checkpoint?.actions.length, 1);
    assert.equal(checkpoint?.actions[0]?.writeOutcome, 'pending');
});

test('MCP preflight repair uses the failed event, then an unknown submission cannot be replayed', async t => {
    const f = await fixture(true);
    t.after(f.close);
    const { chatCheckpoints } = await import('@/lib/server/chat-checkpoints');
    const { NextRequest } = await import('next/server');
    const requestId = 'repair-write';
    const { workId } = await f.start(requestId);
    let attempts = 0;
    const mcp = await boundMcp(
        t,
        f.db,
        { workId, requestId },
        {
            grant: { mode: 'ask', revision: 'rev', req: new NextRequest('https://dory.test') },
            plugin: { description: 'Plugin write', execute: async () => (++attempts === 1 ? { status: 'denied', retryable: true } : { status: 'unknown', id: 'batch' }) },
        },
    );
    const input = { connectionId: 'app_notes', method: 'insert', args: '{"table":"notes","values":[{"id":1}]}' };
    const denied = await mcp('dory_plugin_write', input);
    assert.equal(denied.status, 'denied');
    const corrected = { ...input, args: '{"table":"notes","values":{"id":1}}', retryOf: denied.activityEventId };
    assert.equal((await mcp('dory_plugin_write', corrected)).status, 'unknown');
    assert.equal((await mcp('dory_plugin_write', corrected)).originalStatus, 'unknown');
    assert.equal(attempts, 2);
    const state = await chatCheckpoints(f.db, { ...scope, workId, requestId }).inspect();
    assert.equal(state?.recoveryActions, 1);
    assert.equal(state?.actions[1]?.retryOf, denied.activityEventId);
    assert.equal(state?.actions[1]?.writeOutcome, 'unknown');
});

test('connection-bound chat uses the selected database for unqualified SQL unless the tool specifies another database', async t => {
    const f = await fixture(true, 'sales');
    t.after(f.close);
    const executed: Array<string | null | undefined> = [];
    t.mock.method(queryReadOnlyExecuteAction, 'handler', async (_ctx: unknown, input: Parameters<typeof queryReadOnlyExecuteAction.handler>[1]) => {
        assert.equal(input.connectionId, 'connection');
        executed.push(input.database);
        return successfulIdQuery(input);
    });
    const execute = f.makeAnalysis('bound').tools.sqlRunner.execute!;
    await execute({ sql: 'SELECT id FROM REVINFO' }, call('omitted'));
    await execute({ sql: 'SELECT id FROM REVINFO LIMIT 1', database: null }, call('null'));
    await execute({ sql: 'SELECT id FROM REVINFO LIMIT 2', database: '   ' }, call('blank'));
    await execute({ sql: 'SELECT id FROM REVINFO', database: 'analytics' }, call('explicit'));
    assert.deepEqual(executed, ['sales', 'sales', 'sales', 'analytics']);
});

test('OpenAI-compatible SQL recovery accepts a corrected database and suppresses text calls when unchanged retries stop', async t => {
    const { createOpenAICompatibleProvider } = await import('@/lib/ai/model/providers/openai-compatible');
    const { translate } = await import('@dory/i18n/translate');
    const f = await fixture(true);
    t.after(f.close);
    const sql = 'SELECT id FROM REVINFO';
    const databases: Array<string | undefined | null> = [];
    t.mock.method(queryReadOnlyExecuteAction, 'handler', async (_ctx: unknown, input: Parameters<typeof queryReadOnlyExecuteAction.handler>[1]) => {
        databases.push(input.database);
        if (!input.database) throw Object.assign(new Error('No database selected'), { code: 'ER_NO_DB_ERROR' });
        return successfulIdQuery(input);
    });
    for (const scenario of ['corrected', 'unchanged']) {
        await t.test(scenario, async t => {
            const corrected = scenario === 'corrected';
            const analysis = f.makeAnalysis(scenario);
            let requests = 0;
            const prefix = 'The query failed. Check x < 10 and <table>.';
            t.mock.method(globalThis, 'fetch', (_url: unknown, init: RequestInit) => {
                const body = JSON.parse(String(init.body));
                const step = requests++;
                assert.ok(step <= 2);
                if (step === 1) {
                    assert.equal(body.tool_choice, 'required');
                    assert.match(body.messages[0].content, /DATABASE_REQUIRED/);
                    assert.match(body.messages.at(-1).content, /No database selected/);
                    assert.ok(body.tools.some((item: { function: { name: string } }) => item.function.name === 'sqlRunner'));
                }
                if (step === 2 && !corrected) {
                    assert.equal(body.tools, undefined);
                    assert.match(body.messages[0].content, /No more tools or automatic retries/);
                    const final = JSON.parse(body.messages.at(-1).content);
                    assert.equal(final.control, 'answer_required');
                    assert.match(final.reason, /blocked before execution/);
                    assert.equal(final.actions[0].failure.code, 'DATABASE_REQUIRED');
                    assert.equal(final.actions[0].failure.retryable, false);
                    assert.match(final.actions[0].failure.recovery, /retries have stopped/);
                }
                const args = JSON.stringify({ sql, ...(step && corrected ? { database: 'sales' } : {}) });
                const deltas =
                    step < 2
                        ? [{ tool_calls: [{ index: 0, id: 'call-' + step, type: 'function', function: { name: 'sqlRunner', arguments: args } }] }]
                        : (corrected ? ['ID 42'] : [...prefix, ...'<tool_call>', '<function=sqlRunner>', '<parameter=sql>SELECT hidden FROM private']).map(content => ({
                              content,
                          }));
                const chunks = deltas.map((delta, i) => ({ choices: [{ index: 0, delta, finish_reason: i === deltas.length - 1 ? (step < 2 ? 'tool_calls' : 'stop') : null }] }));
                return new Response(chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n', {
                    headers: { 'content-type': 'text/event-stream' },
                });
            });
            const agent = buildDoryChatAgent({
                model: createOpenAICompatibleProvider({ apiKey: 'test', baseURL: 'https://example.test/v1' }).chatModel('test'),
                locale: 'zh',
                tools: analysis.tools,
                checkpoint: { inspect: analysis.inspectCheckpoint, invalid: analysis.invalidProgress, prepareRetry: analysis.prepareRetry },
                instructions: 'Query the selected database.',
                requestId: scenario,
                context: {},
                recordUsage: async () => {},
            });
            let saved = '';
            const stream = await createAgentUIStream({
                agent,
                uiMessages: [{ id: 'question', role: 'user', parts: [{ type: 'text', text: 'Show IDs' }] }],
                onEnd: event => {
                    saved = getChatResponseText(event.responseMessage.parts);
                },
            });
            let live = '';
            for await (const part of stream) {
                if (part.type === 'error') assert.fail(part.errorText);
                if (part.type === 'text-delta') live += part.delta;
            }
            assert.equal(requests, 3);
            assert.equal(live, corrected ? 'ID 42' : prefix + '\n\n' + translate('zh', 'Api.Chat.Errors.TextToolCall'));
            assert.equal(saved, live);
            const checkpoint = await analysis.inspectCheckpoint();
            if (corrected) {
                assert.equal(checkpoint?.actions[0]?.toolCallId, 'call-0');
                assert.equal(checkpoint?.actions[1]?.retryOf, checkpoint?.actions[0]?.id);
                assert.equal(checkpoint?.recoveryActions, 1);
            } else {
                assert.equal(checkpoint?.actions[0]?.failure?.retryable, true);
                assert.match(checkpoint?.actions[0]?.failure?.recovery ?? '', /Retry the read-only query/);
            }
        });
    }
    assert.deepEqual(databases, [undefined, 'sales', undefined]);
});

test('global analysis queries two selected sources, retains per-source evidence and rejects out-of-scope SQL', async t => {
    // A connection-bound default must not resolve ambiguous databases in an explicit analysis scope.
    const f = await fixture(false, 'sales');
    const executed: Array<{ connectionId: string; database: string | null | undefined }> = [];
    const selectedDatabases = { connection: ['sales', 'analytics'], second: 'advertising' };
    const databases = ['advertising', 'sales', 'analytics', 'private'].map(value => ({ value, label: value }));
    t.mock.method(schemaListDatabasesAction, 'handler', async () => ({ databases }));
    const graphs: Array<{ connectionId?: string; database: string }> = [];
    t.mock.method(schemaGetGraphAction, 'handler', async (_ctx: unknown, input: { connectionId?: string; database: string }) => {
        graphs.push(input);
        return { tables: [], relations: [] };
    });
    const explored: Array<{ connectionId?: string; database?: string }> = [];
    t.mock.method(schemaListTablesAction, 'handler', async (_ctx: unknown, input: { connectionId?: string; database?: string }) => {
        explored.push(input);
        return { tables: [] };
    });
    t.mock.method(
        queryReadOnlyExecuteAction,
        'handler',
        async (_ctx: Parameters<typeof queryReadOnlyExecuteAction.handler>[0], input: Parameters<typeof queryReadOnlyExecuteAction.handler>[1]) => {
            assert.ok(input.connectionId);
            executed.push({ connectionId: input.connectionId, database: input.database });
            const sessionId = `multi-${executed.length}`;
            return {
                session: { sessionId, userId: scope.userId, connectionId: input.connectionId, sqlText: input.sql, status: 'success', source: 'ai', durationMs: 1 },
                queryResultSets: [{ sessionId, setIndex: 0, sqlText: input.sql, columns: [{ name: 'total', type: 'numeric' }], rowCount: 1, status: 'success' }],
                results: [[{ total: 42 }]],
                meta: {},
            };
        },
    );
    try {
        await f.start('old-single');
        const work = await f.start('multi', ['connection', 'second'], selectedDatabases);
        assert.equal(work.connectionId, null);
        const analysis = f.makeAnalysis('multi', undefined, ['connection', 'second'], selectedDatabases);
        const listInput = { operation: 'list_databases', connectionId: 'connection' };
        const listed = await analysis.tools.exploreSchema.execute!(listInput, call('list-allowed'));
        assert.deepEqual((listed as { databases: unknown[] }).databases, databases.slice(1, 3));
        const execute = analysis.tools.sqlRunner.execute!;
        await assert.rejects(async () => execute({ connectionId: 'connection', sql: 'select 42 as total' }, call('missing-db')), /explicit database/);
        await execute({ connectionId: 'connection', database: 'sales', sql: 'select 42 as total' }, call('one'));
        await execute({ connectionId: 'second', sql: 'select 42 as total', database: 'advertising' }, call('two'));
        assert.deepEqual(executed, [
            { connectionId: 'connection', database: 'sales' },
            { connectionId: 'second', database: 'advertising' },
        ]);
        await assert.rejects(async () => execute({ connectionId: 'second', sql: 'select 42', database: 'sales' }, call('wrong-db')), /does not match/);
        await analysis.tools.exploreSchema.execute!({ operation: 'list_tables', connectionId: 'connection', database: 'analytics' }, call('schema-one'));
        await analysis.tools.exploreSchema.execute!({ operation: 'list_tables', connectionId: 'second' }, call('schema-two'));
        assert.deepEqual(
            explored.map(item => [item.connectionId, item.database]),
            [
                ['connection', 'analytics'],
                ['second', 'advertising'],
            ],
        );
        await assert.rejects(
            async () => analysis.tools.exploreSchema.execute!({ operation: 'list_tables', connectionId: 'second', database: 'sales' }, call('schema-wrong')),
            /does not match/,
        );
        await analysis.tools.getSchemaGraph.execute!({ connectionId: 'second' }, call('graph'));
        assert.deepEqual(
            graphs.map(item => [item.connectionId, item.database]),
            [['second', 'advertising']],
        );
        // External/bridge tools recover the same scope from the persisted Run.
        const bridgeSql = getAgentExecutionTools().find(tool => tool.name === 'dory_run_readonly_sql')!;
        const bridgeContext = {
            ...scope,
            locale: 'en' as const,
            runtime: 'desktop' as const,
            currentConnectionId: null,
            actor: { type: 'agent' as const, id: 'user', scopes: ['connections:read', 'query:read', 'tabs:read', 'tabs:write', 'schema:read'] },
            access: {
                source: 'local' as const,
                userId: 'user',
                organization: { id: 'org' },
                organizationId: 'org',
                isMember: true,
                role: 'owner' as const,
                permissions: getOrganizationPermissionMap('owner'),
            },
            services: { db: f.db, requestOrigin: 'https://dory.test' },
        };
        const bridgeList = getAgentExecutionTools().find(tool => tool.name === 'dory_explore_schema')!;
        const bridgeDatabases = await bridgeList.execute(bridgeContext, { ...listInput, workId: work.workId, requestId: 'multi' });
        assert.deepEqual((bridgeDatabases as { databases: unknown[] }).databases, databases.slice(1, 3));
        await bridgeSql.execute(bridgeContext, { workId: work.workId, requestId: 'multi', connectionId: 'second', sql: 'select 42 as total' });
        assert.deepEqual(executed.at(-1), { connectionId: 'second', database: 'advertising' });
        await assert.rejects(
            bridgeSql.execute(bridgeContext, { workId: work.workId, requestId: 'multi', connectionId: 'second', sql: 'select 42', database: 'sales' }),
            /does not match/,
        );
        const bridgeGraph = getAgentExecutionTools().find(tool => tool.name === 'dory_get_schema_graph')!;
        const graphInput = { workId: work.workId, requestId: 'multi', connectionId: 'connection', database: 'analytics' };
        assert.ok(bridgeGraph.inputSchema.safeParse(graphInput).success);
        await bridgeGraph.execute(bridgeContext, graphInput);
        assert.equal(graphs.at(-1)?.database, 'analytics');
        const persisted = await f.works.getById({ ...scope, workId: work.workId });
        assert.deepEqual(persisted?.metadata?.analysisScope, { connectionIds: ['connection', 'second'], databasesByConnection: selectedDatabases });
        await f.chat.updateSession({ ...scope, sessionId: 'chat', patch: { metadata: { analysisScope: persisted?.metadata?.analysisScope } } });
        assert.deepEqual((await f.chat.readSession({ ...scope, sessionId: 'chat' }))?.metadata?.analysisScope, persisted?.metadata?.analysisScope);
        await assert.rejects(async () => execute({ connectionId: 'other', sql: 'select 42' }, call('denied')), /outside the selected/);
        await assert.rejects(async () => execute({ sql: 'select 42' }, call('missing')), /explicit connectionId/);
        const snapshot = await f.works.getSnapshot({ ...scope, workId: work.workId });
        assert.ok(snapshot);
        const artifacts = await f.database.select().from(schema.artifacts);
        assert.deepEqual(new Set(artifacts.map(item => item.connectionId)), new Set(['connection', 'second']));
        assert.equal((await f.works.getById({ ...scope, workId: work.workId }))?.connectionId, null);
        const narrowed = await f.start('narrowed', ['second']);
        assert.deepEqual(narrowed.metadata?.analysisScope, { connectionIds: ['second'] });
        const automaticDatabase = f.makeAnalysis('narrowed', undefined, ['second']);
        await assert.rejects(async () => automaticDatabase.tools.sqlRunner.execute!({ connectionId: 'second', sql: 'select 42' }, call('auto-missing-db')), /explicit database/);
        await automaticDatabase.tools.sqlRunner.execute!({ connectionId: 'second', database: 'advertising', sql: 'select 42' }, call('auto-db'));
        await assert.rejects(bridgeSql.execute(bridgeContext, { workId: narrowed.workId, requestId: 'narrowed', connectionId: 'second', sql: 'select 42' }), /explicit database/);
        await bridgeSql.execute(bridgeContext, { workId: narrowed.workId, requestId: 'narrowed', connectionId: 'second', database: 'advertising', sql: 'select 42' });
        assert.deepEqual(executed.at(-1), { connectionId: 'second', database: 'advertising' });
        await assert.rejects(
            bridgeSql.execute(bridgeContext, { workId: narrowed.workId, requestId: 'narrowed', connectionId: 'connection', database: 'sales', sql: 'select 42' }),
            /outside the selected/,
        );
        await assert.rejects(f.works.resolveExisting({ ...scope, workId: work.workId, connectionId: 'connection' }), /outside the selected/);
    } finally {
        await f.close();
    }
});

test('a failed summary is attempted once across SDK and MCP, including validation and concurrent calls', async () => {
    const f = await fixture();
    try {
        const work = await f.start('once');
        const analysis = f.makeAnalysis('once');
        const invalid = {
            status: 'completed',
            finalAnswer: 'Available analysis',
            findings: [{ title: 'Invalid evidence', evidenceArtifactIds: ['missing'] }],
            steps: ['Read data'],
        };
        const results = await Promise.allSettled([analysis.tools.finishAnalysis.execute!(invalid, call('a')), analysis.tools.finishAnalysis.execute!(invalid, call('b'))]);
        assert.ok(results.every(result => result.status === 'rejected'));
        await assert.rejects(analysis.tools.finishAnalysis.execute!({ ...invalid, findings: [] }, call('new-id')) as Promise<unknown>, /already attempted/);
        const events = await f.works.listEvents({ ...scope, workId: work.workId });
        assert.equal(events.filter(event => event.toolName === 'dory_finish_work').length, 1);
        assert.equal((await f.works.listFindings({ ...scope, workId: work.workId })).length, 0);
        await f.works.finishChatTurn({ ...scope, workId: work.workId, requestId: 'once', outcome: 'completed' });
        assert.equal((await f.works.getById({ ...scope, workId: work.workId }))?.status, 'error');
        await f.start('next');
        const next = f.makeAnalysis('next');
        await next.tools.finishAnalysis.execute!({ ...invalid, findings: [{ title: 'Explicitly saved note' }] }, call('next'));
        await next.tools.finishAnalysis.execute!({ ...invalid, findings: [{ title: 'Must not duplicate' }] }, call('next-again'));
        assert.equal((await f.works.listFindings({ ...scope, workId: work.workId })).length, 1);
        await assert.rejects(analysis.tools.finishAnalysis.execute!(invalid, call('stale')) as Promise<unknown>, /no longer active/);
        await f.start('bad-input');
        const malformed = f.makeAnalysis('bad-input');
        await assert.rejects(malformed.tools.finishAnalysis.execute!({ ...invalid, findings: 'invalid' }, call('bad')) as Promise<unknown>);
        await assert.rejects(malformed.tools.finishAnalysis.execute!({ ...invalid, findings: [] }, call('corrected')) as Promise<unknown>, /already attempted/);
        await f.start('plain');
        await f.works.finishChatTurn({ ...scope, workId: work.workId, requestId: 'plain', outcome: 'completed' });
        assert.equal((await f.works.getById({ ...scope, workId: work.workId }))?.status, 'completed');
    } finally {
        await f.close();
    }
});

test('completed turn duration is saved on its answer and survives a subsequent turn', async () => {
    const f = await fixture();
    try {
        const work = await f.start('timed');
        await f.chat.appendMessage({
            ...scope,
            sessionId: 'chat',
            message: {
                id: 'timed-answer',
                ...scope,
                sessionId: 'chat',
                role: 'assistant',
                parts: [{ type: 'text', text: 'Analysis complete.' }],
                metadata: { requestId: 'timed', agentRunId: work.workId },
            },
        });
        await f.works.finishChatTurn({ ...scope, workId: work.workId, requestId: 'timed', outcome: 'completed' });
        const [answer] = await f.database.select().from(schema.chatMessages).where(eq(schema.chatMessages.id, 'timed-answer'));
        const duration = answer.metadata?.analysisDurationMs;
        assert.equal(typeof duration, 'number');
        assert.ok(Number(duration) >= 0);
        assert.equal(answer.metadata?.requestId, 'timed');
        await f.start('following');
        assert.equal(await f.works.finishChatTurn({ ...scope, workId: work.workId, requestId: 'timed', outcome: 'completed' }), null);
        const [restored] = await f.database.select().from(schema.chatMessages).where(eq(schema.chatMessages.id, 'timed-answer'));
        assert.equal(restored.metadata?.analysisDurationMs, duration);
        assert.deepEqual(restored.parts, answer.parts);
    } finally {
        await f.close();
    }
});

test('follow-up charts read real saved rows and reject unavailable or out-of-scope Artifacts', async () => {
    const f = await fixture(true);
    try {
        const source = await f.works.create({ ...scope, connectionId: 'connection', externalSessionId: 'chart-source' });
        const rows = [
            { month: '2026-01', revenue: 180000, orders: 400 },
            { month: '2026-02', revenue: 160000, orders: 350 },
        ];
        const [artifact] = await f.works.saveSqlSnapshot(source.workId, {
            session: {
                sessionId: 'chart-source-sql',
                userId: 'user',
                connectionId: 'connection',
                database: 'main',
                sqlText: 'SELECT month, revenue, orders FROM monthly',
                status: 'success',
            },
            queryResultSets: [
                {
                    sessionId: 'chart-source-sql',
                    setIndex: 0,
                    sqlText: 'SELECT month, revenue, orders FROM monthly',
                    // The Arrow transport serializes 64-bit integers as strings. Exercise numeric chart values explicitly.
                    columns: [
                        { name: 'month', type: 'text' },
                        { name: 'revenue', type: 'double' },
                        { name: 'orders', type: 'double' },
                    ],
                    rowCount: 2,
                    status: 'success',
                },
            ],
            results: [rows],
        });
        const analysis = f.makeAnalysis('chart-followup', undefined, ['connection'], { connection: 'main' });
        await analysis.tools.publishProgress.execute!({ text: '将读取上一次已保存的月度收入查询结果，并据此生成趋势图。', nextStage: 'output' }, call('chart-progress'));
        const input = { artifactId: artifact.artifactId, chartType: 'line', xKey: 'month', yKeys: [{ key: 'revenue' }, { key: 'orders' }] };
        const chart = (await analysis.tools.chartBuilder.execute!(input, call('saved-chart'))) as { data: unknown[]; source: { artifactId: string }; dataState: string };
        assert.equal(chart.dataState, 'ready');
        assert.deepEqual(chart.data, rows);
        assert.equal(chart.source.artifactId, artifact.artifactId);
        assert.equal((await analysis.inspectCheckpoint())?.actions[0].state, 'completed');

        await f.database.update(schema.resultSets).set({ dataAvailability: 'none' }).where(eq(schema.resultSets.id, artifact.resultSetId));
        await assert.rejects(analysis.tools.chartBuilder.execute!(input, call('expired-chart')) as Promise<unknown>, /no longer available/);
        assert.equal((await analysis.inspectCheckpoint())?.actions[1].state, 'failed');

        const other = f.makeAnalysis('chart-outside-scope', undefined, ['other']);
        await other.tools.publishProgress.execute!({ text: '检查保存的图表来源是否属于本轮选择的数据源。', nextStage: 'output' }, call('other-progress'));
        await assert.rejects(other.tools.chartBuilder.execute!(input, call('outside-chart')) as Promise<unknown>, /ACCESS_DENIED/);
    } finally {
        await f.close();
    }
});

test('external Artifact evidence is explicitly read, scoped, retained and revalidated in SDK and MCP saves', async () => {
    const f = await fixture();
    try {
        const source = await f.works.create({ ...scope, connectionId: 'connection', externalSessionId: 'source-query' });
        const [artifact] = await f.works.saveSqlSnapshot(source.workId, {
            session: { sessionId: 'source-sql', userId: 'user', connectionId: 'connection', database: 'main', sqlText: 'select 42 as orders', status: 'success' },
            queryResultSets: [
                { sessionId: 'source-sql', setIndex: 0, sqlText: 'select 42 as orders', columns: [{ name: 'orders', type: 'integer' }], rowCount: 1, status: 'success' },
            ],
            results: [[{ orders: 42 }]],
        });
        await f.database.update(schema.resultSets).set({ sourceDatabaseName: null }).where(eq(schema.resultSets.id, artifact.resultSetId));
        assert.equal((await f.db.artifacts.get({ ...scope, artifactId: artifact.artifactId })).resultSet?.sourceDatabaseName, 'main');
        const work = await f.start('unread', ['connection'], { connection: 'main' });
        const payload = {
            status: 'completed',
            finalAnswer: 'The saved query returned 42 orders.',
            findings: [{ title: '42 orders', evidenceArtifactIds: [artifact.artifactId] }],
            steps: ['Read saved query'],
        };
        await assert.rejects(
            f.makeAnalysis('unread', undefined, ['connection'], { connection: 'main' }).tools.finishAnalysis.execute!(payload, call('unread')) as Promise<unknown>,
            /explicitly read/,
        );
        await f.start('read', ['connection'], { connection: ['main', 'analytics'] });
        const analysis = f.makeAnalysis('read', undefined, ['connection'], { connection: ['main', 'analytics'] });
        const preview = (await analysis.tools.readArtifact.execute!({ artifactId: artifact.artifactId }, call('read'))) as {
            evidence: { sourceWorkId: string };
            preview: { rows: unknown[] };
        };
        assert.equal(preview.evidence.sourceWorkId, source.workId);
        assert.equal(Number((preview.preview.rows[0] as { orders: unknown }).orders), 42);
        await analysis.tools.finishAnalysis.execute!(payload, call('save'));
        const findings = await f.works.listFindings({ ...scope, workId: work.workId });
        assert.equal(findings[0].evidence[0].id, artifact.artifactId);
        assert.equal((await f.db.artifacts.get({ organizationId: scope.organizationId, artifactId: artifact.artifactId })).workId, source.workId);
        const ctx = {
            ...scope,
            locale: 'en' as const,
            runtime: 'desktop' as const,
            currentConnectionId: null,
            actor: { type: 'agent' as const, id: 'user', scopes: ['connections:read', 'query:read', 'schema:read', 'assets:read'] },
            access: { source: 'local' as const, ...scope, organization: { id: 'org' }, isMember: true, role: 'owner' as const, permissions: getOrganizationPermissionMap('owner') },
            services: { db: f.db, requestOrigin: 'https://dory.test' },
        };
        const read = getAgentExecutionTools().find(tool => tool.name === 'dory_artifacts')!;
        const finish = getAgentExecutionTools().find(tool => tool.name === 'dory_finish_work')!;
        await f.start('mcp', ['connection'], { connection: ['main', 'analytics'] });
        await read.execute(ctx, { artifactId: artifact.artifactId, workId: work.workId, requestId: 'mcp' });
        await finish.execute(ctx, { ...payload, workId: work.workId, requestId: 'mcp' });
        await finish.execute(ctx, { ...payload, workId: work.workId, requestId: 'mcp' });
        assert.equal((await f.works.listFindings({ ...scope, workId: work.workId })).length, 2);
        const summary = (await f.works.getById({ ...scope, workId: work.workId }))?.metadata?.agentRunSummary as {
            sections: Array<{ evidence: Record<string, { sourceWorkId: string }> }>;
        };
        assert.equal(summary.sections[0].evidence[artifact.artifactId].sourceWorkId, source.workId);
        assert.equal(summary.sections[1].evidence[artifact.artifactId].sourceWorkId, source.workId);
        await f.start('narrow-save', ['connection'], { connection: ['main', 'analytics'] });
        await read.execute(ctx, { artifactId: artifact.artifactId, workId: work.workId, requestId: 'narrow-save' });
        const beforeNarrow = await f.works.getById({ ...scope, workId: work.workId });
        await f.database
            .update(schema.works)
            .set({ metadata: { ...beforeNarrow!.metadata, analysisScope: { connectionIds: ['connection'], databasesByConnection: { connection: ['other-db', 'third-db'] } } } })
            .where(eq(schema.works.workId, work.workId));
        await assert.rejects(finish.execute(ctx, { ...payload, workId: work.workId, requestId: 'narrow-save' }), /outside the selected database/);
        await f.start('db-mismatch', ['connection'], { connection: ['other-db', 'third-db'] });
        await assert.rejects(read.execute(ctx, { artifactId: artifact.artifactId, workId: work.workId, requestId: 'db-mismatch' }), /selected database/);
        await f.start('source-mismatch', ['other']);
        // Web hides the artifact during lookup. The evidence layer also enforces the turn scope independently.
        const mismatch = { artifactId: artifact.artifactId, workId: work.workId, requestId: 'source-mismatch' };
        await assert.rejects(f.works.inspectChatEvidence({ ...scope, ...mismatch }), /outside the selected analysis scope/);
        await assert.rejects(read.execute(ctx, mismatch), { message: isDesktopRuntime() ? 'Evidence is outside the selected analysis scope.' : 'Artifact not found' });
        await f.start('expired', ['connection']);
        await read.execute(ctx, { artifactId: artifact.artifactId, workId: work.workId, requestId: 'expired' });
        await f.database.update(schema.resultSets).set({ dataAvailability: 'none' }).where(eq(schema.resultSets.id, artifact.resultSetId));
        await assert.rejects(finish.execute(ctx, { ...payload, workId: work.workId, requestId: 'expired' }), /no longer available/);
        await assert.rejects(finish.execute(ctx, { ...payload, workId: work.workId, requestId: 'expired' }), /already attempted/);
        await f.database.update(schema.resultSets).set({ dataAvailability: 'full' }).where(eq(schema.resultSets.id, artifact.resultSetId));
        await f.start('denied', ['connection']);
        await f.database.insert(schema.user).values({ id: 'someone-else', name: 'Other user', email: 'other@example.test' });
        await f.database.update(schema.works).set({ userId: 'someone-else' }).where(eq(schema.works.workId, source.workId));
        await assert.rejects(read.execute(ctx, { artifactId: artifact.artifactId, workId: work.workId, requestId: 'denied' }), /unavailable/);
        await assert.rejects(
            f.works.inspectChatEvidence({ ...scope, organizationId: 'another-org', workId: work.workId, requestId: 'denied', artifactId: artifact.artifactId }),
            /no longer active/,
        );
    } finally {
        await f.close();
    }
});

test('chat progress persists ordered revisions, isolates requests and validates claimed Bridge ownership', async () => {
    const f = await fixture();
    try {
        const run = await f.start('progress-1');
        const owner = { ...scope, workId: run.workId, requestId: 'progress-1' };
        const entry = { id: 'text', sequence: 0, revision: 1, kind: 'text' as const, text: '开始分析', phase: 'commentary' as const };
        await Promise.all([
            f.works.appendChatProgress({ ...owner, entries: [entry] }),
            f.works.appendChatProgress({ ...owner, entries: [{ ...entry, revision: 2, text: '已读取结果' }] }),
        ]);
        const events = await f.works.listEvents(owner);
        assert.equal(events.filter(event => event.toolName === 'chat_progress').length, 1);
        assert.equal((events[0].outputSummary?.entries as Array<{ text: string }>)[0].text, '已读取结果');
        await assert.rejects(f.works.appendChatProgress({ ...owner, userId: 'other', entries: [entry] }), /no longer active/);
        await f.database.insert(schema.localAiBridges).values({ id: 'progress-bridge', ...scope, mcpTokenId: 'token', provider: 'codex-agent', name: 'test' });
        await f.database.insert(schema.localAiJobs).values({
            id: 'progress-job',
            organizationId: scope.organizationId,
            bridgeId: 'progress-bridge',
            provider: 'codex-agent',
            model: 'default',
            prompt: '',
            status: 'claimed',
            expiresAt: new Date(Date.now() + 60_000),
        });
        await f.works.bindChatBridgeJob({ ...owner, jobId: 'progress-job' });
        const bridge = { jobId: 'progress-job', bridgeId: 'progress-bridge', mcpTokenId: 'token' };
        await f.works.appendChatProgress({ ...owner, bridge, entries: [{ ...entry, revision: 3 }] });
        await assert.rejects(f.works.appendChatProgress({ ...owner, bridge: { ...bridge, mcpTokenId: 'wrong' }, entries: [entry] }), /no longer accepted/);
        await f.database.update(schema.localAiJobs).set({ status: 'completed' }).where(eq(schema.localAiJobs.id, bridge.jobId));
        await assert.rejects(f.works.appendChatProgress({ ...owner, bridge, entries: [entry] }), /no longer accepted/);
        await f.start('progress-2');
        await assert.rejects(f.works.appendChatProgress({ ...owner, entries: [entry] }), /no longer active/);
        assert.equal((await f.works.listEvents(owner)).filter(event => event.inputSummary?.requestId === 'progress-1').length, 1);
    } finally {
        await f.close();
    }
});

test('server stages accept concurrent actions without progress and reject stale turns', async () => {
    const f = await fixture(true);
    try {
        const work = await f.start('stages');
        const owner = { ...scope, workId: work.workId, requestId: 'stages' };
        const run = (command: import('@dory/shared/types/chat-checkpoints').CheckpointCommand) => f.works.chatCheckpoint({ ...owner, command });
        const reserved = await Promise.all([1, 2, 3, 4].map(i => run({ kind: 'reserve', id: `action-${i}`, toolName: 'read_asset', stage: 'reference' })));
        assert.equal(reserved.filter(value => value?.accepted).length, 4);
        assert.equal((await run({ kind: 'reserve', id: 'schema', toolName: 'exploreSchema', stage: 'schema' }))?.accepted, true);
        for (const i of [3, 1, 2, 4]) await run({ kind: 'settle', id: `action-${i}`, failed: i === 2, result: 'result' });
        for (let i = 0; i < 20; i++) await run({ kind: 'publish', checkpointId: 'stale', text: '', nextStage: 'query' });
        assert.equal((await run({ kind: 'inspect' }))?.stopped, false);
        assert.equal((await run({ kind: 'reserve', id: 'sql', toolName: 'sqlRunner', stage: 'query' }))?.accepted, true);
        assert.equal((await run({ kind: 'reserve', id: 'sql', toolName: 'sqlRunner', stage: 'query' }))?.duplicate, true);
        const event = (await f.works.listEvents(owner)).find(event => event.toolName === 'chat_checkpoints');
        const state = event?.outputSummary?.state as import('@dory/shared/types/chat-checkpoints').ChatCheckpoints;
        assert.deepEqual(state.entries.map(entry => entry.id).sort(), ['action-1', 'action-2', 'action-3', 'action-4', 'schema', 'sql']);
        assert.deepEqual(
            state.entries.map(entry => entry.sequence),
            [0, 1, 2, 3, 4, 5],
        );
        assert.deepEqual(
            state.entries.map(entry => entry.id),
            state.actions.map(action => action.id),
        );
        assert.equal(state.entries.find(entry => entry.id === 'action-2')?.state, 'failed');
        await assert.rejects(f.works.chatCheckpoint({ ...owner, userId: 'stranger', command: { kind: 'inspect' } }), /no longer active/);
        await f.start('next-stage-turn');
        await assert.rejects(run({ kind: 'inspect' }), /no longer active/);
    } finally {
        await f.close();
    }
});

test('SDK monthly analysis advances from three schema actions to SQL with host-owned checkpoint IDs', async t => {
    const f = await fixture(true);
    t.mock.method(schemaListDatabasesAction, 'handler', async () => ({ databases: [{ label: 'main', value: 'main' }] }));
    t.mock.method(schemaListTablesAction, 'handler', async () => ({ tables: [{ name: 'orders' }] }));
    t.mock.method(schemaDescribeTableAction, 'handler', async () => ({ columns: [{ columnName: 'ordered_at', columnType: 'TEXT' }] }));
    let sqlCalls = 0;
    t.mock.method(queryReadOnlyExecuteAction, 'handler', async () => {
        sqlCalls++;
        return {
            session: {
                sessionId: 'monthly-sql',
                userId: 'user',
                connectionId: 'connection',
                sqlText: 'SELECT COUNT(order_id) AS orders FROM orders',
                status: 'success',
                source: 'ai',
                durationMs: 10,
            },
            queryResultSets: [
                {
                    sessionId: 'monthly-sql',
                    setIndex: 0,
                    sqlText: 'SELECT COUNT(order_id) AS orders FROM orders',
                    columns: [{ name: 'orders', type: 'integer' }],
                    rowCount: 1,
                    status: 'success',
                },
            ],
            results: [[{ orders: 42 }]],
            meta: {},
        };
    });
    try {
        const work = await f.start('monthly');
        const analysis = f.makeAnalysis('monthly');
        const progress = { text: '已确认 orders 表的 ordered_at 字段，接下来执行月度订单聚合查询。', nextStage: 'query' };
        const calls = [
            { toolName: 'publishProgress', input: { text: '我先检查订单表和日期字段，再按月统计订单数。', nextStage: 'schema' } },
            { toolName: 'exploreSchema', input: { operation: 'list_databases' } },
            { toolName: 'exploreSchema', input: { operation: 'list_tables', database: 'main' } },
            { toolName: 'exploreSchema', input: { operation: 'describe_table', database: 'main', table: 'orders' } },
            // Reproduce the erroneous ID from the original session. It is no longer
            // part of the SDK schema and cannot override the host's current ID.
            { toolName: 'publishProgress', input: { ...progress, checkpointId: 'monthly:2' } },
            { toolName: 'sqlRunner', input: { database: 'main', sql: 'SELECT COUNT(order_id) AS orders FROM orders' } },
        ];
        let step = 0;
        const agent = buildDoryChatAgent({
            model: new MockLanguageModelV4({
                doGenerate: async options => {
                    const current = step++;
                    const progressTool = options.tools?.find(tool => tool.name === 'publishProgress');
                    if (progressTool?.type === 'function') {
                        const properties = progressTool.inputSchema.properties as Record<string, unknown>;
                        assert.deepEqual(Object.keys(properties).sort(), ['nextStage', 'text']);
                    }
                    if (current === 4) assert.ok(options.tools?.some(tool => tool.name === 'sqlRunner'));
                    if (current === 5) assert.ok(options.tools?.some(tool => tool.name === 'sqlRunner'));
                    if (current === calls.length) {
                        assert.equal(sqlCalls, 1);
                        assert.match(JSON.stringify(options.prompt), /"orders":42/);
                        return { content: [{ type: 'text', text: '实际查询得到 42 个订单。' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
                    }
                    const action = calls[current];
                    return {
                        content: [{ type: 'tool-call', toolCallId: `monthly-${current}`, toolName: action.toolName, input: JSON.stringify(action.input) }],
                        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                        usage,
                        warnings: [],
                    };
                },
            }),
            tools: analysis.tools,
            instructions: 'Analyze monthly orders using query results.',
            requestId: 'monthly',
            checkpoint: { inspect: analysis.inspectCheckpoint, invalid: analysis.invalidProgress },
            context: {},
            recordUsage: async () => {},
        });
        const result = await agent.generate({ prompt: '帮我做月度订单分析' });
        assert.match(result.text, /42/);
        assert.equal(sqlCalls, 1);
        const state = await analysis.inspectCheckpoint();
        assert.equal(state?.stopped, false);
        assert.equal(state?.checkpointId, 'monthly:2');
        assert.equal(state?.stage, 'query');
        assert.equal((await f.database.select().from(schema.artifacts)).length, 1);

        // Replaying the same SDK call must not consume another checkpoint.
        await analysis.tools.publishProgress.execute!(progress, call('monthly-4'));
        assert.equal((await analysis.inspectCheckpoint())?.checkpointId, 'monthly:2');
        await f.start('later-turn');
        await assert.rejects(analysis.tools.publishProgress.execute!(progress, call('stale-progress')) as Promise<unknown>, /no longer active/);
        assert.equal((await f.works.getById({ ...scope, workId: work.workId }))?.status, 'active');
    } finally {
        await f.close();
    }
});

test('SDK tools remain available across automatic stage changes and progress is optional', async () => {
    const { tool } = await import('ai');
    const { z } = await import('zod');
    const { initialChatCheckpoints, applyCheckpointCommand } = await import('@dory/shared/types/chat-checkpoints');
    for (const name of ['chartBuilder', 'readAttachment', 'queryAttachment']) {
        const state = initialChatCheckpoints();
        state.stage = 'output';
        let calls = 0;
        let executions = 0;
        const agent = buildDoryChatAgent({
            model: new MockLanguageModelV4({
                doGenerate: async options => {
                    assert.ok(options.tools?.some(tool => tool.name === name));
                    if (calls++ === 0)
                        return {
                            content: [{ type: 'tool-call', toolCallId: 'first', toolName: name, input: '{}' }],
                            finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                            usage,
                            warnings: [],
                        };
                    assert.equal(executions, 1);
                    return { content: [{ type: 'text', text: 'Completed from verified data.' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
                },
            }),
            tools: {
                [name]: tool({
                    inputSchema: z.object({}),
                    execute: async () => {
                        const admission = applyCheckpointCommand(state, 'automatic', {
                            kind: 'reserve',
                            id: 'first',
                            toolName: name,
                            stage: name === 'chartBuilder' ? 'output' : name === 'queryAttachment' ? 'query' : 'reference',
                        });
                        assert.equal(admission.accepted, true);
                        executions++;
                        applyCheckpointCommand(state, 'automatic', { kind: 'settle', id: 'first', failed: false, result: 'verified' });
                        return { ok: true };
                    },
                }),
            },
            checkpoint: { inspect: async () => applyCheckpointCommand(state, 'automatic', { kind: 'inspect' }), invalid: async () => {} },
            instructions: 'Use the supplied source.',
            requestId: 'automatic',
            context: {},
            recordUsage: async () => {},
        });
        assert.match((await agent.generate({ prompt: 'Continue' })).text, /verified/);
        assert.equal(state.revision, 0);
    }
});

test('independent SQL corrections share a turn limit but a successful query clears the previous issue', async () => {
    const { tool } = await import('ai');
    const { initialChatCheckpoints, applyCheckpointCommand, MAX_TURN_RETRIES } = await import('@dory/shared/types/chat-checkpoints');
    const state = initialChatCheckpoints();
    let attempt = 0;
    const agent = buildDoryChatAgent({
        model: new MockLanguageModelV4({
            doGenerate: async options => {
                if (!options.tools?.some(t => t.name === 'sqlRunner') || options.toolChoice?.type === 'none') {
                    return { content: [{ type: 'text', text: 'Stopped' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
                }
                attempt++;
                return {
                    content: [{ type: 'tool-call', toolCallId: 'query-' + attempt, toolName: 'sqlRunner', input: '{}' }],
                    finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                    usage,
                    warnings: [],
                };
            },
        }),
        tools: {
            sqlRunner: tool({
                inputSchema: z.object({}),
                execute: async () => {
                    if (attempt % 2) throw new Error('TOOL_INPUT_INVALID: Check the query');
                    return { ok: true, result: [{ total: attempt }] };
                },
            }),
        },
        maxSteps: 20,
        checkpoint: { inspect: async () => applyCheckpointCommand(state, 'queries', { kind: 'inspect' }), invalid: async () => {} },
        instructions: 'Check separate aggregates.',
        requestId: 'queries',
        context: {},
        recordUsage: async () => {},
    });
    await agent.generate({ prompt: 'Check the figures' });
    assert.equal(attempt, MAX_TURN_RETRIES * 2 + 1);
});

for (const [first, second] of [
    ['sqlRunner', 'readWorkReport'],
    ['readWorkReport', 'sqlRunner'],
] as const) {
    test(`a missing report metric can be repaired from database evidence without opening chat previews or writes (${first} first)`, async () => {
        const { tool } = await import('ai');
        const { initialChatCheckpoints, applyCheckpointCommand } = await import('@dory/shared/types/chat-checkpoints');
        const sequence = ['updateWorkReport', first, second, 'updateWorkReport'];
        let step = 0;
        let saved = false;
        const state = initialChatCheckpoints();
        const agent = buildDoryChatAgent({
            model: new MockLanguageModelV4({
                doGenerate: async options => {
                    if (step === sequence.length) {
                        assert.equal(saved, true);
                        return { content: [{ type: 'text', text: 'Saved' }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
                    }
                    const toolName = sequence[step++];
                    const names = options.tools?.map(t => t.name);
                    assert.ok(names && names.includes(toolName), JSON.stringify(names));
                    assert.ok(!names.includes('chartBuilder'));
                    if (step > 1) assert.ok(!names.includes('dory_write'));
                    if (step === sequence.length) assert.deepEqual(names, ['updateWorkReport']);
                    return {
                        content: [{ type: 'tool-call', toolCallId: 'id-' + step, toolName, input: '{}' }],
                        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                        usage,
                        warnings: [],
                    };
                },
            }),
            tools: {
                updateWorkReport: tool({
                    inputSchema: z.object({}),
                    execute: async () => {
                        if (step === 1) throw new Error('WORK_REFERENCE_INVALID: Requested report components are missing: metric.');
                        saved = true;
                        return { status: 'ready' };
                    },
                }),
                sqlRunner: tool({ inputSchema: z.object({}), execute: async () => ({ ok: true, artifacts: [{ artifactId: 'sales' }] }) }),
                readWorkReport: tool({ inputSchema: z.object({}), execute: async () => ({ status: 'draft' }) }),
                dory_write: tool({ inputSchema: z.object({}), execute: async (): Promise<{ ok: boolean }> => assert.fail('Unexpected write') }),
                chartBuilder: tool({ inputSchema: z.object({}), execute: async (): Promise<{ ok: boolean }> => assert.fail('Redundant preview') }),
            },
            requiredReport: { status: async () => (saved ? 'ready' : 'draft') },
            checkpoint: { inspect: async () => applyCheckpointCommand(state, 'repair', { kind: 'inspect' }), invalid: async () => {} },
            instructions: 'Finish the report.',
            requestId: 'repair',
            context: {},
            recordUsage: async () => {},
        });
        assert.equal((await agent.generate({ prompt: 'Add a margin metric' })).text, 'Saved');
        assert.equal(step, sequence.length);
    });
}

test('requested reports save before completion and an execution limit preserves an unsaved answer', async () => {
    const { tool } = await import('ai');
    const { z } = await import('zod');
    for (const fail of [false, true]) {
        let reportStatus: 'missing' | 'draft' | 'ready' = 'missing';
        let step = 0;
        let saves = 0;
        const agent = buildDoryChatAgent({
            model: new MockLanguageModelV4({
                doGenerate: async options => {
                    const current = step++;
                    if (current === 2) {
                        assert.equal(options.toolChoice?.type, fail ? 'none' : 'auto');
                        return {
                            content: [{ type: 'text', text: fail ? 'Report save failed; analysis preserved.' : 'Report saved.' }],
                            finishReason: { unified: 'stop', raw: 'stop' },
                            usage,
                            warnings: [],
                        };
                    }
                    assert.equal(options.toolChoice?.type, 'required');
                    assert.ok(!options.tools?.some(tool => tool.name === 'finishAnalysis'));
                    for (const name of ['createWorkReport', 'readWorkReport', 'updateWorkReport', 'sqlRunner']) {
                        assert.ok(
                            options.tools?.some(tool => tool.name === name),
                            `${name} must remain available while report status is ${reportStatus}`,
                        );
                    }
                    return {
                        content: [{ type: 'tool-call', toolCallId: `report-${current}`, toolName: current === 0 ? 'createWorkReport' : 'updateWorkReport', input: '{}' }],
                        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                        usage,
                        warnings: [],
                    };
                },
            }),
            tools: {
                readWorkReport: tool({ inputSchema: z.object({}), execute: async () => ({ status: reportStatus }) }),
                sqlRunner: tool({ inputSchema: z.object({}), execute: async () => ({ ok: true }) }),
                finishAnalysis: tool({ inputSchema: z.object({}), execute: async () => ({ ok: true }) }),
                createWorkReport: tool({
                    inputSchema: z.object({}),
                    execute: async () => {
                        reportStatus = 'draft';
                        return { status: 'draft' };
                    },
                }),
                updateWorkReport: tool({
                    inputSchema: z.object({}),
                    execute: async () => {
                        saves++;
                        if (fail) throw new Error('Storage unavailable');
                        reportStatus = 'ready';
                        return { status: 'ready' };
                    },
                }),
            },
            requiredReport: { status: async () => reportStatus },
            maxSteps: fail ? 2 : 4,
            instructions: 'Save the requested report.',
            requestId: 'report',
            context: {},
            recordUsage: async () => {},
        });
        assert.match((await agent.generate({ prompt: 'Create report' })).text, fail ? /failed/ : /saved/);
        assert.equal(saves, 1);
    }
});

test('server recovery rejects unchanged failures, caps retries and preserves execution budget', async () => {
    const { initialChatCheckpoints, applyCheckpointCommand } = await import('@dory/shared/types/chat-checkpoints');
    const { chatToolFailure } = await import('@dory/shared/types/chat-tool-error');
    const state = initialChatCheckpoints();
    const run = (command: import('@dory/shared/types/chat-checkpoints').CheckpointCommand) => applyCheckpointCommand(state, 'recovery', command);
    const fail = (id: string) =>
        run({ kind: 'settle', id, failed: true, result: 'invalid column', failure: chatToolFailure(new Error('Chart fields do not match'), 'chartBuilder') });
    assert.equal(run({ kind: 'reserve', id: 'a', toolName: 'chartBuilder', stage: 'output', fingerprint: 'same' }).accepted, true);
    fail('a');
    assert.equal(run({ kind: 'reserve', id: 'b', retryOf: 'a', toolName: 'chartBuilder', stage: 'output', fingerprint: 'same' }).control, 'answer_required');
    assert.equal(run({ kind: 'reserve', id: 'read', toolName: 'readArtifact', stage: 'reference' }).accepted, true);
    run({ kind: 'settle', id: 'read', failed: false, result: 'columns confirmed' });
    assert.equal(run({ kind: 'reserve', id: 'c', retryOf: 'a', toolName: 'chartBuilder', stage: 'output', fingerprint: 'corrected' }).accepted, true);
    fail('c');
    assert.equal(run({ kind: 'reserve', id: 'd', retryOf: 'c', toolName: 'chartBuilder', stage: 'output', fingerprint: 'corrected-again' }).accepted, true);
    fail('d');
    assert.equal(run({ kind: 'reserve', id: 'e', retryOf: 'd', toolName: 'chartBuilder', stage: 'output', fingerprint: 'third' }).control, 'answer_required');
    const budget = initialChatCheckpoints();
    budget.maxActions = 2;
    assert.equal(applyCheckpointCommand(budget, 'budget', { kind: 'reserve', id: '1', toolName: 'readAttachment', stage: 'reference' }).accepted, true);
    assert.equal(applyCheckpointCommand(budget, 'budget', { kind: 'reserve', id: '1', toolName: 'readAttachment', stage: 'reference' }).duplicate, true);
    assert.equal(applyCheckpointCommand(budget, 'budget', { kind: 'reserve', id: '2', toolName: 'queryAttachment', stage: 'query' }).accepted, true);
    assert.equal(applyCheckpointCommand(budget, 'budget', { kind: 'reserve', id: '3', toolName: 'chartBuilder', stage: 'output' }).stopped, true);
    const repair = initialChatCheckpoints();
    const command = (input: import('@dory/shared/types/chat-checkpoints').CheckpointCommand) => applyCheckpointCommand(repair, 'repair', input);
    command({ kind: 'reserve', id: 'create', toolName: 'createWorkReport', stage: 'output', fingerprint: 'invalid' });
    command({ kind: 'settle', id: 'create', failed: true, result: 'invalid component', failure: chatToolFailure(new Error('WORK_REFERENCE_INVALID'), 'createWorkReport') });
    for (let i = 0; i < 5; i++) {
        assert.equal(command({ kind: 'reserve', id: `read-${i}`, toolName: 'readWorkReport', stage: 'output' }).accepted, true);
        command({ kind: 'settle', id: `read-${i}`, failed: false, result: 'latest report' });
    }
    assert.equal(command({ kind: 'reserve', id: 'save', toolName: 'updateWorkReport', stage: 'output', fingerprint: 'corrected' }).accepted, true);
    assert.equal(repair.recoveryActions ?? 0, 0);
    assert.equal(repair.actionAttempts, 7);
});

test('MCP automatically admits stages and progress mistakes do not stop real tool work', async t => {
    const f = await fixture(true);
    let reads = 0;
    t.mock.method(catalogReadAction, 'handler', async () => {
        reads++;
        return {
            asset,
            content: { definition: 'One order per order_id' },
            relatedRefs: [],
            citation: { markdown: `[${asset.title}](${asset.deepLink})`, ref: asset.ref, title: asset.title, revision: 'v1', deepLink: asset.deepLink },
        };
    });
    try {
        const work = await f.start('mcp-auto');
        const ctx = {
            ...scope,
            locale: 'en' as const,
            runtime: 'desktop' as const,
            currentConnectionId: 'connection',
            actor: { type: 'agent' as const, id: 'user', scopes: ['connections:read', 'query:read', 'schema:read', 'assets:read', 'knowledge:read'] },
            access: { source: 'local' as const, ...scope, organization: { id: 'org' }, isMember: true, role: 'owner' as const, permissions: getOrganizationPermissionMap('owner') },
            services: { db: f.db, requestOrigin: 'https://dory.test' },
        };
        const invoke = (name: string, input: Record<string, unknown>) =>
            getAgentExecutionTools()
                .find(tool => tool.name === name)!
                .execute(ctx, { ...input, workId: work.workId, requestId: 'mcp-auto' }) as Promise<Record<string, unknown>>;
        for (let i = 0; i < 4; i++) await invoke('dory_read', { operation: 'run', actionId: 'catalog.read', input: { ref: asset.ref } });
        assert.equal(reads, 4);
        for (let i = 0; i < 3; i++) await invoke('dory_publish_progress', { checkpointId: 'stale', text: '', nextStage: 'schema' });
        await invoke('dory_read', { operation: 'run', actionId: 'catalog.read', input: { ref: asset.ref } });
        assert.equal(reads, 5);
        const state = (await f.works.listEvents({ ...scope, workId: work.workId })).find(event => event.toolName === 'chat_checkpoints')?.outputSummary
            ?.state as import('@dory/shared/types/chat-checkpoints').ChatCheckpoints;
        assert.equal(state.stopped, undefined);
        assert.equal(state.actions.length, 5);
    } finally {
        await f.close();
    }
});

test('Knowledge-only projects limit rule loading, search and direct SDK and MCP reads to selected bases', async () => {
    const f = await fixture();
    try {
        const { runKnowledgeScope } = await import('@/lib/server/knowledge-access');
        const { resolveSemanticModelContext } = await import('@/lib/server/semantic-model-context');
        for (const id of ['orders', 'ads'])
            await f.database.insert(schema.connections).values({ id, organizationId: scope.organizationId, name: id, type: 'sqlite', engine: 'sqlite' });
        const create = (name: string, connectionIds: string[]) =>
            f.db.knowledge.createModel({ organizationId: scope.organizationId, name, connectionIds, analysisRules: name + ' revenue definition' });
        const first = await create('Orders', ['orders']);
        const second = await create('Combined', ['orders', 'ads']);
        const unrelated = await create('Unrelated', ['orders']);
        const ref = (model: typeof first) => 'dory://knowledge/' + model.id + '/sources/' + model.analysisRulesSourceId;
        const eligibleScope = {
            projectId: 'knowledge-only',
            connectionMode: 'none' as const,
            connectionIds: [],
            knowledgeMode: 'manual' as const,
            knowledgeModelIds: [first.id, second.id],
            knowledgeSourceIds: ['orders', 'ads'],
        };
        const eligible = runKnowledgeScope(eligibleScope);
        const semantic = (allowedConnectionIds: string[]) =>
            resolveSemanticModelContext(f.db, { ...scope, scope: eligible, question: 'revenue', review: true, allowedConnectionIds });
        const all = await semantic(['orders', 'ads']);
        assert.deepEqual(new Set(all.models.map(model => model.id)), new Set(eligibleScope.knowledgeModelIds));
        assert.equal(all.reviewSources?.length, 2);
        assert.doesNotMatch(all.context!, /Unrelated/);
        const narrowed = await semantic(['orders']);
        assert.deepEqual(
            narrowed.models.map(model => model.id),
            [first.id],
        );
        assert.doesNotMatch(narrowed.context!, /Combined|Unrelated/);
        // The project grants both bases, but this Work turn selected Orders only.
        const analysisScope = { ...eligibleScope, knowledgeModelIds: [first.id] };
        const knowledgeScope = runKnowledgeScope(analysisScope);
        const requestId = 'knowledge-only';
        const chat = await f.works.startChatTurn({
            ...scope,
            requestId,
            externalSessionId: 'chat:chat',
            metadata: { source: 'internal_chat', chatId: 'chat', analysisScope, knowledgeScope },
        });
        const access = {
            source: 'local' as const,
            ...scope,
            organization: { id: 'org' },
            isMember: true,
            role: 'owner' as const,
            permissions: getOrganizationPermissionMap('owner'),
        };
        const sdk = createChatAnalysis({
            db: f.db,
            ...scope,
            chatId: 'chat',
            requestId,
            connectionId: null,
            progressCheckpoints: true,
            analysisScope,
            locale: 'en',
            requestOrigin: 'https://dory.test',
            signal: new AbortController().signal,
            access,
            resolveWork: async () => chat,
        });
        for (const key of ['sqlRunner', 'listConnections', 'lanceDB', 'exploreSchema', 'getSchemaGraph']) assert.equal(sdk.tools[key], undefined);
        const invoke = (name: string, input: Record<string, unknown>, allowedConnectionIds?: string[]) =>
            getAgentExecutionTools()
                .find(tool => tool.name === name)!
                .execute(
                    {
                        ...scope,
                        locale: 'en',
                        runtime: 'desktop',
                        currentConnectionId: null,
                        actor: { type: 'mcp', id: 'token', scopes: ['read'], metadata: { allowedConnectionIds } },
                        access,
                        services: { db: f.db, requestOrigin: 'https://dory.test' },
                    },
                    { ...input, workId: chat.workId, requestId },
                ) as Promise<Record<string, unknown>>;
        const search = { query: 'revenue', kinds: ['knowledge_source'] };
        const references = (page: unknown) => new Set((page as { assets: Array<{ ref: string }> }).assets.map(asset => asset.ref));
        // Both Desktop Codex and the CLI bridge bind the turn using HTTP headers. No arguments are needed to recover the project.
        const { handleDoryMcpRequest } = await import('@dory/server-core/mcp');
        const bridgeRead = async (source: string) => {
            const request = new Request('https://dory.test/api/mcp', {
                method: 'POST',
                headers: {
                    accept: 'application/json, text/event-stream',
                    'content-type': 'application/json',
                    'x-dory-agent-work-id': chat.workId,
                    'x-dory-agent-request-id': requestId,
                },
                body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'dory_read_asset', arguments: { ref: source } } }),
            });
            const response = await handleDoryMcpRequest(request, { db: f.db, locale: 'en', auth: { ...scope, access, tokenId: 'bridge', scopes: ['read'] } });
            assert.equal(response.status, 200);
            const { result } = (await response.json()) as { result: { isError: boolean; structuredContent: unknown } };
            return result;
        };
        const resumed = await invoke('dory_create_work', {}, ['orders']);
        assert.equal(resumed.workId, chat.workId);
        assert.ok(!('knowledgeScope' in resumed));
        assert.match(JSON.stringify((await bridgeRead(ref(first))).structuredContent), /Orders revenue/);
        assert.equal((await bridgeRead(ref(unrelated))).isError, true);
        assert.deepEqual(references(await sdk.tools.search_assets.execute!(search, call('project-search'))), new Set([ref(first)]));
        assert.deepEqual(references(await invoke('dory_search_assets', search, ['orders'])), new Set([ref(first)]));
        assert.deepEqual(references(await invoke('dory_search_assets', { ...search, knowledgeModelId: unrelated.id })), new Set());
        assert.match(JSON.stringify(await sdk.tools.read_asset.execute!({ ref: ref(first) }, call('read-orders'))), /Orders revenue/);
        await assert.rejects(async () => sdk.tools.read_asset.execute!({ ref: ref(second) }, call('read-combined')));
        assert.equal((await bridgeRead(ref(second))).isError, true);
        await assert.rejects(async () => sdk.tools.read_asset.execute!({ ref: ref(unrelated) }, call('read-unrelated')));
        await assert.rejects(invoke('dory_read_asset', { ref: ref(unrelated) }));
        await assert.rejects(invoke('dory_read_asset', { ref: ref(second) }, ['orders']));
        await assert.rejects(invoke('dory_run_readonly_sql', { connectionId: 'orders', database: 'main', sql: 'select 1' }), /outside the selected/);
        await f.database.update(schema.connections).set({ deletedAt: new Date() }).where(eq(schema.connections.id, 'ads'));
        assert.deepEqual(references(await invoke('dory_search_assets', search)), new Set([ref(first)]));
        await assert.rejects(invoke('dory_read_asset', { ref: ref(second) }));
        await f.database.delete(schema.connections).where(eq(schema.connections.id, 'orders'));
        assert.deepEqual((await semantic(['orders', 'ads'])).models, []);
        assert.deepEqual(references(await invoke('dory_search_assets', search)), new Set());
        await assert.rejects(invoke('dory_read_asset', { ref: ref(first) }));
    } finally {
        await f.close();
    }
});

test('Chat and external MCP use the same Knowledge scope independently of the SQL connection', async () => {
    const f = await fixture();
    try {
        for (const id of ['orders', 'ads'])
            await f.database.insert(schema.connections).values({ id, organizationId: scope.organizationId, name: id, type: 'sqlite', engine: 'sqlite' });
        const create = (name: string, connectionId: string) => f.db.knowledge.createModel({ organizationId: scope.organizationId, name, connectionIds: [connectionId] });
        const orders = await create('Orders', 'orders');
        const ads = await create('Advertising', 'ads');
        const manual = { knowledgeMode: 'manual' as const, knowledgeModelId: ads.id, connectionIds: ['orders'], databasesByConnection: { orders: ['main'] } };
        const ctx = {
            ...scope,
            locale: 'en' as const,
            runtime: 'desktop' as const,
            currentConnectionId: null,
            actor: { type: 'mcp' as const, id: 'token', scopes: ['read'] },
            access: { source: 'local' as const, ...scope, organization: { id: 'org' }, isMember: true, role: 'owner' as const, permissions: getOrganizationPermissionMap('owner') },
            services: { db: f.db, requestOrigin: 'https://dory.test' },
        };
        const invoke = (name: string, input: Record<string, unknown>, actor = ctx.actor) =>
            getAgentExecutionTools()
                .find(tool => tool.name === name)!
                .execute({ ...ctx, actor }, input) as Promise<Record<string, unknown>>;
        const chat = await f.works.startChatTurn({ ...scope, requestId: 'kb-chat', externalSessionId: 'chat:kb', metadata: { source: 'internal_chat', analysisScope: manual } });
        const external = await invoke('dory_create_work', {
            connectionId: 'orders',
            knowledgeModelId: ads.id,
            userQuestion: 'Which definitions apply?',
            externalSessionId: 'kb-mcp',
        });
        assert.match(String(external.semanticContext), /Advertising/);
        assert.doesNotMatch(String(external.semanticContext), /"name":"Orders"/);
        const ref = 'dory://knowledge/' + ads.id + '/sources/' + ads.analysisRulesSourceId;
        const sdkOptions = {
            db: f.db,
            ...scope,
            chatId: 'kb',
            requestId: 'kb-chat',
            connectionId: null,
            analysisScope: manual,
            locale: 'en',
            requestOrigin: 'https://dory.test',
            signal: new AbortController().signal,
            access: ctx.access,
            resolveWork: async () => chat,
        } satisfies Parameters<typeof createChatAnalysis>[0];
        const sdk = createChatAnalysis(sdkOptions);
        const disabled = createChatAnalysis({ ...sdkOptions, analysisScope: { ...manual, knowledgeMode: 'none' } });
        const readSchema = disabled.tools.read_asset!.inputSchema;
        const searchSchema = disabled.tools.search_assets!.inputSchema;
        assert.ok(readSchema instanceof z.ZodObject && searchSchema instanceof z.ZodObject);
        assert.ok(readSchema.safeParse({ ref: 'dory://artifacts/result' }).success);
        assert.ok(!readSchema.safeParse({ ref }).success);
        assert.ok(searchSchema.safeParse({ kinds: ['artifact'] }).success);
        assert.ok(!searchSchema.safeParse({ kinds: ['verified_query'] }).success);
        const sdkRead = (await sdk.tools.read_asset!.execute!({ ref }, call('sdk-cross-connection'))) as { citation: { ref: string } };
        assert.equal(sdkRead.citation.ref, ref);
        for (const identity of [{ workId: chat.workId, requestId: 'kb-chat' }, { externalSessionId: 'kb-mcp' }]) {
            const page = await invoke('dory_search_assets', { ...identity, kinds: ['knowledge_source'], query: 'RULES.md' });
            assert.deepEqual(
                (page.assets as Array<{ ref: string }>).map(hit => hit.ref),
                [ref],
            );
            const read = await invoke('dory_read_asset', { ...identity, ref });
            assert.equal((read.citation as { ref: string }).ref, ref);
            await assert.rejects(invoke('dory_read_asset', { ...identity, ref: 'dory://knowledge/' + orders.id + '/sources/' + orders.analysisRulesSourceId }));
        }
        await invoke('dory_create_work', { workId: external.workId, knowledgeMode: 'none' });
        assert.deepEqual((await invoke('dory_search_assets', { workId: external.workId, kinds: ['knowledge_source'] })).assets, []);
        await assert.rejects(
            invoke('dory_read', {
                workId: external.workId,
                operation: 'run',
                actionId: 'knowledge.getKnowledgeSource',
                input: { knowledgeModelId: ads.id, id: ads.analysisRulesSourceId },
            }),
        );
        const discover = await invoke('dory_search_assets', { kinds: ['knowledge_source'], query: 'RULES.md' });
        assert.equal((discover.assets as unknown[]).length, 2);
        const assetsOnly = { ...ctx.actor, scopes: ['assets:read'] };
        assert.deepEqual((await invoke('dory_search_assets', { kinds: ['knowledge_source'] }, assetsOnly)).assets, []);
        await assert.rejects(invoke('dory_read_asset', { ref }, assetsOnly));
        const question = { connectionId: 'ads', userQuestion: 'Show the rules' };
        await assert.rejects(invoke('dory_create_work', question, assetsOnly), { code: 'FORBIDDEN' });
        const withoutKnowledge = { ...ctx.actor, scopes: ['assets:read', 'analysis:run'] };
        assert.equal((await invoke('dory_create_work', question, withoutKnowledge)).semanticContext, null);
        const stored = await f.works.getById({ ...scope, workId: external.workId as string });
        assert.equal(stored?.connectionId, 'orders');
    } finally {
        await f.close();
    }
});

test('Work writes protect a single approval, preserve partial results and do not replay an uncertain submit', async t => {
    const f = await fixture();
    t.after(f.close);
    const { workWriteService } = await import('@/lib/server/work-writes');
    const { NextRequest } = await import('next/server');
    const { setSqlAuditWriteOverrideForTests } = await import('@/lib/server/sql-audit');
    const { registerDatabaseDrivers } = await import('@dory/drivers/database/register');
    const { getDriver } = await import('@dory/drivers/core');
    const { writeFile } = await import('node:fs/promises');
    const dir = await mkdtemp(join(tmpdir(), 'dory-work-write-'));
    const path = join(dir, 'write.sqlite');
    await writeFile(path, '');
    registerDatabaseDrivers();
    const port = process.env.DORY_TEST_WORK_MYSQL_PORT;
    const database = port ? 'demo' : 'main';
    const table = 'customers_' + Date.now();
    const Driver = await getDriver(port ? 'mysql' : 'sqlite');
    assert.ok(Driver);
    const driver = new Driver(
        port
            ? { type: 'mysql', id: 'connection', host: '127.0.0.1', port, database, username: 'root', password: 'dory_work_test' }
            : { type: 'sqlite', id: 'connection', host: '', path },
    );
    await driver.init();
    t.after(async () => {
        setSqlAuditWriteOverrideForTests(null);
        await driver.close();
        await rm(dir, { recursive: true, force: true });
    });
    const audit: string[] = [];
    setSqlAuditWriteOverrideForTests(row => {
        audit.push(JSON.stringify(row));
    });
    const { patchDriverInstanceForSqlAudit } = await import('@/lib/server/sql-audit');
    patchDriverInstanceForSqlAudit(driver);
    await driver.query('CREATE TABLE ' + table + ' (id INTEGER, name VARCHAR(64))');
    const count = async () => Number((await driver.query<{ n: number }>('SELECT COUNT(*) AS n FROM ' + table)).rows[0].n);
    const owner = { ...scope, sessionId: 'chat' };
    const ctx = { ...owner, db: f.db, req: new NextRequest('http://localhost/api/chat') };
    const repo = f.chat.writes;
    assert.equal((await repo.policy('org')).writable, false);
    const policy = await repo.setPolicy('org', { writable: true, allowFull: true });
    const turn = await f.start('turn');
    const access = await repo.save({ ...owner, revision: 'rev', policyRevision: policy.revision, mode: 'ask', targets: ['key'], requestId: 'turn' });
    assert.equal(await repo.session({ ...owner, userId: 'other' }), undefined);
    assert.equal(await repo.session({ ...owner, organizationId: 'other' }), undefined);
    const { writeStatus } = await import('@/lib/server/work-write-access');
    const resolveAccess: typeof import('@/lib/server/work-write-access').writeAccess = async (_ctx, options) => {
        let session = await repo.session(owner);
        if (options?.requestId && options.requestId !== session.requestId) {
            session = await repo.save(
                { ...session, requestId: options.requestId, approvalOnlyRequestId: options.retryWriteRequestId ? options.requestId : null },
                options.expectedRevision ?? session.revision,
                options.retryWriteRequestId,
            );
        }
        return {
            state: { mode: session.mode, revision: session.revision, approvalOnlyRequestId: session.approvalOnlyRequestId, writable: true, allowFull: true, batches: [] },
            requestId: session.requestId,
            changed: false,
            plugins: [],
            targets: [{ key: 'key', driver, connectionId: 'connection', connection: 'test', database, identityId: null }],
        };
    };
    const service = workWriteService(resolveAccess);
    const refresh = (visible = true) => writeStatus(ctx, visible ? undefined : { connectionMode: 'none', connectionIds: [] }, resolveAccess);
    const propose = async (messageId: string, extra: object[] = []) => {
        const tool = (await service.prepareWorkWriteTurn(ctx, 'turn'))?.(turn.workId, messageId).database;
        assert.ok(tool);
        const input = {
            connectionId: 'connection',
            database,
            operations: [{ kind: 'insert', table, columns: ['id', 'name'], rows: Array.from({ length: 100 }, (_, i) => [i, 'sensitive-value']) }, ...extra],
        };
        if (messageId !== 'one') return tool.execute(input);
        const { generateText } = await import('ai');
        const result = await generateText({
            prompt: 'Insert 100 rows in customers',
            tools: { workWrite: tool.definition },
            maxRetries: 0,
            model: new MockLanguageModelV4({
                doGenerate: async () => ({
                    content: [{ type: 'tool-call', toolName: 'workWrite', toolCallId: 'call1', input: JSON.stringify(input) }],
                    finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                    usage,
                    warnings: [],
                }),
            }),
        });
        return result.staticToolResults[0].output;
    };
    const pending = async () => (await repo.list(owner, 'rev')).find(b => b.status === 'pending')!.id;
    const importTable = 'contacts_' + Date.now();
    await driver.query('CREATE TABLE ' + importTable + ' (name VARCHAR(64) NOT NULL, email VARCHAR(128) UNIQUE)');
    const makeImport = async (messageId: string, single = true) => {
        const writes = (await service.prepareWorkWriteTurn(ctx, 'turn'))?.(turn.workId, messageId, '往' + importTable + '表里面随机导入201条数据', single);
        const tool = writes?.database;
        assert.ok(tool?.importOnly);
        return tool;
    };
    const args = { table: importTable, count: 201 };
    const imported = async () => Number((await driver.query<{ n: number }>('SELECT COUNT(DISTINCT email) AS n FROM ' + importTable)).rows[0].n);
    const wrongSize = await makeImport('wrong-size');
    const mismatch = await wrongSize.execute({ ...args, count: 200 });
    assert.equal(wrongSize.hasWriteReceipt(), false);
    assert.equal(mismatch.status, 'denied');
    assert.ok('retryable' in mismatch && mismatch.retryable);
    assert.equal((await wrongSize.execute(args)).status, 'pending');
    assert.equal(wrongSize.hasWriteReceipt(), true);
    assert.equal((await wrongSize.execute(args)).status, 'pending');
    assert.equal((await repo.list(owner, 'rev')).filter(batch => batch.status === 'pending').length, 1);
    await service.decideWrite(ctx, await pending(), false);
    assert.equal((await (await makeImport('wrong-table')).execute({ ...args, table })).status, 'denied');
    assert.equal((await (await makeImport('ambiguous', false)).execute(args)).status, 'denied');
    const refused = await makeImport('refused');
    await refused.execute(args);
    const refusedId = await pending();
    await service.decideWrite(ctx, refusedId, false);
    await assert.rejects(service.decideWrite(ctx, refusedId, true));
    assert.equal(await imported(), 0);
    const generated = await makeImport('generated');
    assert.equal((await generated.execute(args)).status, 'pending');
    const proposal = (await repo.list(owner, 'rev')).find(b => b.status === 'pending')!;
    assert.equal(proposal.requestId, 'turn');
    assert.equal(proposal.steps[0].estimate, 201);
    assert.equal(proposal.steps[0].params.length, 402);
    const firstEmail = proposal.steps[0].params[1];
    assert.equal(await imported(), 0);
    await service.decideWrite(ctx, proposal.id, true);
    await assert.rejects(service.decideWrite(ctx, proposal.id, true));
    assert.equal(await imported(), 201);
    assert.ok((await driver.query<{ email: string }>('SELECT email FROM ' + importTable)).rows.some(row => row.email === firstEmail));
    assert.ok(audit.some(row => row.includes('import') && row.includes(importTable)));
    assert.ok(audit.every(row => !row.includes(String(firstEmail))));
    assert.equal((await (await makeImport('changed')).execute(args)).status, 'pending');
    const changed = await pending();
    await driver.query('ALTER TABLE ' + importTable + ' ADD COLUMN note VARCHAR(32)');
    assert.equal((await service.decideWrite(ctx, changed, true)).status, 'failed');
    const failedImport = (await repo.list(owner, 'rev')).find(batch => batch.id === changed)!.steps[0];
    assert.equal(failedImport.notSubmitted, true);
    assert.equal(failedImport.reason, 'metadata');
    assert.deepEqual(await repo.editableRequestIds(owner, 'rev', ['turn']), [], 'a successful sibling blocks editing the whole turn');
    assert.equal(await imported(), 201);
    assert.equal((await propose('reject')).status, 'pending');
    assert.equal(await count(), 0);
    const rejected = await pending();
    await service.decideWrite(ctx, rejected, false);
    await assert.rejects(service.decideWrite(ctx, rejected, true));
    const receipt = (await refresh()).batches.find(batch => batch.id === rejected)!;
    assert.deepEqual(receipt.steps, []);
    assert.equal(receipt.rejectedSummary?.[0].kind, 'insert');
    assert.ok(receipt.rejectedSummary?.[0].table.includes(table));
    assert.equal((await refresh(false)).batches.find(batch => batch.id === rejected)?.rejectedSummary, undefined);
    const revoked = await writeStatus(ctx, undefined, async (...input) => ({ ...(await resolveAccess(...input)), targets: [] }));
    const hidden = revoked.batches.find(batch => batch.id === rejected)!;
    assert.equal(hidden.rejectedSummary, undefined);
    assert.equal(hidden.connection, '');
    assert.equal(hidden.database, '');
    assert.equal(JSON.stringify(revoked.batches).includes(importTable), false);
    assert.equal(await count(), 0);
    assert.equal((await propose('expire')).status, 'pending');
    const expired = await pending();
    await f.database
        .update(schema.workWriteBatches)
        .set({ updatedAt: new Date(Date.now() - 16 * 60_000) })
        .where(eq(schema.workWriteBatches.id, expired));
    await assert.rejects(service.decideWrite(ctx, expired, true));
    assert.equal((await repo.list(owner, 'rev')).find(b => b.id === expired)?.status, 'expired');
    assert.equal(await count(), 0);
    assert.equal((await propose('one')).status, 'pending');
    const id = await pending();
    const both = await Promise.allSettled([service.decideWrite(ctx, id, true), service.decideWrite(ctx, id, true)]);
    assert.equal(both.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(await count(), 100);
    assert.equal((await propose('one')).status, 'duplicate');
    assert.equal(await count(), 100);
    assert.ok(audit.some(value => value.includes('INSERT INTO')));
    assert.ok(audit.every(value => !value.includes('sensitive-value')));
    assert.equal((await propose('stale')).status, 'pending');
    const stale = await pending();
    const oldTool = await makeImport('late');
    await repo.save({ ...access, mode: 'read', revision: 'read' }, 'rev');
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'turn'), null);
    await assert.rejects(service.decideWrite(ctx, stale, true));
    assert.equal((await oldTool.execute(args)).status, 'unavailable');
    assert.equal(await imported(), 201);
    await repo.save({ ...access, mode: 'full', revision: 'full' }, 'read');
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'turn', undefined, true), null, 'explicit approval must not receive an automatic grant');
    assert.equal((await repo.session(owner))?.mode, 'full', 'a one-turn restriction never changes the saved mode');
    await assert.rejects(service.decideWrite(ctx, stale, true));
    assert.equal(await count(), 100);
    const automatic = await makeImport('automatic');
    const concurrent = await Promise.all([automatic.execute(args), automatic.execute(args)]);
    assert.ok(concurrent.every(result => result.status === 'success'));
    assert.match(automatic.writeAnswer() ?? '', /201/);
    assert.equal(automatic.hasWriteReceipt(), true);
    assert.equal(await imported(), 402);
    assert.equal((await (await makeImport('automatic')).execute(args)).status, 'duplicate');
    assert.equal(await imported(), 402);
    const index = { kind: 'createIndex', index: 'customer_name', table, columns: ['name'] };
    assert.equal((await propose('partial', [index, index])).status, 'failed');
    assert.equal(await count(), 200);
    const partial = (await repo.list(owner, 'full')).find(row => row.status === 'failed');
    assert.deepEqual(
        partial?.steps.map(s => s.status),
        ['success', 'success', 'failed'],
    );
    assert.equal(partial?.steps[0].affected, 100);
    assert.equal(partial?.steps[2].notSubmitted, undefined);
    assert.deepEqual(partial?.steps[0].params, []);
    const run = driver.queryWithContext.bind(driver);
    driver.queryWithContext = async (sql, options) => {
        await run(sql, options);
        throw new Error('Connection lost after commit.');
    };
    assert.equal((await propose('timeout', [index])).status, 'unknown');
    assert.equal((await propose('timeout')).status, 'duplicate');
    assert.equal(await count(), 300);
    driver.queryWithContext = run;
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'bad-edit', undefined, true, 'turn'), null);
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'bad-edit', undefined, true, 'unknown'), null);
    assert.equal((await repo.session(owner)).requestId, 'turn');

    // A preflight failure, in contrast to an uncertain submit, is safe to edit.
    const source = await f.start('preflight');
    await service.prepareWorkWriteTurn(ctx, 'preflight');
    const sourceBatch = await repo.propose({
        id: 'stale-metadata',
        sessionId: owner.sessionId,
        requestId: 'preflight',
        workId: source.workId,
        messageId: 'source-message',
        revision: 'full',
        connectionId: 'connection',
        connection: 'test',
        target: 'key',
        database,
        steps: [{ kind: 'insert', table, sql: 'INSERT INTO ' + table + ' (id) VALUES (404)', params: [], check: { sql: 'SELECT 0 AS current_value', params: [], expected: '1' } }],
        status: 'pending',
    });
    assert.ok(sourceBatch);
    assert.equal((await service.decideWrite(ctx, sourceBatch.id, true, 'full')).status, 'failed');
    assert.deepEqual(await repo.editableRequestIds(owner, 'full', ['preflight']), ['preflight']);
    assert.deepEqual((await refresh()).editableRequestIds, ['preflight']);
    assert.deepEqual((await refresh(false)).editableRequestIds ?? [], []);
    assert.equal(await count(), 300);
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'edit', { mode: 'ask' }, true, 'preflight'), null);
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'edit', { mode: 'full', policyRevision: 'old' }, true, 'preflight'), null);
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'edit', { mode: 'full', targets: ['stale'] }, true, 'preflight'), null);
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'preflight', undefined, true, 'preflight'), null);
    const edit = await f.start('edit');
    const edited = (await service.prepareWorkWriteTurn(ctx, 'edit', { mode: 'full' }, true, 'preflight'))?.(edit.workId, 'edited-message');
    assert.equal(edited?.grant.mode, 'ask');
    assert.equal((await repo.session(owner)).mode, 'full');
    assert.equal((await repo.session(owner)).approvalOnlyRequestId, 'edit');
    const { assertWorkFindingsWrite } = await import('@/lib/server/work-write-turn');
    await assert.rejects(assertWorkFindingsWrite(f.db, owner, 'edit'));
    const editedInput = { connectionId: 'connection', database, operations: [{ kind: 'insert', table, columns: ['id', 'name'], rows: [[555, 'edited']] }] };
    assert.equal((await edited!.database!.execute(editedInput)).status, 'pending');
    const editedBatch = (await repo.list(owner, 'full')).find(batch => batch.requestId === 'edit')!;
    assert.equal(editedBatch.approvalOnly, true);
    const reloaded = await refresh();
    assert.equal(reloaded.mode, 'full');
    assert.equal(reloaded.approvalOnlyRequestId, 'edit');
    assert.equal(reloaded.batches.find(batch => batch.id === editedBatch.id)?.status, 'pending');
    assert.equal(
        (await refresh(false)).batches.some(batch => batch.id === editedBatch.id),
        false,
    );
    await assert.rejects(service.decideWrite(ctx, editedBatch.id, true, 'full'));
    assert.equal(await count(), 300);
    assert.equal((await service.decideWrite(ctx, editedBatch.id, true)).status, 'success');
    await assert.rejects(service.decideWrite(ctx, editedBatch.id, true));
    assert.equal(await count(), 301);
    const next = await f.start('ordinary');
    const ordinary = (await service.prepareWorkWriteTurn(ctx, 'ordinary'))?.(next.workId, 'next-message');
    assert.equal(ordinary?.grant.mode, 'full');
    assert.equal((await repo.session(owner)).approvalOnlyRequestId, null);
    assert.equal((await ordinary!.database!.execute(editedInput)).status, 'success');
    assert.equal(await count(), 302);
    const events = await f.works.listEvents({ ...scope, workId: turn.workId });
    assert.ok(events.some(event => event.toolName === 'workWrite'));
    assert.ok(!JSON.stringify(events).includes('sensitive-value'));
    await repo.setPolicy('org', { writable: false, allowFull: false });
    await repo.setPolicy('org', { writable: true, allowFull: true });
    assert.equal((await repo.session(owner)).mode, 'read');
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'edit-after-revocation', undefined, true, 'preflight'), null);
    assert.equal(await service.prepareWorkWriteTurn(ctx, 'turn'), null);
});

test('Work full access is independent of SQL targets and local grants expire with their own turn', async () => {
    const { effectiveWriteMode } = await import('@/lib/server/work-write-access');
    const { bindWriteTurn, bridgeWriteTurn, resolveWriteTurn } = await import('@/lib/server/work-write-turn');
    const original = { writable: true, allowFull: true, mode: 'full' as const };
    assert.equal(effectiveWriteMode(original), 'full');
    const { workWriteService } = await import('@/lib/server/work-writes');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest('https://dory.test/api/chat');
    const service = workWriteService(async () => ({
        state: { ...original, revision: 'rev', batches: [] },
        changed: false,
        targets: [],
        plugins: [],
        requestId: 't',
    }));
    const f = await fixture();
    try {
        const writes = (await service.prepareWorkWriteTurn({ ...scope, db: f.db, sessionId: 'chat', req }, 't'))?.('w', 'm');
        assert.equal(writes?.grant.revision, 'rev');
        assert.equal(writes?.database, undefined);
    } finally {
        await f.close();
    }
    assert.equal(effectiveWriteMode({ ...original, allowFull: false }), 'ask');
    assert.equal(effectiveWriteMode({ ...original, writable: false }), 'read');
    const turn = { ...scope, requestId: 't', workId: 'w' };
    const abort = new AbortController();
    const tool = { grant: { mode: 'ask' as const, revision: 'rev', req }, database: { description: 'test', execute: async () => ({}) } };
    bindWriteTurn(turn, tool, abort.signal);
    const grant = bridgeWriteTurn(scope, turn)?.writeGrant;
    assert.ok(grant);
    assert.equal(resolveWriteTurn(turn, null), undefined);
    assert.equal(resolveWriteTurn({ ...turn, userId: 'other' }, grant), undefined);
    assert.equal(resolveWriteTurn(turn, grant), tool);
    abort.abort();
    assert.equal(resolveWriteTurn(turn, grant), undefined);
});

test('Work tool schemas keep Unicode identifier checks local to the server', async () => {
    const { asSchema } = await import('ai');
    const { workWriteInput, workImportInput } = await import('@dory/drivers/work-writes');
    const { directWorkChange } = await import('@/lib/server/work-change');
    const change = directWorkChange('向 contacts 表插入一条记录，code 为 7');
    assert.ok(change);
    for (const input of [asSchema(workWriteInput), asSchema(workImportInput), asSchema(change.schema)]) {
        const schema = await input.jsonSchema;
        assert.equal(schema.type, 'object');
        assert.doesNotMatch(JSON.stringify(schema), /\\p\{/);
    }

    const insert = (column: string) => ({
        connectionId: 'local',
        database: 'main',
        operations: [{ kind: 'insert', table: '客户资料', columns: [column], rows: [['小林']] }],
    });
    assert.equal(workWriteInput.safeParse(insert('姓名')).success, true);
    assert.equal(workImportInput.safeParse({ table: '客户资料', count: 10 }).success, true);
    for (const invalid of ['1姓名', '客户.姓名', '姓名";', '名'.repeat(64)]) {
        assert.equal(workWriteInput.safeParse(insert(invalid)).success, false);
        assert.equal(workImportInput.safeParse({ table: invalid, count: 10 }).success, false);
    }
});

test('Work random imports require a direct request and an exact count', async () => {
    const { randomImportRequest, requestedInsertCount } = await import('@/lib/server/work-import');
    const sample = '往customers表里面随机导入100条数据';
    assert.deepEqual(randomImportRequest(sample), { table: 'customers', count: 100 });
    assert.deepEqual(randomImportRequest('Insert 100 random rows into customers'), { table: 'customers', count: 100 });
    for (const text of ['不要' + sample, '帮我写 SQL ' + sample, sample + '，只生成 SQL', '示例：' + sample, 'import customers.csv']) assert.equal(randomImportRequest(text), null);
    assert.equal(requestedInsertCount('往customers表里面随机导入100条数据，请用真实名字'), 100);
});

test('Direct Work writes bind one explicit operation to its table, schema, values and condition', async () => {
    const { directWorkChange } = await import('@/lib/server/work-change');
    const requests = [
        ['向 contacts 表插入一条记录，code 为 7，name 为 Amy', { kind: 'insert', columns: ['code', 'name'], rows: [[7, 'Amy']] }],
        ['将 contacts 表中 code 等于 7 的 name 修改为 Amy', { kind: 'update', where: [{ column: 'code', value: 7 }], set: [{ column: 'name', value: 'Amy' }] }],
        ['删除 contacts 表中 code = 7 的行', { kind: 'delete', where: [{ column: 'code', value: 7 }] }],
        [
            '创建 contacts 表，包含 code INT 和 name VARCHAR(40)',
            {
                kind: 'createTable',
                columns: [
                    { name: 'code', type: 'integer' },
                    { name: 'name', type: 'varchar', length: 40 },
                ],
            },
        ],
        ['给 contacts 表添加 note 列，类型为 TEXT', { kind: 'addColumn', column: { name: 'note', type: 'text' } }],
        ['把 contacts 表中的 name 字段改名为 label', { kind: 'renameColumn', column: 'name', to: 'label' }],
        ['将 contacts 表 name 列扩长到 VARCHAR(100)', { kind: 'widenColumn', column: 'name', length: 100 }],
        ['给 contacts 表的 name 列创建索引 by_name', { kind: 'createIndex', columns: ['name'], index: 'by_name' }],
        ['把 contacts 表中的 by_name 索引重命名为 by_label', { kind: 'renameIndex', index: 'by_name', to: 'by_label' }],
    ] as const;
    for (const [text, op] of requests) {
        const change = directWorkChange(text);
        assert.ok(change, text);
        const parsed = change.schema.parse({ ...op, table: 'contacts' });
        for (const schema of ['', null]) assert.deepEqual(change.schema.parse({ ...op, table: 'contacts', schema }), parsed);
        assert.equal(change.schema.safeParse({ ...op, table: 'contacts', schema: 'elsewhere' }).success, false);
        assert.equal(change.matches(parsed, 'demo'), true);
        assert.equal(change.matches({ ...parsed, schema: 'demo' }, 'demo'), true);
        assert.equal(change.matches({ ...parsed, schema: 'elsewhere' }, 'demo'), false);
        assert.equal(change.matches({ ...parsed, table: 'wrong' }, 'demo'), false);
        assert.equal(directWorkChange('不要' + text), null);
        assert.equal(directWorkChange(text + '，只给 SQL'), null);
    }
    const update = directWorkChange(requests[1][0])!;
    assert.equal(update.matches({ kind: 'update', table: 'contacts', where: [{ column: 'code', value: 8 }], set: [{ column: 'name', value: 'Amy' }] }, 'demo'), false);
    assert.equal(update.matches({ kind: 'update', table: 'contacts', where: [{ column: 'code', value: 7 }], set: [{ column: 'name', value: 'my' }] }, 'demo'), false);
    assert.equal(directWorkChange('删除 contacts 表中的所有数据'), null);
    assert.equal(directWorkChange('删除 contacts 表中 code = 7 且 active = 0 的记录'), null);
});

test('Work plugin discovery and reads are scoped, writes use the persisted approval only once', async t => {
    const runtime = process.env.DORY_RUNTIME;
    const descriptors = ['connected', 'send'].map(key => [key, Object.getOwnPropertyDescriptor(process, key)] as const);
    t.after(() => {
        if (runtime === undefined) delete process.env.DORY_RUNTIME;
        else process.env.DORY_RUNTIME = runtime;
        for (const [key, descriptor] of descriptors) {
            if (descriptor) Object.defineProperty(process, key, descriptor);
            else Reflect.deleteProperty(process, key);
        }
    });
    process.env.DORY_RUNTIME = 'desktop';
    const f = await fixture(true);
    t.after(f.close);
    const { workWriteService } = await import('@/lib/server/work-writes');
    const { pluginWriteTargets } = await import('@/lib/server/apps/work-agent');
    const { NextRequest } = await import('next/server');
    const owner = { ...scope, sessionId: 'chat' };
    const ctx = { ...owner, db: f.db, req: new NextRequest('http://localhost/api/chat') };
    const connectionId = 'app_notes';
    const method = 'workWrite_add';
    const source = { id: connectionId, name: 'Notes', appId: 'test.notes', driverId: 'notes', revision: 'a'.repeat(64), writable: true };
    const changes: unknown[] = [];
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
    Object.defineProperty(process, 'send', {
        configurable: true,
        value: ({ id, input }: { id: string; input: import('@dory/app-host/work-agent').PluginRequest }) => {
            let result: unknown;
            if (input.operation === 'list') result = [source, { ...source, id: 'app_unselected' }];
            else {
                assert.equal(input.connectionId, connectionId);
                if (input.operation === 'describe') result = { read: [{ method: 'query' }], write: [{ method }, { method: 'insert' }] };
                if (input.operation === 'read') result = { data: ['notes'] };
                if (input.operation === 'verify') {
                    assert.equal(input.revision, source.revision);
                    assert.deepEqual(input.call, changes.at(-1));
                    result = { verdict: 'matched' };
                }
                if (input.operation === 'write') {
                    assert.equal(input.revision, source.revision);
                    changes.push(input.call);
                    result = { affected: 1 };
                }
            }
            queueMicrotask(() => process.emit('message', { type: 'dory:plugin-result', id, result }, undefined));
        },
    });
    const sdk = f.makeAnalysis('plugin-turn', undefined, [connectionId]);
    assert.equal(sdk.tools.sqlRunner, undefined);
    const read = sdk.tools.pluginSource!.execute!;
    const list = (await read({ operation: 'list' }, call('plugin-list'))) as { connections: unknown[] };
    assert.deepEqual(list.connections, [{ connectionId, name: 'Notes', driverId: 'notes' }]);
    const data = (await read({ operation: 'read', connectionId, method: 'listTables' }, call('plugin-tables'))) as { data: unknown };
    assert.deepEqual(data.data, ['notes']);
    await assert.rejects(async () => read({ operation: 'read', connectionId: 'app_unselected', method: 'listTables' }, call('outside')), /outside/);
    await assert.rejects(async () => read({ operation: 'read', connectionId, method }, call('write-as-read')));
    const turn = await f.start('plugin-turn', [connectionId]);
    const repo = f.chat.writes;
    const access = { ...scope, sourceScope: null, isMember: true, permissions: getOrganizationPermissionMap('owner') };
    const service = workWriteService(async () => {
        const session = await repo.session(owner);
        return {
            state: { mode: session.mode, revision: session.revision, approvalOnlyRequestId: session.approvalOnlyRequestId, writable: true, allowFull: true, batches: [] },
            requestId: 'plugin-turn',
            changed: false,
            targets: [],
            plugins: (await pluginWriteTargets(f.db, access, [connectionId])).map(target => ({ ...target, key: target.revision })),
        };
    });
    const grant = { ...owner, requestId: 'plugin-turn', policyRevision: 'default', targets: [source.revision] };
    await repo.save({ ...grant, revision: 'ask', mode: 'ask' });
    const prepare = async (messageId: string) => (await service.prepareWorkWriteTurn(ctx, 'plugin-turn'))?.(turn.workId, messageId).plugin;
    const tool = (await prepare('first'))!;
    const input = { connectionId, method, args: '{"value":42}' };
    assert.equal((await tool.execute({ ...input, method: 'workWrite_unknown' })).status, 'unavailable');
    assert.equal((await tool.execute(input)).status, 'pending');
    const duplicate = await tool.execute(input);
    assert.equal(duplicate.status, 'duplicate');
    assert.equal('originalStatus' in duplicate && duplicate.originalStatus, 'pending');
    assert.equal(changes.length, 0);
    const [batch] = await repo.list(owner, 'ask');
    assert.equal('id' in duplicate && duplicate.id, batch.id);
    assert.deepEqual(batch.steps[0].params, [input.args]);
    assert.equal((await service.decideWrite(ctx, batch.id, true)).status, 'success');
    await assert.rejects(service.decideWrite(ctx, batch.id, true));
    assert.deepEqual(changes, [{ method: 'invoke', params: { method, args: { value: 42 } } }]);
    const [completed] = await repo.list(owner, 'ask');
    assert.deepEqual(completed.steps[0].params, []);
    assert.equal(completed.steps[0].verification?.status, 'matched');
    await (await prepare('second'))!.execute(input);
    source.revision = 'b'.repeat(64);
    const stale = (await repo.list(owner, 'ask')).find(b => b.status === 'pending')!;
    assert.equal((await service.decideWrite(ctx, stale.id, true)).status, 'failed');
    assert.equal(changes.length, 1);
    await repo.save({ ...grant, revision: 'full', mode: 'full' }, 'ask');
    assert.equal((await (await prepare('third'))!.execute(input)).status, 'success');
    assert.equal(changes.length, 2);
    const staleGrant = (await prepare('stale-full'))!;
    await repo.save({ ...grant, revision: 'full', mode: 'full', approvalOnlyRequestId: grant.requestId }, 'full');
    assert.equal((await staleGrant.execute(input)).status, 'unavailable');
    assert.equal((await (await prepare('edited'))!.execute(input)).status, 'pending');
    const edited = (await repo.list(owner, 'full')).find(batch => batch.status === 'pending')!;
    assert.equal(edited.approvalOnly, true);
    await assert.rejects(service.decideWrite(ctx, edited.id, true, 'full'));
    assert.equal(changes.length, 2);
    await repo.save({ ...grant, revision: 'read', mode: 'read' }, 'full');
    await assert.rejects(service.decideWrite(ctx, edited.id, true));
    assert.equal(changes.length, 2);
    assert.equal(await prepare('last'), undefined);

    await repo.save({ ...grant, revision: 'records', mode: 'ask' }, 'read');
    const records = (await prepare('records'))!;
    const insert = { connectionId, method: 'insert', args: JSON.stringify({ table: 'notes', id: 'n1', values: { value: 42 } }) };
    assert.equal((await records.execute({ ...insert, args: '{"table":"notes","values":{"value":42}}' })).status, 'unavailable');
    assert.equal((await records.execute(insert)).status, 'pending');
    const [pending] = await repo.list(owner, 'records');
    assert.equal(pending.steps[0].table, 'notes');
    assert.equal(changes.length, 2);
    assert.equal((await service.decideWrite(ctx, pending.id, true)).status, 'success');
    assert.deepEqual(changes.at(-1), { method: 'insert', params: JSON.parse(insert.args) });
    const [verified] = await repo.list(owner, 'records');
    assert.equal(verified.steps[0].verification?.status, 'matched');
    await assert.rejects(service.decideWrite(ctx, pending.id, true));

    // This driver opts out of automatic execution even when the Work turn has full access.
    Object.assign(source, { mutations: { approval: 'always' }, revision: 'c'.repeat(64) });
    await repo.save({ ...grant, targets: [source.revision], revision: 'review', mode: 'full' }, 'records');
    const before = changes.length;
    const reviewed = (await prepare('review'))!;
    assert.equal((await reviewed.execute(insert)).status, 'pending');
    assert.equal(changes.length, before);
    const proposal = (await repo.list(owner, 'review')).find(row => row.status === 'pending')!;
    assert.equal((await service.decideWrite(ctx, proposal.id, true)).status, 'success');
    assert.equal(changes.length, before + 1);
    await assert.rejects(service.decideWrite(ctx, proposal.id, true));
});

test('vector evidence binds actual Knowledge use, distinguishes a ranked scope and rejects replay of transient samples', async t => {
    const runtime = process.env.DORY_RUNTIME;
    const descriptors = ['connected', 'send'].map(key => [key, Object.getOwnPropertyDescriptor(process, key)] as const);
    t.after(() => {
        if (runtime === undefined) delete process.env.DORY_RUNTIME;
        else process.env.DORY_RUNTIME = runtime;
        for (const [key, descriptor] of descriptors) {
            if (descriptor) Object.defineProperty(process, key, descriptor);
            else Reflect.deleteProperty(process, key);
        }
    });
    process.env.DORY_RUNTIME = 'desktop';
    const f = await fixture();
    t.after(f.close);
    const connectionId = 'app_vectors',
        requestId = 'vector-turn';
    await f.db.knowledge.registerSnapshotSource(scope.organizationId, { id: connectionId, name: 'Catalog', driverId: 'lancedb' });
    const model = await f.db.knowledge.createModel({ ...scope, name: 'Products', connectionIds: [connectionId] });
    const doc = await f.db.knowledge.createKnowledgeSource({
        ...scope,
        knowledgeModelId: model.id,
        connectionId,
        fileName: 'Relevance.md',
        contentText: 'Rank by cosine distance.',
    });
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
    let calls = 0;
    Object.defineProperty(process, 'send', {
        configurable: true,
        value: ({ id, type, input }: { id: string; type: string; input: unknown }) => {
            assert.equal(type, 'dory:lance-read');
            assert.doesNotMatch(JSON.stringify(input), /usedKnowledgeRefs|knowledgeNotUsedReason|Relevance/);
            calls++;
            const rows = [
                { row: { title: 'Jacket' }, rowId: '1', distance: 0.1 },
                { row: { title: 'Coat' }, rowId: '2', distance: 0.3 },
            ];
            const result = { data: { table: 'catalog', version: 12, mode: 'vector', metric: 'cosine', path: 'index', rows, rowCount: rows.length } };
            queueMicrotask(() => process.emit('message', { type: 'dory:lance-result', id, result }, undefined));
        },
    });
    const sdk = f.makeAnalysis(requestId, undefined, [connectionId], undefined, false, undefined, model.id);
    const ref = 'dory://knowledge/' + model.id + '/sources/' + doc.id;
    assert.equal((await sdk.readInitialKnowledge(ref)).state, 'output-available');
    const read = sdk.tools.lanceDB!.execute!;
    const input = { connectionId, operation: 'search', table: 'catalog', vectorColumn: 'embedding', rowId: '8', metric: 'cosine', topK: 2 };
    const claim = { ref, sourceVersion: 1, reason: 'Use cosine distance for ranking.' };
    await assert.rejects(async () => read({ ...input, usedKnowledgeRefs: [{ ...claim, sourceVersion: 2 }] }, call('invalid-version')));
    assert.equal(calls, 0);
    const ranked = await read({ ...input, usedKnowledgeRefs: [claim] }, call('ranked'));
    const result = z
        .object({ artifactId: z.string(), resultSetId: z.string(), appliedKnowledge: z.array(z.object({ ref: z.string(), artifactId: z.string() })), limited: z.literal(false) })
        .parse(ranked);
    assert.deepEqual(result.appliedKnowledge, [{ ref, artifactId: result.artifactId }]);
    const saved = await f.db.resultSets.readRows({ ...scope, resultSetId: result.resultSetId });
    assert.equal(saved.pluginSource?.method, 'vector');
    assert.equal(saved.pluginSource?.scope, 'topK');
    assert.equal(saved.pluginSource?.topK, 2);
    assert.equal(saved.pluginSource?.approximate, true);
    assert.equal(saved.pluginSource?.replayable, false);
    assert.equal(await f.db.resultSets.pluginReplay({ ...scope, resultSetId: result.resultSetId }), null);
    assert.deepEqual(saved.rows[0], { title: 'Jacket', rowId: '1', distance: 0.1, rank: 1 });
    const incomplete = await read({ ...input, topK: 100 }, call('insufficient'));
    const partial = z.object({ limited: z.literal(true), pluginSource: z.object({ scope: z.literal('partial') }), appliedKnowledge: z.undefined().optional() }).parse(incomplete);
    assert.equal(partial.appliedKnowledge, undefined);
    const persist = f.db.resultSets.persistPluginResult.bind(f.db.resultSets);
    t.mock.method(f.db.resultSets, 'persistPluginResult', async (snapshot: Parameters<typeof persist>[0]) => ({
        ...(await persist(snapshot)),
        dataAvailability: 'preview-only' as const,
        storageLimitApplied: true,
    }));
    const preview = await read(input, call('preview-only'));
    z.object({
        limited: z.literal(true),
        limitReason: z.literal('storage'),
        dataAvailability: z.literal('preview-only'),
        pluginSource: z.object({ scope: z.literal('topK') }),
    }).parse(preview);
    const { appliedFromEvents } = await import('@/lib/agent-runs/applied-knowledge');
    const { workId } = await f.start(requestId, [connectionId], undefined, model.id);
    const used = appliedFromEvents(await f.works.listEvents({ ...scope, workId }), workId);
    assert.deepEqual(
        used.map(item => item.artifactId),
        [result.artifactId],
    );
});

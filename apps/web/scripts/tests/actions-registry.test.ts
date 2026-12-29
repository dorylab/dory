import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

import {
    ActionError,
    ActionRegistry,
    actionRequiresConfirmationForActor,
    assertActionAllowed,
    buildActionManifest,
    defineAction,
    executeAction,
    getActionAvailability,
    listMcpActions,
} from '@dory/actions';
import type { ActionActorType, ActionAuditRecord, ActionContext, ActionId } from '@dory/actions';
import type { WebActionServices } from '@/lib/actions/server/types';
import { getOrganizationPermissionMap } from '@/lib/auth/organization-ac';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = {
    id: serverOnlyPath,
    filename: serverOnlyPath,
    loaded: true,
    exports: {},
} as NodeJS.Module;

const { webActionRegistry } = await import('@/lib/actions/server/registry');
const { agentActionPolicies, getAgentActionPolicy } = await import('@/lib/actions/server/agent-policy');
const { getPublicDoryMcpTools } = await import('@/lib/server/mcp/facade-tools');

const permissions = getOrganizationPermissionMap('member');

function context(scopes: string[] = ['connections:read']): ActionContext {
    return {
        organizationId: 'org',
        userId: 'user',
        access: {
            isMember: true,
            permissions,
        },
        actor: {
            type: 'mcp',
            scopes,
        },
        services: {},
    };
}

function roleContext(
    role: 'viewer' | 'member' | 'admin' | 'owner',
    actorType: ActionActorType = 'user',
    scopes: string[] = ['connections:read', 'schema:read', 'query:read', 'query:write', 'tabs:read', 'tabs:write', 'saved_queries:read', 'saved_queries:write', 'analysis:run'],
): ActionContext {
    return {
        organizationId: 'org',
        userId: 'user',
        access: {
            isMember: true,
            role,
            permissions: getOrganizationPermissionMap(role),
        },
        actor: {
            type: actorType,
            scopes,
            id: actorType === 'mcp' ? 'token' : 'user',
        },
        services: {},
    };
}

async function assertAllowed(actionId: ActionId, ctx: ActionContext, input: unknown = {}) {
    const action = webActionRegistry.get(actionId);
    assert.ok(action, `Expected action ${actionId} to be registered.`);
    await assertActionAllowed(ctx, action, input, { confirmationToken: 'confirm' });
}

async function assertDenied(actionId: ActionId, ctx: ActionContext, pattern: RegExp, input: unknown = {}) {
    const action = webActionRegistry.get(actionId);
    assert.ok(action, `Expected action ${actionId} to be registered.`);
    await assert.rejects(() => assertActionAllowed(ctx, action, input, { confirmationToken: 'confirm' }), pattern);
}

function testAction(overrides: Partial<Parameters<typeof defineAction>[0]> = {}) {
    return defineAction({
        id: 'connection.list',
        version: 1,
        domain: 'connection',
        kind: 'query',
        risk: 'read',
        inputSchema: z.object({}),
        outputSchema: z.object({ ok: z.boolean() }),
        permission: {
            organization: [],
            scopes: [],
        },
        exposure: {
            actors: ['mcp'],
        },
        audit: {},
        handler: () => ({ ok: true }),
        ...overrides,
    } as any);
}

test('instance diagnostics requires monitoring and source read access and is user-only', async () => {
    const id = 'schema.getMySqlInstanceDiagnostics';
    const input = { connectionId: 'dev' };
    const owner = roleContext('owner', 'user', ['read']);
    owner.runtime = 'web';
    const access = { ...owner.access, sourceScope: { read: ['dev'], write: [] } };
    await assertAllowed(id, { ...owner, access }, input);
    await assertDenied(id, { ...owner, access }, /Data source access denied/, { connectionId: 'other' });
    for (const resource of ['monitoring', 'connection'] as const) {
        const permissions = { ...access.permissions, [resource]: { ...access.permissions[resource], read: false } };
        await assertDenied(id, { ...owner, access: { ...access, permissions } }, new RegExp(`Missing permission ${resource}:read`), input);
    }
    await assertDenied(id, roleContext('owner', 'agent', ['read']), /Actor type/, input);
    assert.equal(webActionRegistry.get(id)?.inputSchema.safeParse({ ...input, sql: 'SELECT 1' }).success, false);
});

test('execution plan is user-only and requires SQL, data and source read access', async () => {
    const input = { connectionId: 'dev', sql: 'SELECT 1' };
    const member = roleContext('member', 'user', ['read']);
    member.runtime = 'web';
    const readable = { ...member, access: { ...member.access, sourceScope: { read: ['dev'], write: [] } } };
    await assertAllowed('query.explain', readable, input);
    await assertDenied('query.explain', readable, /Data source access denied/, { ...input, connectionId: 'other' });
    await assertDenied('query.explain', roleContext('owner', 'agent', ['read']), /Actor type/, input);
    for (const resource of ['sql', 'data'] as const) {
        const permissions = { ...readable.access.permissions, [resource]: { ...readable.access.permissions[resource], read: false } };
        await assertDenied('query.explain', { ...readable, access: { ...readable.access, permissions } }, new RegExp(`Missing permission ${resource}:read`), input);
    }
});

test('table data comparison requires both readable sources and never requires target writes', async () => {
    const input = { source: { connectionId: 'dev', database: 'app', table: 'orders' }, target: { connectionId: 'prod', database: 'app', table: 'orders' } };
    const member = roleContext('member', 'user', ['read']);
    member.runtime = 'web';
    for (const id of ['comparison.dataPlan', 'comparison.dataRun'] as const) {
        await assertAllowed(id, { ...member, access: { ...member.access, sourceScope: { read: ['dev', 'prod'], write: [] } } }, input);
        for (const readable of [['dev'], ['prod']]) {
            await assertDenied(id, { ...member, access: { ...member.access, sourceScope: { read: readable, write: [] } } }, /Data source access denied/, input);
        }
        await assertDenied(id, { ...member, access: { ...member.access, permissions: { ...member.access.permissions, data: { read: false } } } }, /Missing permission data:read/, input);
        await assertDenied(id, roleContext('owner', 'agent', ['read']), /Actor type/, input);
    }
});

test('analysis actions enforce the device data source and the Web role independently', async () => {
    for (const id of ['ai.tableSummary', 'ai.resultInsights'] as const) {
        const web = roleContext('member');
        web.runtime = 'web';
        await assertAllowed(id, web);
        await assertDenied(id, { ...web, access: { ...web.access, isMember: false } }, /Missing permission/);
        const readDenied = { ...web.access.permissions, workspace: { ...web.access.permissions.workspace, read: false } };
        await assertDenied(id, { ...web, access: { ...web.access, permissions: readDenied } }, /Missing permission workspace:read/);

        const device = {
            ...web,
            runtime: 'desktop' as const,
            services: { db: { connections: { getById: async (org: string, source: string) => org === 'org' && source === 'local' } } },
        };
        await assertAllowed(id, device, { connectionId: 'local' });
        await assertDenied(id, device, /Data source access/, { connectionId: 'other' });
        await assertDenied(id, { ...device, currentConnectionId: 'other' }, /Data source access/, { connectionId: 'local' });
        await assertDenied(id, { ...device, access: { ...device.access, permissions: { ...device.access.permissions, data: { read: false } } } }, /Data source access/, {
            connectionId: 'local',
        });
        await assertDenied(id, { ...device, actor: { ...device.actor, metadata: { allowedConnectionIds: [] } } }, /Data source access/, { connectionId: 'local' });
    }
});

test('registry rejects duplicate action ids', () => {
    const registry = new ActionRegistry();
    const action = testAction();

    registry.register(action);
    assert.throws(() => registry.register(action), /Duplicate action id/);
});

test('registry requires output schemas and actor exposure', () => {
    const registry = new ActionRegistry();
    assert.throws(
        () =>
            registry.register({
                ...testAction(),
                outputSchema: undefined,
            } as any),
        /output schema/,
    );
    assert.throws(
        () =>
            registry.register({
                ...testAction(),
                exposure: { actors: [] },
            } as any),
        /actor exposure/,
    );
});

test('executeAction validates input and channel scopes', async () => {
    const registry = new ActionRegistry();
    registry.register(
        defineAction({
            id: 'connection.get',
            version: 1,
            domain: 'connection',
            kind: 'query',
            risk: 'read',
            inputSchema: z.object({ id: z.string().min(1) }),
            outputSchema: z.object({ id: z.string() }),
            permission: {
                scopes: ['connections:read'],
            },
            exposure: {
                actors: ['mcp'],
            },
            audit: {},
            handler: (_ctx, input) => ({ id: input.id }),
        }),
    );

    await assert.rejects(() => executeAction(registry, context([]), 'connection.get', { id: 'conn' }), /Missing action scope/);
    await assert.rejects(() => executeAction(registry, context(), 'connection.get', { id: '' }), /Invalid input/);
    assert.deepEqual((await executeAction(registry, context(), 'connection.get', { id: 'conn' })).data, { id: 'conn' });
});

test('executeAction applies actor projection schemas', async () => {
    const registry = new ActionRegistry();
    registry.register(
        defineAction({
            id: 'connection.list',
            version: 1,
            domain: 'connection',
            kind: 'query',
            risk: 'read',
            inputSchema: z.object({}),
            outputSchema: z.object({
                connections: z.array(z.object({ id: z.string(), secret: z.string() })),
            }),
            permission: {
                scopes: ['connections:read'],
            },
            exposure: {
                actors: ['mcp'],
                projections: {
                    mcp: {
                        schema: z.object({
                            connections: z.array(z.object({ id: z.string() })),
                        }),
                        project: output => ({
                            connections: output.connections.map(connection => ({ id: connection.id })),
                        }),
                    },
                },
            },
            audit: {},
            handler: () => ({ connections: [{ id: 'conn', secret: 'hidden' }] }),
        }),
    );

    assert.deepEqual((await executeAction(registry, context(), 'connection.list', {})).data, { connections: [{ id: 'conn' }] });
});

test('executeAction writes denied action audit events', async () => {
    const registry = new ActionRegistry();
    registry.register(
        defineAction({
            id: 'connection.get',
            version: 1,
            domain: 'connection',
            kind: 'query',
            risk: 'read',
            inputSchema: z.object({ id: z.string().min(1) }),
            outputSchema: z.object({ id: z.string() }),
            permission: {
                scopes: ['connections:read'],
            },
            exposure: {
                actors: ['mcp'],
            },
            audit: {
                allowInputFields: ['id'],
            },
            handler: (_ctx, input) => ({ id: input.id }),
        }),
    );
    const events: unknown[] = [];

    await assert.rejects(
        () =>
            executeAction(
                registry,
                {
                    ...context([]),
                    audit: {
                        record: event => {
                            events.push(event);
                        },
                    },
                },
                'connection.get',
                { id: 'conn' },
            ),
        /Missing action scope/,
    );

    assert.equal((events[0] as any).status, 'denied');
    assert.equal((events[0] as any).actionId, 'connection.get');
    assert.deepEqual((events[0] as any).redactedInputSummary, { id: 'conn' });
});

test('executeAction returns execution metadata and writes matching audit events', async () => {
    const registry = new ActionRegistry();
    registry.register(
        defineAction({
            id: 'connection.get',
            version: 1,
            domain: 'connection',
            kind: 'query',
            risk: 'read',
            inputSchema: z.object({ id: z.string().min(1) }),
            outputSchema: z.object({ id: z.string() }),
            permission: {
                scopes: ['connections:read'],
            },
            exposure: {
                actors: ['mcp'],
            },
            audit: {
                sourceByActor: {
                    mcp: 'mcp_connection_lookup',
                },
                allowInputFields: ['id'],
            },
            handler: (_ctx, input) => ({ id: input.id }),
        }),
    );
    const events: unknown[] = [];
    const ctx = {
        ...context(),
        requestId: 'request-1',
        actor: {
            ...context().actor,
            id: 'token-1',
        },
        audit: {
            record: (event: ActionAuditRecord) => {
                events.push(event);
            },
        },
    };

    const envelope = await executeAction<{ id: string }>(registry, ctx, 'connection.get', { id: 'conn' });

    assert.deepEqual(envelope.data, { id: 'conn' });
    assert.equal(envelope.execution.actionId, 'connection.get');
    assert.equal(envelope.execution.requestId, 'request-1');
    assert.equal(envelope.execution.actorType, 'mcp');
    assert.equal(envelope.execution.actorId, 'token-1');
    assert.equal(envelope.execution.source, 'mcp_connection_lookup');
    assert.equal(envelope.execution.status, 'success');
    assert.equal(envelope.execution.projection, 'mcp');
    assert.ok(envelope.execution.actionRunId);
    assert.ok(Date.parse(envelope.execution.startedAt));
    assert.ok(Date.parse(envelope.execution.finishedAt));
    assert.ok(envelope.execution.durationMs >= 0);

    assert.equal(events.length, 1);
    const event = events[0] as any;
    assert.equal(event.actionRunId, envelope.execution.actionRunId);
    assert.equal(event.createdAt, envelope.execution.finishedAt);
    assert.equal(event.durationMs, envelope.execution.durationMs);
    assert.equal(event.source, envelope.execution.source);
    assert.deepEqual(event.redactedInputSummary, { id: 'conn' });
});

test('executeAction writes invalid and error audit metadata', async () => {
    const registry = new ActionRegistry();
    registry.register(
        defineAction({
            id: 'connection.get',
            version: 1,
            domain: 'connection',
            kind: 'query',
            risk: 'read',
            inputSchema: z.object({ id: z.string().min(1) }),
            outputSchema: z.object({ id: z.string() }),
            permission: {
                scopes: ['connections:read'],
            },
            exposure: {
                actors: ['mcp'],
            },
            audit: {
                sourceByActor: {
                    mcp: 'mcp_connection_lookup',
                },
                allowInputFields: ['id'],
            },
            handler: (_ctx, input) => {
                throw new ActionError('ACTION_RESOURCE_FORBIDDEN', `failed ${input.id}`);
            },
        }),
    );
    const events: unknown[] = [];
    const ctx = {
        ...context(),
        audit: {
            record: (event: ActionAuditRecord) => {
                events.push(event);
            },
        },
    };

    await assert.rejects(() => executeAction(registry, ctx, 'connection.get', { id: '' }), /Invalid input/);
    await assert.rejects(() => executeAction(registry, ctx, 'connection.get', { id: 'conn' }), /failed conn/);

    assert.equal((events[0] as any).status, 'invalid');
    assert.equal((events[0] as any).errorCode, 'ACTION_INPUT_INVALID');
    assert.equal((events[0] as any).source, 'mcp_connection_lookup');
    assert.ok(Date.parse((events[0] as any).createdAt));

    assert.equal((events[1] as any).status, 'error');
    assert.equal((events[1] as any).errorCode, 'ACTION_RESOURCE_FORBIDDEN');
    assert.equal((events[1] as any).source, 'mcp_connection_lookup');
    assert.ok(Date.parse((events[1] as any).createdAt));
});

test('destructive actions require write scope and confirmation', async () => {
    const registry = new ActionRegistry();
    registry.register(
        defineAction({
            id: 'connection.delete',
            version: 1,
            domain: 'connection',
            kind: 'command',
            risk: 'destructive',
            inputSchema: z.object({ id: z.string() }),
            outputSchema: z.object({ ok: z.boolean() }),
            permission: {
                scopes: ['connections:write'],
                destructive: { requireConfirmation: true },
            },
            exposure: {
                actors: ['mcp'],
            },
            audit: {},
            handler: () => ({ ok: true }),
        }),
    );

    await assert.rejects(() => executeAction(registry, context(['read']), 'connection.delete', { id: 'conn' }), /Missing action scope "connections:write"/);
    await assert.rejects(() => executeAction(registry, context(['write']), 'connection.delete', { id: 'conn' }), /requires confirmation/);
    assert.deepEqual((await executeAction(registry, context(['write']), 'connection.delete', { id: 'conn' }, { confirmationToken: 'confirm' })).data, {
        ok: true,
    });
});

test('write actions must explicitly declare confirmation policy', async () => {
    const registry = new ActionRegistry();
    registry.register(
        defineAction({
            id: 'connection.update',
            version: 1,
            domain: 'connection',
            kind: 'command',
            risk: 'write',
            inputSchema: z.object({ id: z.string() }),
            outputSchema: z.object({ ok: z.boolean() }),
            permission: {
                scopes: ['connections:write'],
            },
            exposure: {
                actors: ['mcp'],
            },
            audit: {},
            handler: () => ({ ok: true }),
        }),
    );

    await assert.rejects(() => executeAction(registry, context(['connections:write']), 'connection.update', { id: 'conn' }), /confirmation policy/);
});

test('write actions honor explicit confirmation policy', async () => {
    const registry = new ActionRegistry();
    registry.register(
        defineAction({
            id: 'connection.update',
            version: 1,
            domain: 'connection',
            kind: 'command',
            risk: 'write',
            inputSchema: z.object({ id: z.string() }),
            outputSchema: z.object({ ok: z.boolean() }),
            permission: {
                scopes: ['connections:write'],
                confirmation: { required: true },
            },
            exposure: {
                actors: ['mcp'],
            },
            audit: {},
            handler: () => ({ ok: true }),
        }),
    );

    await assert.rejects(() => executeAction(registry, context(['connections:write']), 'connection.update', { id: 'conn' }), /requires confirmation/);
    assert.deepEqual((await executeAction(registry, context(['connections:write']), 'connection.update', { id: 'conn' }, { confirmationToken: 'confirm' })).data, {
        ok: true,
    });
});

test('MCP action listing includes destructive actions when explicitly exposed', () => {
    const registry = new ActionRegistry();
    registry.register(
        defineAction({
            id: 'connection.list',
            version: 1,
            domain: 'connection',
            kind: 'query',
            risk: 'read',
            inputSchema: z.object({}),
            outputSchema: z.object({ ok: z.boolean() }),
            permission: {},
            exposure: {
                actors: ['mcp'],
                mcp: { name: 'dory_list_connections', title: 'List', description: 'List' },
            },
            audit: {},
            handler: () => ({ ok: true }),
        }),
    );
    registry.register(
        defineAction({
            id: 'connection.delete',
            version: 1,
            domain: 'connection',
            kind: 'command',
            risk: 'destructive',
            inputSchema: z.object({ id: z.string() }),
            outputSchema: z.object({ ok: z.boolean() }),
            permission: {},
            exposure: {
                actors: ['mcp'],
                mcp: { name: 'dory_delete_connection', title: 'Delete', description: 'Delete' },
            },
            audit: {},
            handler: () => ({ ok: true }),
        }),
    );

    assert.deepEqual(
        listMcpActions(registry)
            .map(item => item.name)
            .sort(),
        ['dory_delete_connection', 'dory_list_connections'],
    );
});

test('MCP public catalog exposes only high-level facade tools', () => {
    const publicTools = getPublicDoryMcpTools()
        .map((tool: any) => tool.name)
        .sort();

    assert.deepEqual(publicTools, [
        'dory_analyze_database_changes',
        'dory_artifacts',
        'dory_compare_schema',
        'dory_create_report',
        'dory_create_work',
        'dory_explore_schema',
        'dory_finish_work',
        'dory_get_report',
        'dory_get_schema_graph',
        'dory_list_connections',
        'dory_publish_progress',
        'dory_query_attachment',
        'dory_read',
        'dory_read_asset',
        'dory_read_attachment',
        'dory_read_memory',
        'dory_run_readonly_sql',
        'dory_saved_queries',
        'dory_search_assets',
        'dory_search_attachment',
        'dory_update_report',
        'dory_workspace_tabs',
        'dory_write',
    ]);
    assert.equal(publicTools.includes('dory_create_tab'), false);
    assert.equal(publicTools.includes('dory_save_tab'), false);
    assert.equal(publicTools.includes('dory_create_saved_query'), false);
    assert.equal(publicTools.includes('dory_generate_table_summary'), false);
});

test('every web action has a reviewed, consistent policy across both AI channels', () => {
    assert.deepEqual(Object.keys(agentActionPolicies).sort(), webActionRegistry.ids().sort());
    assert.equal(getAgentActionPolicy({ id: 'connection.futureAction' }).mode, 'interactive');
    for (const action of webActionRegistry.list()) {
        const policy = getAgentActionPolicy(action);
        if (policy.mode === 'interactive') assert.ok(policy.reason?.trim(), action.id);
        if (action.risk === 'write' || action.risk === 'destructive') assert.equal(policy.access, 'write', action.id);
        for (const type of ['agent', 'mcp'] as const) {
            const owner = getActionAvailability(roleContext('owner', type, ['read', 'write']), action);
            assert.equal(owner.runnable, policy.mode === 'execute', action.id);
            if (policy.access === 'write') {
                assert.equal(getActionAvailability(roleContext('owner', type, ['read']), action).runnable, false, action.id);
            }
        }
    }
});

test('approval, source permissions and human reviews cannot be bypassed by the generic action transport', async () => {
    for (const type of ['agent', 'mcp'] as const) {
        const owner = roleContext('owner', type, ['read', 'write']);
        for (const id of ['query.execute', 'knowledge.saveNotionToken', 'knowledge.syncLocalFolder', 'work.finding.verify'] as const) {
            await assertDenied(id, owner, /Actor type/);
        }
        for (const id of ['tab.delete', 'savedQuery.update', 'artifact.rename', 'table.export.create', 'comparison.run.aiReview'] as const) {
            assert.equal(getAgentActionPolicy({ id }).access, 'write');
            await assertDenied(id, roleContext('owner', type, ['read']), /Missing action scope/);
        }
        for (const id of ['connection.create', 'connection.createLocalSample', 'connection.test', 'query.change', 'table.export.create', 'resultSet.export.create'] as const) {
            const action = webActionRegistry.get(id)!;
            assert.equal(actionRequiresConfirmationForActor(action, type), true);
            await assert.rejects(() => assertActionAllowed(owner, action, {}), /requires confirmation/);
        }
        await assertAllowed('connection.create', owner, { payload: {} });
        await assertDenied('connection.test', owner, /connection.connect/, { payload: { connection: { id: 'saved' } } });
        await assertDenied('connection.test', owner, /connection.connect/, { payload: { identities: [{ id: 'saved' }] } });
        await assertDenied('connection.test', roleContext('owner', type, ['read']), /connections:write/);
        await assertDenied('migration.execute', owner, /review replacement/, { target: { connectionId: 'db' }, dropExisting: true });
        await assertDenied('report.workspace.saveDraft', owner, /Only a person/, { reviewedEvidenceGroupIds: ['review'] });
        await assertDenied('report.workspace.saveDraft', owner, /Only a person/, { proseReviewed: true });
        await assertDenied('schema.renameTable', roleContext('owner', type, ['connections:write']), /query:write/);
        await assertDenied('migration.execute', roleContext('owner', type, ['query:write']), /query:read/);
        for (const id of ['schema.renameTable', 'migration.execute', 'query.change'] as const) {
            await assertDenied(id, roleContext('viewer', type, ['write']), /Missing permission/);
        }
        const restricted = { ...owner, actor: { ...owner.actor, metadata: { allowedConnectionIds: ['db'] } } };
        await assertDenied('migration.execute', restricted, /target is required/, { target: { connectionId: 'other' } });
        await assertDenied('ai.rewrite-sql', restricted, /Data source access/, { input: { meta: { connectionId: 'other' } } });
        await assertAllowed('ai.rewrite-sql', restricted, { input: { meta: { connectionId: 'db' } } });
        const disabled = { ...owner, services: { db: { chat: { writes: { policy: async () => ({ writable: false }) } } } } };
        const grant = {
            ...restricted,
            services: {
                db: {
                    chat: { writes: { policy: async () => ({ writable: true }) } },
                    connections: { getById: async () => ({ connection: { environment: 'dev' } }) },
                },
                analysisScope: { connectionMode: 'manual', connectionIds: ['db'], databasesByConnection: { db: ['selected'] } },
                agentTurn: { workId: 'work', requestId: 'request', responseMessageId: 'answer' },
                workWrite: async () => assert.fail('Authorization must not execute any SQL'),
            },
        };
        const target = { connectionId: 'db', database: 'selected' };
        await assertAllowed('schema.renameTable', grant, target);
        await assertAllowed('migration.execute', grant, { source: target, target, scope: 'table' });
        await assertDenied('schema.renameTable', grant, /authorized target/, { ...target, database: 'unselected' });
        await assertDenied('schema.renameTable', grant, /identity/, { ...target, identityId: 'other' });
        await assertDenied('migration.execute', grant, /authorized source/, { source: { ...target, database: 'unselected' }, target });
        await assertDenied('migration.execute', grant, /single database/, { source: target, target, scope: 'instance' });
        await assertDenied('migration.execute', { ...grant, services: { ...grant.services, workWrite: undefined } }, /grant is required/, { source: target, target });
        await assertDenied('connection.create', owner, /connection.createLocalSample/, { payload: { createLocalDatabase: true } });
        await assertDenied('migration.execute', disabled, /read-only/, { source: { connectionId: 'db' }, target: { connectionId: 'db' } });
        await assertDenied('schema.renameTable', disabled, /read-only/, { connectionId: 'db' });
        await assertDenied('resultSet.export.create', roleContext('viewer', type, ['read', 'write']), /Missing permission/);
        const limited = { ...owner, services: { knowledgeAccess: { disabled: false, modelIds: ['selected'], connectionIds: null } } };
        await assertDenied('knowledge.get', limited, /selected Work scope/, { knowledgeModelId: 'other' });
        await assertDenied('knowledge.saveQuery', limited, /selected Work scope/, { knowledgeModelId: 'selected', knowledgeModelIds: ['other'] });
    }
    assert.equal(actionRequiresConfirmationForActor(webActionRegistry.get('connection.create')!, 'user'), false);
    assert.equal(actionRequiresConfirmationForActor(webActionRegistry.get('migration.execute')!, 'user'), false);
});

test('agent and MCP knowledge previews omit UI confirmation tokens and connector credentials', () => {
    for (const type of ['agent', 'mcp'] as const) {
        const preview = webActionRegistry.get('knowledge.previewProposal')!.exposure.projections?.[type]?.schema;
        const connectors = webActionRegistry.get('knowledge.listConnectors')!.exposure.projections?.[type]?.schema;
        assert.ok(preview && connectors);
        const proposal = { expectedRevision: 1, duplicateId: null, previousText: null, sql: null, candidates: [] };
        assert.deepEqual(preview.parse({ ...proposal, token: 'secret' }), proposal);
        const summary = { id: '1', knowledgeModelId: 'kb', provider: 'linear', status: 'ready', lastSyncedAt: null };
        assert.deepEqual(connectors.parse({ connectors: [{ ...summary, credentialId: 'secret', lastError: 'secret' }] }), { connectors: [summary] });
    }
});

test('Work checks the actual sources of knowledge, report versions, and chat edits in both transports', async () => {
    const report = (connectionId: string) => ({ scope: { connectionIds: ['db'] }, content: { evidence: [{ connectionId }] } });
    const db = {
        works: { getById: async () => ({ metadata: { source: 'internal_chat', chatId: 'chat' } }) },
        knowledge: {
            getModel: async ({ knowledgeModelId }: { knowledgeModelId: string }) => ({
                dataSources: (knowledgeModelId === 'mixed' ? ['db', 'other'] : ['db']).map(connectionId => ({ connectionId })),
            }),
            getVerifiedQuery: async ({ id }: { id: string }) => ({ sourceConnectionId: id }),
        },
        workDocuments: {
            get: async () => report('db'),
            getVersion: async ({ revision }: { revision: number }) => report(revision === 1 ? 'other' : 'db'),
        },
    };
    for (const type of ['agent', 'mcp'] as const) {
        const owner = roleContext('owner', type, ['read', 'write']);
        const analysisScope = { connectionMode: 'auto', connectionIds: ['db'] };
        const scoped = {
            ...owner,
            services: { db, analysisScope, agentTurn: { workId: 'work' } },
            actor: { ...owner.actor, metadata: { allowedConnectionIds: ['db'] } },
        };
        const denied = /Data source access/;
        await assertAllowed('knowledge.create', scoped, { connectionIds: ['db'] });
        await assertDenied('knowledge.create', scoped, denied, { connectionIds: ['db', 'other'] });
        await assertDenied('knowledge.addDataSource', scoped, denied, { knowledgeModelId: 'model', connectionId: 'other' });
        await assertDenied('knowledge.replaceDataSources', scoped, denied, { knowledgeModelId: 'mixed', connectionIds: ['db'] });
        await assertAllowed('knowledge.saveQuery', scoped, { sourceConnectionId: 'db', knowledgeModelId: 'model' });
        await assertDenied('knowledge.saveQuery', scoped, denied, { sourceConnectionId: 'db', knowledgeModelIds: ['model', 'mixed'] });
        await assertDenied('knowledge.saveQuery', scoped, denied, { sourceConnectionId: 'db', edit: {} });
        await assertAllowed('knowledge.getVerifiedQuery', scoped, { knowledgeModelId: 'model', id: 'db' });
        await assertDenied('knowledge.getVerifiedQuery', scoped, denied, { knowledgeModelId: 'model', id: 'other' });
        await assertAllowed('report.evidence.rows', scoped, { documentId: 'report', revision: 2 });
        await assertDenied('report.evidence.rows', scoped, denied, { documentId: 'report', revision: 1 });
        await assertDenied('report.workspace.source', scoped, denied, { documentId: 'report', revision: 2, connectionId: 'other' });
        await assertAllowed('chat.chart.update', scoped, { sessionId: 'chat' });
        await assertDenied('chat.chart.update', scoped, denied, { sessionId: 'another-chat' });
        const project = { ...scoped, services: { ...scoped.services, analysisScope: { ...analysisScope, projectId: 'project' } } };
        const narrowRole = { ...scoped, access: { ...owner.access, sourceScope: { read: ['db'], write: [] } } };
        const narrowToken = { ...scoped, actor: { ...owner.actor, metadata: { allowedConnectionIds: [] } } };
        for (const restricted of [project, narrowRole, narrowToken]) {
            await assertDenied('knowledge.create', restricted, denied, { connectionIds: ['db'] });
            await assertDenied('report.evidence.rows', restricted, denied, { documentId: 'report', revision: 2 });
        }
        await assertDenied('report.get', project, denied, { documentId: 'report' });
        const work = { ...owner, services: { db, knowledgeAccess: { connectionIds: ['db'], disabled: false } } };
        await assertDenied('knowledge.get', work, denied, { knowledgeModelId: 'mixed' });
    }
});

test('agent and MCP callers cannot request raw connection credentials or the UI projection', async () => {
    const record = {
        connection: { id: 'conn', name: 'Warehouse', password: 'sensitive' },
        identities: [{ id: 'identity', name: 'Default', password: 'sensitive' }],
        ssh: { host: 'sensitive', privateKey: 'sensitive' },
        tls: { key: 'sensitive' },
    };
    const services = {
        db: {
            connections: { getById: async () => record, create: async () => record, update: async () => record, duplicate: async () => record },
            syncOperations: { enqueue: async () => {} },
        },
    };
    for (const type of ['agent', 'mcp'] as const) {
        const owner = { ...roleContext('owner', type, ['read', 'write']), services: services as unknown as WebActionServices };
        for (const projection of ['canonical', 'ui', 'automation'] as const) {
            const connection = { name: 'Warehouse', type: 'postgres', host: 'localhost' };
            const cases: [ActionId, unknown][] = [
                ['connection.get', { id: 'conn' }],
                ['connection.create', { payload: { connection } }],
                ['connection.duplicate', { id: 'conn' }],
                ['connection.update', { id: 'conn', patch: { connection } }],
            ];
            for (const [id, input] of cases) {
                const output = await executeAction(webActionRegistry, owner, id, input, { projection, confirmationToken: 'approved' });
                assert.equal(output.execution.projection, type);
                assert.doesNotMatch(JSON.stringify(output.data), /sensitive/);
                assert.match(JSON.stringify(output.data), /Warehouse/);
            }
        }
    }
});

test('web registry keeps the shared non-destructive action catalog available internally to Agent and MCP actors', () => {
    const scopes = ['connections:read', 'schema:read', 'query:read', 'tabs:read', 'tabs:write', 'saved_queries:read', 'saved_queries:write', 'analysis:run', 'monitoring:read'];
    const access = roleContext('member').access;
    const agentTools = listMcpActions(webActionRegistry as any, 'agent', { scopes, access })
        .map(item => item.name)
        .sort();
    const mcpTools = listMcpActions(webActionRegistry as any, 'mcp', { scopes, access })
        .map(item => item.name)
        .sort();

    assert.deepEqual(agentTools, mcpTools);
    assert.ok(mcpTools.includes('dory_get_connection'));
    assert.equal(mcpTools.includes('dory_search_query_audit'), false);
    assert.ok(mcpTools.includes('dory_generate_table_summary'));
    assert.ok(mcpTools.includes('dory_create_saved_query'));
    assert.ok(mcpTools.includes('dory_save_tab'));
    assert.equal(mcpTools.includes('dory_execute_sql'), false);
    assert.equal(mcpTools.includes('dory_test_connection'), false);
});

test('internal MCP action listing still filters tools by token scopes and organization permissions', () => {
    const access = roleContext('member').access;
    const readOnlySavedQueryTools = listMcpActions(webActionRegistry as any, 'mcp', {
        scopes: ['connections:read', 'schema:read', 'query:read', 'tabs:read', 'saved_queries:read', 'analysis:run', 'monitoring:read'],
        access,
    }).map(item => item.name);
    assert.ok(readOnlySavedQueryTools.includes('dory_list_saved_queries'));
    assert.ok(readOnlySavedQueryTools.includes('dory_list_saved_query_folders'));
    assert.equal(readOnlySavedQueryTools.includes('dory_create_saved_query'), false);
    assert.equal(readOnlySavedQueryTools.includes('dory_save_tab'), false);

    const viewerTools = listMcpActions(webActionRegistry as any, 'mcp', {
        scopes: ['connections:read', 'schema:read', 'query:read', 'tabs:read', 'tabs:write', 'saved_queries:read', 'saved_queries:write', 'analysis:run', 'monitoring:read'],
        access: roleContext('viewer').access,
    }).map(item => item.name);
    assert.equal(viewerTools.includes('dory_create_saved_query'), false);
    assert.equal(viewerTools.includes('dory_create_tab'), false);
    assert.equal(viewerTools.includes('dory_list_connections'), false);
});

test('web registry enforces role and actor permission matrix', async () => {
    await assertDenied('query.readOnlyExecute', roleContext('viewer'), /Missing permission sql:read/, { sql: 'select 1' });
    await assertDenied('query.execute', roleContext('viewer'), /Missing permission sql:write/, { sql: 'select 1' });

    await assertAllowed('query.execute', roleContext('member'), { sql: 'select 1' });
    await assertDenied('connection.create', roleContext('member', 'user', ['connections:write']), /Missing permission connection:create/, { payload: {} });

    await assertAllowed('connection.create', roleContext('admin', 'user', ['connections:write']), { payload: {} });
    await assertAllowed('connection.create', roleContext('owner', 'user', ['connections:write']), { payload: {} });

    await assertDenied('query.execute', roleContext('member', 'agent', ['query:write']), /Actor type "agent" is not allowed/, { sql: 'select 1' });
    await assertDenied('query.execute', roleContext('member', 'mcp', ['query:write']), /Actor type "mcp" is not allowed/, { sql: 'select 1' });
    await assertAllowed('connection.create', roleContext('owner', 'mcp', ['connections:write']), { payload: {} });
    await assertAllowed('connection.create', roleContext('owner', 'mcp', ['write']), { payload: {} });
    await assertDenied('connection.create', roleContext('member', 'mcp', ['connections:write']), /Missing permission connection:create/, { payload: {} });
    await assertDenied('connection.create', roleContext('owner', 'mcp', ['read']), /Missing action scope "connections:write"/, { payload: {} });
    await assertDenied('connection.create', roleContext('owner', 'mcp', ['connections:read']), /Missing action scope "connections:write"/, { payload: {} });
    await assertAllowed('schema.search', roleContext('member', 'mcp', ['connections:read']), { query: 'users' });
    await assertAllowed('schema.search', roleContext('member', 'mcp', ['read']), { query: 'users' });
    await assertAllowed('schema.search', roleContext('member', 'mcp', ['write']), { query: 'users' });
    await assertAllowed('schema.getGraph', roleContext('member', 'mcp', ['schema:read']), { database: 'app' });
    await assertDenied('schema.getGraph', roleContext('member', 'mcp', ['connections:write']), /Missing action scope "schema:read"/, { database: 'app' });
    await assertAllowed('connection.delete', roleContext('owner', 'user', ['write']), { id: 'conn' });
    await assertAllowed('connection.delete', roleContext('owner', 'mcp', ['write']), { id: 'conn' });
    await assertDenied('connection.delete', roleContext('owner', 'mcp', ['read']), /Missing action scope "connections:write"/, { id: 'conn' });
    await assertDenied('tab.create', roleContext('viewer', 'user', ['tabs:write']), /Missing permission workspace:write/, { connectionId: 'conn', tabType: 'sql' });
    await assertAllowed('tab.create', roleContext('member', 'user', ['tabs:write']), { connectionId: 'conn', tabType: 'sql' });
    await assertAllowed('tab.create', roleContext('member', 'agent', ['tabs:write']), { connectionId: 'conn', tabType: 'sql' });
    await assertAllowed('tab.create', roleContext('member', 'mcp', ['tabs:write']), { connectionId: 'conn', tabType: 'sql' });
});

test('query libraries require a live app session while model-scoped sharing keeps the knowledge access policy', async () => {
    const ctx = roleContext('owner', 'user', ['write']);
    const app = { connectionId: 'app_private' };
    await assertAllowed('savedQuery.list', ctx, { connectionId: 'ordinary' });
    for (const action of [
        'savedQuery.list',
        'savedQuery.create',
        'savedQuery.update',
        'savedQuery.delete',
        'savedQuery.listFolders',
        'knowledge.listConnectionQueries',
        'knowledge.editSavedQuery',
    ] as const) {
        await assertDenied(action, ctx, /Snapshot source unavailable/, app);
    }
    await assertDenied('knowledge.saveQuery', ctx, /Snapshot source unavailable/, { sourceConnectionId: app.connectionId });
    await assertDenied('savedQuery.list', { ...ctx, currentConnectionId: app.connectionId }, /Snapshot source unavailable/);
    await assertAllowed('knowledge.getVerifiedQuery', ctx, { knowledgeModelId: 'kb', id: 'asset' });
    await assertDenied('knowledge.getVerifiedQuery', roleContext('owner', 'user', ['saved_queries:read']), /Missing action scope/);
});

test('web action manifest exposes tab.create as a single action contract across adapters', () => {
    const manifest = buildActionManifest(webActionRegistry, new Date('2026-06-01T00:00:00.000Z'));
    const tabCreate = manifest.actions.find(action => action.id === 'tab.create');

    assert.ok(tabCreate);
    assert.equal(tabCreate.version, 1);
    assert.equal(tabCreate.domain, 'tab');
    assert.equal(tabCreate.kind, 'command');
    assert.equal(tabCreate.requiresConfirmation, false);
    assert.deepEqual(tabCreate.requiredScopes, ['tabs:write']);
    assert.deepEqual(tabCreate.allowedActors, ['user', 'agent', 'mcp', 'automation']);
    assert.equal(tabCreate.mcp?.name, 'dory_create_tab');
});

test('web action manifest exposes schema.getGraph to agents, MCP, and automation', () => {
    const manifest = buildActionManifest(webActionRegistry, new Date('2026-06-01T00:00:00.000Z'));
    const schemaGraph = manifest.actions.find(action => action.id === 'schema.getGraph');

    assert.ok(schemaGraph);
    assert.equal(schemaGraph.kind, 'query');
    assert.equal(schemaGraph.risk, 'read');
    assert.deepEqual(schemaGraph.requiredScopes, ['schema:read']);
    assert.deepEqual(schemaGraph.allowedActors, ['user', 'agent', 'mcp', 'automation']);
    assert.equal(schemaGraph.mcp?.name, 'dory_get_schema_graph');
});

test('table.commitUpdates is a user-only write action with redacted audit summaries', async () => {
    const actionId = 'table.commitUpdates' as ActionId;
    const input = {
        connectionId: 'conn',
        database: 'app',
        table: 'users',
        rows: [
            {
                key: { id: 1 },
                changes: [{ column: 'email', originalValue: 'old@example.com', nextValue: 'new@example.com' }],
            },
        ],
    };

    const member = roleContext('member', 'user', ['query:write']);
    const withTarget = (environment: 'dev' | 'prod') => ({
        ...member,
        services: {
            db: {
                connections: {
                    getById: async (organizationId: string, connectionId: string) => {
                        assert.equal(organizationId, member.organizationId);
                        assert.equal(connectionId, input.connectionId);
                        return { connection: { environment } };
                    },
                },
            },
        },
    });
    await assertAllowed(actionId, withTarget('dev'), input);
    await assert.rejects(() => assertAllowed(actionId, withTarget('prod'), input), {
        code: 'ACTION_RESOURCE_FORBIDDEN',
        status: 403,
        details: { reason: 'ProductionWriteBlocked' },
    });
    await assertDenied(actionId, roleContext('viewer', 'user', ['query:write']), /Missing permission sql:write/, input);
    await assertDenied(actionId, roleContext('member', 'mcp', ['query:write']), /Actor type "mcp" is not allowed/, input);

    const manifest = buildActionManifest(webActionRegistry, new Date('2026-07-29T00:00:00.000Z'));
    const manifestAction = manifest.actions.find(item => item.id === actionId);
    assert.ok(manifestAction);
    assert.equal(manifestAction.kind, 'command');
    assert.equal(manifestAction.risk, 'write');
    assert.deepEqual(manifestAction.requiredScopes, ['query:write']);
    assert.deepEqual(manifestAction.allowedActors, ['user']);

    const action = webActionRegistry.get(actionId)!;
    const summary = (action.audit as any).inputSummary(input);
    assert.deepEqual(summary, {
        connectionId: 'conn',
        identityId: null,
        database: 'app',
        table: 'users',
        identityColumns: null,
        rowCount: 1,
        cellCount: 1,
    });
    assert.equal(JSON.stringify(summary).includes('old@example.com'), false);
    assert.equal(JSON.stringify(summary).includes('new@example.com'), false);
});

test('web registry projects connection.list for MCP without leaking canonical connection shape', async () => {
    const fakeConnection = {
        connection: {
            id: 'conn-1',
            name: 'Warehouse',
            type: 'postgres',
            engine: 'postgres',
            database: 'analytics',
            status: 'active',
            environment: 'prod',
            lastCheckStatus: 'ok',
        },
        identities: [
            {
                id: 'identity-1',
                name: 'Analyst',
                username: 'analyst',
                isDefault: true,
                database: 'analytics',
                password: 'hidden',
            },
        ],
        ssh: {
            host: 'bastion.example.com',
            privateKey: 'hidden',
        },
    };
    const baseContext = roleContext('member', 'mcp', ['connections:read']);
    const ctx = {
        ...baseContext,
        services: {
            db: {
                connections: {
                    list: async () => [fakeConnection],
                },
            },
        },
    } as ActionContext<any>;

    const { data: output } = await executeAction<{ connections: Array<Record<string, unknown>> }>(webActionRegistry as any, ctx, 'connection.list', {});
    const { data: getOutput } = await executeAction<{ connection: Record<string, unknown> }>(
        webActionRegistry as any,
        {
            ...baseContext,
            services: {
                db: {
                    connections: {
                        getById: async () => fakeConnection,
                    },
                },
            },
        } as ActionContext<any>,
        'connection.get',
        { id: 'conn-1' },
    );

    assert.deepEqual(output, {
        connections: [
            {
                id: 'conn-1',
                name: 'Warehouse',
                type: 'postgres',
                engine: 'postgres',
                database: 'analytics',
                status: 'active',
                environment: 'prod',
                lastCheckStatus: 'ok',
                identities: [
                    {
                        id: 'identity-1',
                        name: 'Analyst',
                        username: 'analyst',
                        isDefault: true,
                        database: 'analytics',
                    },
                ],
            },
        ],
    });
    assert.equal('connection' in output.connections[0]!, false);
    assert.equal('ssh' in output.connections[0]!, false);
    assert.deepEqual(getOutput, {
        connection: output.connections[0],
    });
    assert.equal('connection' in getOutput.connection, false);
    assert.equal('ssh' in getOutput.connection, false);
    assert.equal(JSON.stringify(getOutput).includes('hidden'), false);
});

test('SQL memory actions verify the execution and the source, deduplicate across tabs and cool down on dismissal', async () => {
    const claims = new Map<string, Date>();
    const rows = ['one', 'two', 'three'].map((sessionId, i) => ({
        sessionId,
        setIndex: 0,
        database: 'main',
        dialect: 'sqlite',
        createdAt: new Date(Date.now() - 10000 + i * 1000),
        sql: "SELECT count(*) AS paid_orders FROM orders WHERE status = 'paid'",
    }));
    const store = {
        read: async () => null,
        history: async ({ userId, connectionId, sessionId }: { userId: string; connectionId: string; sessionId?: string }) => {
            assert.equal(userId, 'user');
            assert.equal(connectionId, 'orders');
            return { rows: rows.filter(row => !sessionId || row.sessionId === sessionId) };
        },
        claim: async ({ key, expiresAt }: { key: string; expiresAt: Date }) => {
            if (claims.has(key)) return false;
            claims.set(key, expiresAt);
            return true;
        },
        suppress: async ({ key, expiresAt }: { key: string; expiresAt: Date }) => claims.set(key, expiresAt),
    };
    const ctx = {
        ...roleContext('member', 'user', ['read', 'write']),
        services: { req: {}, db: { knowledge: { memory: store }, connections: { getById: async () => ({}) } } },
    } as unknown as ActionContext<WebActionServices>;
    const run = async (sessionId: string) => (await executeAction(webActionRegistry, ctx, 'knowledge.suggestMemory', { sessionId, setIndex: 0, connectionId: 'orders' })).data;
    for (const id of ['unknown', 'one', 'two']) assert.equal(await run(id), null);
    const result = (await run('three')) as { key: string; text: string };
    assert.match(result.text, /orders.status = 'paid'/);
    assert.equal(await run('three'), null);
    await executeAction(webActionRegistry, ctx, 'knowledge.dismissMemory', { key: result.key, connectionId: 'orders' });
    assert.ok(claims.get(result.key)!.getTime() > Date.now() + 29 * 86400000);
    await assertDenied('knowledge.saveMemory', roleContext('member', 'mcp', ['write']), /not allowed/);
});

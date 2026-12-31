import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { ActionContext } from '@dory/actions';
import { isAppCenterEnabledForServer } from '@dory/shared/runtime';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { WebActionServices } from '@/lib/actions/server/types';
import { getOrganizationPermissionMap } from '@/lib/auth/organization-ac';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = {
    id: serverOnlyPath,
    filename: serverOnlyPath,
    loaded: true,
    exports: {},
} as NodeJS.Module;

const [{ getPublicDoryMcpTools, structuredMcpFacadeError }, { registerDoryMcpTools }] = await Promise.all([
    import('@/lib/server/mcp/facade-tools'),
    import('@/lib/server/mcp/tools'),
]);

function createWorksMock() {
    const events: any[] = [];
    const activities: any[] = [];
    const knowledgeUsage: any[] = [];
    const finishInputs: any[] = [];
    const works = new Map<string, any>();
    let nextId = 1;
    const now = new Date('2026-06-01T00:00:00.000Z');
    const defaultTitle = 'Agent Run';

    const cleanSummaryItems = (value: unknown) => (Array.isArray(value) ? value.map(item => (typeof item === 'string' ? item.trim() : '')).filter(Boolean) : []);
    const getAgentRunSummaryMetadata = (metadata: Record<string, unknown> | null | undefined) => {
        const raw = metadata?.agentRunSummary;
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return {
                summaryTitle: null,
                findings: [],
                steps: [],
                sections: [],
            };
        }

        const record = raw as Record<string, unknown>;
        const sections = Array.isArray(record.sections)
            ? record.sections
                  .map(section => {
                      if (!section || typeof section !== 'object' || Array.isArray(section)) return null;
                      const sectionRecord = section as Record<string, unknown>;
                      const findings = cleanSummaryItems(sectionRecord.findings);
                      const steps = cleanSummaryItems(sectionRecord.steps);
                      const finishedAt = typeof sectionRecord.finishedAt === 'string' && sectionRecord.finishedAt.trim() ? sectionRecord.finishedAt : null;
                      if ((!findings.length && !steps.length) || !finishedAt) return null;

                      return {
                          summaryTitle: typeof sectionRecord.summaryTitle === 'string' && sectionRecord.summaryTitle.trim() ? sectionRecord.summaryTitle.trim() : null,
                          findings,
                          steps,
                          finishedAt,
                      };
                  })
                  .filter((section): section is { summaryTitle: string | null; findings: string[]; steps: string[]; finishedAt: string } => Boolean(section))
            : [];

        return {
            summaryTitle: typeof record.summaryTitle === 'string' && record.summaryTitle.trim() ? record.summaryTitle.trim() : null,
            findings: cleanSummaryItems(record.findings),
            steps: cleanSummaryItems(record.steps),
            sections,
        };
    };

    const materialize = (input: any, workId = input.workId ?? `work-${nextId++}`) => {
        const existing = works.get(workId);
        if (existing) return existing;
        const row = {
            workId,
            organizationId: input.organizationId,
            userId: input.userId,
            tokenId: input.tokenId ?? null,
            connectionId: input.connectionId ?? null,
            externalSessionId: input.externalSessionId ?? null,
            title: input.title ?? defaultTitle,
            status: 'active',
            metadata: input.metadata ?? null,
            createdAt: now,
            updatedAt: now,
            lastActiveAt: now,
            archivedAt: null,
        };
        works.set(workId, row);
        return row;
    };

    const prepareExisting = (work: any, input: any) => {
        const requestedConnectionId = input.connectionId ?? null;
        if (requestedConnectionId && work.connectionId && work.connectionId !== requestedConnectionId) {
            throw Object.assign(new Error(`Work ${work.workId} is already bound to connection ${work.connectionId}; received ${requestedConnectionId}.`), {
                code: 'WORK_CONNECTION_MISMATCH',
                status: 409,
                details: {
                    workId: work.workId,
                    expectedConnectionId: work.connectionId,
                    receivedConnectionId: requestedConnectionId,
                },
            });
        }
        if (requestedConnectionId && !work.connectionId) {
            work.connectionId = requestedConnectionId;
        }
        if (input.title && work.title === defaultTitle) {
            work.title = input.title;
        }
        work.updatedAt = now;
        work.lastActiveAt = now;
        return work;
    };

    const findByExternalSessionId = (input: any) =>
        [...works.values()].find(
            work =>
                work.organizationId === input.organizationId &&
                work.userId === input.userId &&
                work.tokenId === (input.tokenId ?? null) &&
                work.externalSessionId === input.externalSessionId &&
                !work.archivedAt,
        );
    const findByWorkId = (input: any) => {
        const work = works.get(input.workId);
        if (!work) return null;
        return work.organizationId === input.organizationId && work.userId === input.userId ? work : null;
    };

    return {
        events,
        activities,
        knowledgeUsage,
        finishInputs,
        works,
        getById: async (input: any) => findByWorkId(input),
        assertChatTurn: async (input: any) => {
            const work = findByWorkId(input);
            if (!work || work.metadata?.chatTurn?.requestId !== input.requestId) {
                throw Object.assign(new Error('Chat turn is no longer current.'), { code: 'TURN_NOT_FOUND' });
            }
            return work;
        },
        summarizeInput: (input: unknown) => input,
        create: async (input: any) => {
            if (input.workId) {
                const existing = findByWorkId(input);
                if (!existing || existing.archivedAt || existing.status === 'archived') {
                    throw Object.assign(new Error(`Work not found: ${input.workId}.`), { code: 'WORK_NOT_FOUND', status: 404 });
                }
                return prepareExisting(existing, input);
            }
            if (input.externalSessionId) {
                const existing = findByExternalSessionId(input);
                if (existing) return prepareExisting(existing, input);
            }
            return materialize(input);
        },
        resolve: async (input: any) => {
            const existing = input.workId ? (findByWorkId(input) ?? null) : input.externalSessionId ? (findByExternalSessionId(input) ?? null) : null;
            if (existing) return prepareExisting(existing, input);
            return materialize(input);
        },
        resolveExisting: async (input: any) => {
            const existing = input.workId ? (findByWorkId(input) ?? null) : input.externalSessionId ? (findByExternalSessionId(input) ?? null) : null;
            return existing ? prepareExisting(existing, input) : null;
        },
        recordEvent: async (event: any) => {
            events.push(event);
            return { ...event, id: events.length, createdAt: now };
        },
        recordAgentActivity: async (activity: any) => {
            activities.push(activity);
            return { ...activity, activityId: `activity-${activities.length}`, createdAt: now };
        },
        recordAgentAssetUsageEvent: async (usage: any, event: any) => {
            const existing = knowledgeUsage.find(item => item.workId === usage.workId && item.assetRef === usage.assetRef);
            if (existing) {
                existing.useCount += 1;
                existing.assetSnapshot = usage.assetSnapshot;
            } else {
                knowledgeUsage.push({ ...usage, useCount: 1 });
            }
            events.push({ ...event, workId: usage.workId, organizationId: usage.organizationId, userId: usage.userId });
            return { ...event, id: events.length, createdAt: now };
        },
        finishWithSummary: async (input: any) => {
            finishInputs.push(input);
            const work = works.get(input.workId);
            if (!work || work.organizationId !== input.organizationId || work.userId !== input.userId) {
                throw Object.assign(new Error(`Work not found: ${input.workId}.`), {
                    code: 'WORK_NOT_FOUND',
                    status: 404,
                });
            }
            work.status = input.status;
            const existingSummary = getAgentRunSummaryMetadata(work.metadata);
            const nextFindings = cleanSummaryItems(input.findings);
            const nextSteps = cleanSummaryItems(input.steps);
            work.metadata = {
                ...(work.metadata ?? {}),
                agentRunSummary: {
                    summaryTitle: input.summaryTitle?.trim() || existingSummary.summaryTitle,
                    findings: [...existingSummary.findings, ...nextFindings],
                    steps: [...existingSummary.steps, ...nextSteps],
                    sections: [
                        ...existingSummary.sections,
                        {
                            summaryTitle: input.summaryTitle?.trim() || null,
                            findings: nextFindings,
                            steps: nextSteps,
                            finishedAt: now.toISOString(),
                        },
                    ],
                    updatedAt: now.toISOString(),
                },
            };
            work.updatedAt = now;
            work.lastActiveAt = now;
            return work;
        },
        saveSqlSnapshot: async () => {},
    };
}

function getTool(name: string) {
    const tool = getPublicDoryMcpTools().find((item: any) => item.name === name);
    assert.ok(tool, `Expected MCP facade tool ${name}`);
    return tool;
}

async function assertRejectsCode(run: () => Promise<unknown>, code: string) {
    try {
        await run();
        assert.fail(`Expected rejection with code ${code}`);
    } catch (error) {
        assert.equal((error as any).code, code);
    }
}

function createContext(
    services: WebActionServices,
    scopes: string[] = ['connections:read', 'schema:read', 'query:read', 'tabs:read', 'tabs:write', 'saved_queries:read', 'saved_queries:write'],
    overrides: Partial<ActionContext<WebActionServices>> = {},
): ActionContext<WebActionServices> {
    return {
        organizationId: 'org-1',
        userId: 'user-1',
        access: {
            isMember: true,
            role: 'member',
            permissions: getOrganizationPermissionMap('member'),
        },
        actor: {
            type: 'mcp',
            scopes,
            id: 'token-1',
        },
        runtime: 'web',
        requestId: 'request-1',
        services: {
            requestOrigin: 'https://dory.test',
            ...services,
            db: {
                ...services.db,
                works: (services.db as any).works ?? createWorksMock(),
            },
        },
        ...overrides,
    };
}

async function withDesktopProtocolEnv<T>(env: { DORY_PROTOCOL_SCHEME?: string; DORY_DISTRIBUTION?: string }, fn: () => Promise<T>) {
    const previousProtocol = process.env.DORY_PROTOCOL_SCHEME;
    const previousDistribution = process.env.DORY_DISTRIBUTION;
    if (env.DORY_PROTOCOL_SCHEME === undefined) {
        delete process.env.DORY_PROTOCOL_SCHEME;
    } else {
        process.env.DORY_PROTOCOL_SCHEME = env.DORY_PROTOCOL_SCHEME;
    }
    if (env.DORY_DISTRIBUTION === undefined) {
        delete process.env.DORY_DISTRIBUTION;
    } else {
        process.env.DORY_DISTRIBUTION = env.DORY_DISTRIBUTION;
    }

    try {
        return await fn();
    } finally {
        if (previousProtocol === undefined) {
            delete process.env.DORY_PROTOCOL_SCHEME;
        } else {
            process.env.DORY_PROTOCOL_SCHEME = previousProtocol;
        }
        if (previousDistribution === undefined) {
            delete process.env.DORY_DISTRIBUTION;
        } else {
            process.env.DORY_DISTRIBUTION = previousDistribution;
        }
    }
}

function assertDesktopWorkspaceUrl(value: string, protocol: string, expectedPath: string) {
    const url = new URL(value);
    assert.equal(url.protocol, `${protocol}:`);
    assert.equal(url.hostname, 'open');
    assert.equal(url.searchParams.get('path'), expectedPath);
}

test('LanceDB facade requires an owned work, filters discovery by source and records the granted read', async t => {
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
    const works = createWorksMock();
    const ctx = createContext({ db: { works } } as unknown as WebActionServices, undefined, { runtime: 'desktop' });
    ctx.access = { ...ctx.access, sourceScope: { read: ['app_one'], write: [] } };
    const work = await works.create({ organizationId: ctx.organizationId, userId: ctx.userId });
    const tool = getTool('dory_lancedb');
    let dispatched = 0;
    Object.defineProperty(process, 'connected', { configurable: true, value: true });
    Object.defineProperty(process, 'send', {
        configurable: true,
        value: ({ id }: { id: string }) => {
            dispatched++;
            const connections = [
                { connectionId: 'app_one', name: 'Allowed' },
                { connectionId: 'app_two', name: 'Other' },
            ];
            queueMicrotask(() => process.emit('message', { type: 'dory:lance-result', id, result: { data: { connections } } }, undefined));
        },
    });
    await assertRejectsCode(() => tool.execute(ctx, { workId: 'unknown', operation: 'list_connections' }), 'WORK_NOT_FOUND');
    await assertRejectsCode(() => tool.execute(ctx, { workId: work.workId, operation: 'list_tables', connectionId: 'app_two' }), 'ACTION_FORBIDDEN');
    assert.equal(dispatched, 0);
    const result = (await tool.execute(ctx, { workId: work.workId, operation: 'list_connections' })) as { connections: unknown[] };
    assert.deepEqual(result.connections, [{ connectionId: 'app_one', name: 'Allowed' }]);
    assert.equal(dispatched, 1);
    assert.equal(works.events[0].toolName, 'dory_lancedb');
    assert.equal(works.events[0].status, 'success');
});

test('public Dory MCP catalog is limited to high-level facade tools', () => {
    assert.deepEqual(
        getPublicDoryMcpTools()
            .map((tool: any) => tool.name)
            .sort(),
        [
            'dory_analyze_database_changes',
            'dory_artifacts',
            'dory_compare_schema',
            'dory_create_report',
            'dory_create_work',
            'dory_explore_schema',
            'dory_finish_work',
            'dory_get_report',
            'dory_get_schema_graph',
            ...(isAppCenterEnabledForServer() ? ['dory_lancedb'] : []),
            'dory_list_connections',
            ...(isAppCenterEnabledForServer() ? ['dory_plugin_source'] : []),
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
        ],
    );
});

test('public Dory MCP descriptions require semantic context for database analysis', () => {
    const createWork = getTool('dory_create_work');
    const write = getTool('dory_write');
    const listConnections = getTool('dory_list_connections');

    assert.match(createWork.description, /original userQuestion/);
    assert.match(createWork.description, /semanticContext/);
    assert.doesNotMatch(createWork.description, /every later Dory tool call/);
    assert.match(write.description, /connection\.create, connection\.update, and connection\.delete/);
    assert.match(write.description, /do not require workId/);
    assert.doesNotMatch(write.description, /Call dory_create_work/);
    assert.match(listConnections.description, /Without a workId this is recorded as Agent activity/);
    assert.doesNotMatch(listConnections.description, /Requires an existing workId/);
});

test('dory_read and dory_write split MCP-runnable actions without adding domain-specific tools', async () => {
    const ctx = createContext(
        {
            db: {},
        } as unknown as WebActionServices,
        ['read', 'write'],
        {
            access: {
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
        },
    );

    const readListOutput = (await getTool('dory_read').execute(ctx, { operation: 'list' })) as any;
    const readActionIds = readListOutput.actions.map((action: any) => action.id);
    const writeListOutput = (await getTool('dory_write').execute(ctx, { operation: 'list' })) as any;
    const writeActionIds = writeListOutput.actions.map((action: any) => action.id);

    assert.equal(readActionIds.includes('connection.test'), false);
    assert.equal(readActionIds.includes('connection.create'), false);
    assert.equal(readActionIds.includes('connection.delete'), false);
    assert.ok(writeActionIds.includes('connection.create'));
    assert.ok(writeActionIds.includes('connection.update'));
    assert.ok(writeActionIds.includes('connection.delete'));
    assert.ok(writeActionIds.includes('connection.test'));
    assert.equal(
        getPublicDoryMcpTools().some((tool: any) => tool.name === 'dory_create_connection'),
        false,
    );
    assert.equal(
        getPublicDoryMcpTools().some((tool: any) => tool.name === 'dory_delete_connection'),
        false,
    );

    const describeOutput = (await getTool('dory_write').execute(ctx, { operation: 'describe', actionId: 'connection.create' })) as any;
    assert.equal(describeOutput.action.id, 'connection.create');
    assert.equal(describeOutput.action.risk, 'write');
    assert.deepEqual(describeOutput.action.scopes, ['connections:write']);
    assert.equal(describeOutput.action.inputSchema.properties.payload.type, 'object');
    assert.match(describeOutput.action.inputSchema.properties.payload.description, /Dory connection creation payload/);
    assert.equal(describeOutput.availability.runnable, true);
    assert.deepEqual(describeOutput.availability.missingScopes, []);
});

test('both Agent catalogs describe every registered operation, including interactive actions and denied writes', async () => {
    const { webActionRegistry } = await import('@/lib/actions/server/registry');
    const ctx = createContext({ db: {} } as WebActionServices, ['read', 'write'], {
        access: { isMember: true, role: 'owner', permissions: getOrganizationPermissionMap('owner') },
    });
    const ids: string[] = [];
    for (const name of ['dory_read', 'dory_write']) {
        const invoke = (input: Record<string, unknown>) =>
            getTool(name).execute(ctx, input) as Promise<{
                actions: { id: string; mode: string; runnable: boolean }[];
                availability: { runnable: boolean; reason?: string };
                action: { inputSchema: unknown };
            }>;
        const { actions } = await invoke({ operation: 'catalog' });
        for (const { id, mode, runnable } of actions) {
            ids.push(id);
            const detail = await invoke({ operation: 'describe', actionId: id });
            assert.ok(detail.action.inputSchema, id);
            assert.equal(detail.availability.runnable, runnable, id);
            if (mode === 'interactive') {
                assert.equal(runnable, false, id);
                assert.ok(detail.availability.reason, id);
            }
        }
        if (name === 'dory_write') {
            const sqlite = await invoke({ operation: 'catalog', search: 'SQLite' });
            assert.ok(sqlite.actions.some(a => a.id === 'connection.createLocalSample'));
            await assert.rejects(invoke({ operation: 'run', actionId: 'query.execute', input: {} }), /query.change|SQL console/);
        }
    }
    assert.deepEqual(
        ids.sort(),
        webActionRegistry
            .list()
            .map(action => action.id)
            .sort(),
    );
});

test('dory_write describe returns schemas even when the token cannot run the action', async () => {
    const ctx = createContext(
        {
            db: {},
        } as unknown as WebActionServices,
        ['connections:read'],
        {
            access: {
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
        },
    );

    const describeOutput = (await getTool('dory_write').execute(ctx, { operation: 'describe', actionId: 'connection.create' })) as any;

    assert.equal(describeOutput.action.id, 'connection.create');
    assert.equal(describeOutput.action.inputSchema.properties.payload.type, 'object');
    assert.equal(describeOutput.availability.runnable, false);
    assert.deepEqual(describeOutput.availability.missingScopes, ['connections:write']);
});

test('dory_read cannot describe write actions', async () => {
    const ctx = createContext(
        {
            db: {},
        } as unknown as WebActionServices,
        ['read', 'write'],
        {
            access: {
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
        },
    );

    await assertRejectsCode(() => getTool('dory_read').execute(ctx, { operation: 'describe', actionId: 'connection.create' }), 'ACTION_NOT_AVAILABLE');
});

test('dory_write runs connection.create through the action executor without work context', async () => {
    const createdPayloads: any[] = [];
    const syncPayloads: any[] = [];
    const ctx = createContext(
        {
            db: {
                connections: {
                    create: async (_userId: string, _organizationId: string, payload: any) => {
                        createdPayloads.push(payload);
                        return { connection: { id: 'conn-1', name: payload.connection.name } };
                    },
                },
                syncOperations: {
                    enqueue: async (payload: any) => {
                        syncPayloads.push(payload);
                    },
                },
            },
        } as unknown as WebActionServices,
        ['connections:read', 'connections:write'],
        {
            access: {
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
        },
    );

    const output = (await getTool('dory_write').execute(ctx, {
        operation: 'run',
        actionId: 'connection.create',
        input: {
            payload: {
                connection: {
                    name: 'Local Postgres',
                    type: 'postgres',
                    host: '127.0.0.1',
                    database: 'postgres',
                },
                identities: [
                    {
                        name: 'Default',
                        username: 'postgres',
                        password: 'postgres',
                        isDefault: true,
                        database: 'postgres',
                    },
                ],
            },
        },
        projection: 'mcp',
    })) as any;

    assert.equal(output.ok, true);
    assert.equal(output.actionId, 'connection.create');
    assert.equal(output.data.connection.id, 'conn-1');
    assert.equal(createdPayloads[0].connection.name, 'Local Postgres');
    assert.equal(createdPayloads[0].identities[0].username, 'postgres');
    assert.equal(syncPayloads[0].entityId, 'conn-1');
});

test('dory_write adds a default identity when creating a sqlite connection without identities', async () => {
    type CapturedCreatePayload = {
        connection: { name?: string };
        identities: Array<{
            id?: string;
            name?: string;
            username?: string;
            role?: string | null;
            password?: string | null;
            isDefault?: boolean;
            database?: string | null;
            enabled?: boolean;
            status?: string | null;
        }>;
    };

    const createdPayloads: CapturedCreatePayload[] = [];
    const ctx = createContext(
        {
            db: {
                connections: {
                    create: async (_userId: string, _organizationId: string, payload: CapturedCreatePayload) => {
                        createdPayloads.push(payload);
                        return { connection: { id: 'sqlite-1', name: payload.connection.name } };
                    },
                },
                syncOperations: {
                    enqueue: async () => {},
                },
            },
        } as unknown as WebActionServices,
        ['connections:write'],
        {
            access: {
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
        },
    );

    const output = (await getTool('dory_write').execute(ctx, {
        operation: 'run',
        actionId: 'connection.create',
        input: {
            payload: {
                connection: {
                    name: 'Photos.sqlite',
                    type: 'sqlite',
                    engine: 'sqlite',
                    path: '/Users/example/Desktop/Photos.sqlite',
                    database: 'main',
                },
            },
        },
        projection: 'mcp',
    })) as { ok: boolean; data: { connection: { id: string } } };

    assert.equal(output.ok, true);
    assert.equal(output.data.connection.id, 'sqlite-1');
    assert.equal(createdPayloads[0].connection.name, 'Photos.sqlite');
    assert.deepEqual(createdPayloads[0].identities, [
        {
            id: '',
            name: 'Default',
            username: 'sqlite',
            role: null,
            password: null,
            isDefault: true,
            database: 'main',
            enabled: true,
            status: 'active',
        },
    ]);
});

test('dory_write adds a default identity when updating a sqlite connection without identities', async () => {
    type CapturedUpdatePayload = {
        connection: { name?: string; type?: string; engine?: string; path?: string; database?: string };
        identities: Array<{
            id?: string;
            name?: string;
            username?: string;
            role?: string | null;
            password?: string | null;
            isDefault?: boolean;
            database?: string | null;
            enabled?: boolean;
            status?: string | null;
        }>;
    };

    const updatedPayloads: CapturedUpdatePayload[] = [];
    const ctx = createContext(
        {
            db: {
                connections: {
                    update: async (_organizationId: string, connectionId: string, payload: CapturedUpdatePayload) => {
                        updatedPayloads.push(payload);
                        return { connection: { id: connectionId, name: payload.connection.name } };
                    },
                },
                syncOperations: {
                    enqueue: async () => {},
                },
            },
        } as unknown as WebActionServices,
        ['connections:write'],
        {
            access: {
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
        },
    );

    const output = (await getTool('dory_write').execute(ctx, {
        operation: 'run',
        actionId: 'connection.update',
        input: {
            id: 'sqlite-1',
            patch: {
                connection: {
                    name: 'Photos.sqlite',
                    type: 'sqlite',
                    engine: 'sqlite',
                    path: '/Users/example/Desktop/Photos.sqlite',
                    database: 'main',
                },
            },
        },
        projection: 'mcp',
    })) as { ok: boolean; data: { connection: { id: string } } };

    assert.equal(output.ok, true);
    assert.equal(output.data.connection.id, 'sqlite-1');
    assert.equal(updatedPayloads[0].connection.type, 'sqlite');
    assert.deepEqual(updatedPayloads[0].identities, [
        {
            id: '',
            name: 'Default',
            username: 'sqlite',
            role: null,
            password: null,
            isDefault: true,
            database: 'main',
            enabled: true,
            status: 'active',
        },
    ]);
});

test('dory_write passes identity-only connection.update patches through for repository upsert handling', async () => {
    type CapturedUpdatePayload = {
        connection: Record<string, never>;
        identities: Array<{
            id?: string;
            name?: string;
            username?: string;
            password?: string | null;
            isDefault?: boolean;
            database?: string | null;
            enabled?: boolean;
        }>;
    };

    const updatedPayloads: CapturedUpdatePayload[] = [];
    const ctx = createContext(
        {
            db: {
                connections: {
                    update: async (_organizationId: string, connectionId: string, payload: CapturedUpdatePayload) => {
                        updatedPayloads.push(payload);
                        return { connection: { id: connectionId, name: 'Photos.sqlite' } };
                    },
                },
                syncOperations: {
                    enqueue: async () => {},
                },
            },
        } as unknown as WebActionServices,
        ['connections:write'],
        {
            access: {
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
        },
    );

    const output = (await getTool('dory_write').execute(ctx, {
        operation: 'run',
        actionId: 'connection.update',
        input: {
            id: 'sqlite-1',
            patch: {
                identities: [
                    {
                        name: 'Default',
                        username: 'sqlite',
                        password: null,
                        isDefault: true,
                        database: 'main',
                        enabled: true,
                    },
                ],
            },
        },
        projection: 'mcp',
    })) as { ok: boolean; data: { connection: { id: string } } };

    assert.equal(output.ok, true);
    assert.equal(output.data.connection.id, 'sqlite-1');
    assert.deepEqual(updatedPayloads[0].connection, {});
    assert.equal('ssh' in updatedPayloads[0], false);
    assert.equal('tls' in updatedPayloads[0], false);
    assert.equal(updatedPayloads[0].identities[0].id, undefined);
    assert.equal(updatedPayloads[0].identities[0].username, 'sqlite');
});

test('dory_write runs connection.delete without work context and with MCP-client approval', async () => {
    const deletedIds: string[] = [];
    const syncPayloads: any[] = [];
    const ctx = createContext(
        {
            db: {
                connections: {
                    delete: async (_organizationId: string, id: string) => {
                        deletedIds.push(id);
                        return { id, uploadRevision: undefined };
                    },
                },
                syncOperations: {
                    enqueue: async (payload: any) => {
                        syncPayloads.push(payload);
                    },
                },
            },
        } as unknown as WebActionServices,
        ['write'],
        {
            access: {
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
        },
    );

    const output = (await getTool('dory_write').execute(ctx, {
        operation: 'run',
        actionId: 'connection.delete',
        input: { id: 'conn-1' },
        projection: 'mcp',
    })) as any;

    assert.equal(output.ok, true);
    assert.equal(output.actionId, 'connection.delete');
    assert.deepEqual(output.data.deleted, ['conn-1']);
    assert.deepEqual(deletedIds, ['conn-1']);
    assert.equal(syncPayloads[0].operation, 'delete');
});

test('dory_write run preserves action scope errors', async () => {
    const ctx = createContext(
        {
            db: {
                connections: {
                    create: async () => ({ connection: { id: 'conn-1' } }),
                },
                syncOperations: {
                    enqueue: async () => {},
                },
            },
        } as unknown as WebActionServices,
        ['connections:read'],
        {
            access: {
                isMember: true,
                role: 'owner',
                permissions: getOrganizationPermissionMap('owner'),
            },
        },
    );

    await assertRejectsCode(
        () =>
            getTool('dory_write').execute(ctx, {
                operation: 'run',
                actionId: 'connection.create',
                input: { payload: { name: 'No scope' } },
            }),
        'ACTION_SCOPE_MISSING',
    );
});

test('dory_create_work returns a workspace URL', async () => {
    const ctx = createContext({
        db: {
            works: createWorksMock(),
        },
    } as unknown as WebActionServices);

    const output = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', externalSessionId: 'session-1', title: 'Revenue check' })) as any;

    assert.equal(output.workId, 'work-1');
    assert.equal(output.title, 'Revenue check');
    assert.equal(output.workspaceUrl, 'https://dory.test/org-1/agent-runs/work-1/workspace/conn-1');
    assert.equal(output.work.workId, 'work-1');
});

test('dory_create_work returns and records relevant semantic model context', async () => {
    const works = createWorksMock();
    const ctx = createContext(
        {
            db: {
                works,
                knowledge: {
                    listModels: async () => [{ id: 'model-1', dataSources: [{ connectionId: 'conn-1' }] }],
                    searchCatalog: async () => ({
                        bases: [{ id: 'model-1', name: 'Commerce', connectionIds: ['conn-1'], rulesId: 'rules', guideExcerpt: '' }],
                        verified: [{ id: 'q', knowledgeModelId: 'model-1', sourceConnectionId: 'conn-1', title: 'Show sales', question: 'Sales', savedQueryId: 'sq', revision: 1 }],
                        documents: [],
                    }),
                    getAnalysisRules: async () => ({ id: 'rules', contentText: 'Revenue uses SUM(orders.amount)' }),
                    listAnalysisRuleCandidates: async () => [{ modelId: 'model-1', name: 'Commerce', sourceId: 'rules', connectionId: 'conn-1' }],
                },
            },
        } as unknown as WebActionServices,
        ['read'],
    );

    const automatic = await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', userQuestion: 'Show sales' });
    assert.equal((automatic as { semanticContext: unknown }).semanticContext, null);
    assert.equal(works.knowledgeUsage.length, 0);
    const output = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', knowledgeModelId: 'model-1', userQuestion: 'Show sales' })) as any;
    assert.match(output.semanticContext, /SUM\(orders\.amount\)/);
    assert.equal(output.firstReadRef, 'dory://knowledge/model-1/queries/q');
    assert.equal(output.knowledgeCandidates[0].ref, output.firstReadRef);
    assert.equal(works.knowledgeUsage.length, 1);
    assert.deepEqual(
        output.semanticModelsUsed.map((item: any) => item.modelRevision),
        [works.knowledgeUsage[0].revision],
    );
    assert.equal(works.knowledgeUsage[0].assetKind, 'knowledge_source');
    assert.match(works.knowledgeUsage[0].revision, /^[a-f0-9]{64}$/);
    assert.equal(works.knowledgeUsage[0].assetRef, 'dory://knowledge/model-1/sources/rules');
});

test('dory_create_work fails open when semantic context resolution fails', async () => {
    const works = createWorksMock();
    const ctx = createContext(
        {
            db: {
                works,
                knowledge: {
                    listModels: async () => [{ id: 'model-1', dataSources: [{ connectionId: 'conn-1' }] }],
                    listAnalysisRuleCandidates: async () => Promise.reject(new Error('semantic resolver unavailable')),
                },
            },
        } as unknown as WebActionServices,
        ['read'],
    );

    const output = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', knowledgeModelId: 'model-1', userQuestion: 'Show revenue' })) as any;
    assert.equal(output.workId, 'work-1');
    assert.match(output.semanticContext, /could not be loaded/);
    assert.deepEqual(output.semanticModelsUsed, []);
    assert.equal(
        works.events.some(event => event.errorCode === 'SEMANTIC_CONTEXT_FAILED'),
        true,
    );
});

test('dory_create_work uses workspace origin before auth request origin', async () => {
    const ctx = createContext({
        db: {
            works: createWorksMock(),
        },
        requestOrigin: 'https://app.getdory.dev',
        workspaceOrigin: 'http://localhost:3000',
    } as unknown as WebActionServices);

    const output = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: 'Local workspace' })) as any;

    assert.equal(output.workspaceUrl, 'http://localhost:3000/org-1/agent-runs/work-1/workspace/conn-1');
});

test('dory_create_work returns a desktop deep link in desktop runtime', async () => {
    await withDesktopProtocolEnv({ DORY_PROTOCOL_SCHEME: undefined, DORY_DISTRIBUTION: undefined }, async () => {
        const ctx = createContext(
            {
                db: {
                    works: createWorksMock(),
                },
                requestOrigin: 'https://app.getdory.dev',
                workspaceOrigin: 'http://127.0.0.1:49415',
            } as unknown as WebActionServices,
            undefined,
            { runtime: 'desktop' },
        );

        const output = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: 'Desktop workspace' })) as any;

        assertDesktopWorkspaceUrl(output.workspaceUrl, 'dory', '/org-1/agent-runs/work-1/workspace/conn-1');
    });
});

test('dory_create_work returns a beta desktop deep link when configured', async () => {
    await withDesktopProtocolEnv({ DORY_PROTOCOL_SCHEME: undefined, DORY_DISTRIBUTION: 'beta' }, async () => {
        const ctx = createContext(
            {
                db: {
                    works: createWorksMock(),
                },
            } as unknown as WebActionServices,
            undefined,
            { runtime: 'desktop' },
        );

        const output = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: 'Beta workspace' })) as any;

        assertDesktopWorkspaceUrl(output.workspaceUrl, 'dory-beta', '/org-1/agent-runs/work-1/workspace/conn-1');
    });
});

test('dory_create_work respects explicit desktop protocol override', async () => {
    await withDesktopProtocolEnv({ DORY_PROTOCOL_SCHEME: 'dory-dev', DORY_DISTRIBUTION: 'beta' }, async () => {
        const ctx = createContext(
            {
                db: {
                    works: createWorksMock(),
                },
            } as unknown as WebActionServices,
            undefined,
            { runtime: 'desktop' },
        );

        const output = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: 'Dev workspace' })) as any;

        assertDesktopWorkspaceUrl(output.workspaceUrl, 'dory-dev', '/org-1/agent-runs/work-1/workspace/conn-1');
    });
});

test('dory_create_work derives a short Agent Run title from the user question', async () => {
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
        },
    } as unknown as WebActionServices);

    const output = (await getTool('dory_create_work').execute(ctx, { question: '使用 dory 查询 play 数据库，分析 Hacker News 最热帖子的特性' })) as any;

    const sql = await getTool('dory_create_work').execute({ ...ctx, locale: 'es' }, { userQuestion: 'SELECT COUNT(*) FROM orders' });
    assert.ok(sql && typeof sql === 'object' && 'title' in sql);
    assert.equal(sql.title, 'orders recuento');
    assert.equal(output.title, 'Hacker News 最热帖子的特性');
    assert.equal(works.works.get(output.workId)?.title, 'Hacker News 最热帖子的特性');
});

test('dory_create_work is idempotent for an external session', async () => {
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
        },
    } as unknown as WebActionServices);

    const first = (await getTool('dory_create_work').execute(ctx, { externalSessionId: 'session-1', title: 'Revenue check' })) as any;
    const second = (await getTool('dory_create_work').execute(ctx, { externalSessionId: 'session-1', connectionId: 'conn-1', title: 'Revenue check again' })) as any;

    assert.equal(first.workId, 'work-1');
    assert.equal(second.workId, 'work-1');
    assert.equal(second.connectionId, 'conn-1');
    assert.equal(works.works.size, 1);
});

test('dory_create_work continues a Chat Run across MCP tokens without replacing its session or metadata', async () => {
    const works = createWorksMock();
    const original = await works.create({
        organizationId: 'org-1',
        userId: 'user-1',
        externalSessionId: 'chat:chat-1',
        connectionId: 'conn-1',
        metadata: { source: 'internal_chat', chatId: 'chat-1', chatTurn: { requestId: 'turn-1' }, agentRunSummary: { findings: ['existing'] } },
    });
    const ctx = createContext({ db: { works } } as unknown as WebActionServices);
    const output = (await getTool('dory_create_work').execute(ctx, {
        workId: original.workId,
        requestId: 'turn-1',
        externalSessionId: 'another-agent',
        connectionId: 'conn-1',
    })) as typeof original;
    assert.equal(output.workId, original.workId);
    assert.equal(output.externalSessionId, 'chat:chat-1');
    assert.equal(works.works.size, 1);
    assert.deepEqual(original.metadata, { source: 'internal_chat', chatId: 'chat-1', chatTurn: { requestId: 'turn-1' }, agentRunSummary: { findings: ['existing'] } });
    assert.equal(original.tokenId, null);
    await assert.rejects(() => getTool('dory_create_work').execute(ctx, { workId: original.workId }), { code: 'TURN_REQUIRED' });
    await assert.rejects(() => getTool('dory_create_work').execute(ctx, { workId: original.workId, requestId: 'stale-turn' }), { code: 'TURN_NOT_FOUND' });
});

test('dory_create_work rejects invalid continuation instead of creating another Run', async () => {
    const works = createWorksMock();
    const ctx = createContext({ db: { works } } as unknown as WebActionServices);
    const input = { externalSessionId: 'external-1', connectionId: 'conn-1' };
    const original = (await getTool('dory_create_work').execute(ctx, input)) as { workId: string };
    for (const invalidCtx of [ctx, { ...ctx, userId: 'other-user' }, { ...ctx, organizationId: 'other-org' }]) {
        await assert.rejects(() => getTool('dory_create_work').execute(invalidCtx, { ...input, workId: invalidCtx === ctx ? 'missing' : original.workId }), {
            code: 'WORK_NOT_FOUND',
        });
    }
    await assert.rejects(() => getTool('dory_create_work').execute(ctx, { workId: original.workId, connectionId: 'other-connection' }), { code: 'WORK_CONNECTION_MISMATCH' });
    await assert.rejects(() => getTool('dory_create_work').execute(ctx, { ...input, workId: '   ' }));
    works.works.get(original.workId).archivedAt = new Date();
    await assert.rejects(() => getTool('dory_create_work').execute(ctx, { ...input, workId: original.workId }), { code: 'WORK_NOT_FOUND' });
    assert.equal(works.works.size, 1);
});

test('external conversations stay separate even when titles match; unidentified calls remain independent', async () => {
    const works = createWorksMock();
    const ctx = createContext({ db: { works } } as unknown as WebActionServices);
    const ids = [];
    for (const externalSessionId of ['first', 'second', undefined, undefined]) {
        const output = (await getTool('dory_create_work').execute(ctx, { externalSessionId, title: 'Same question' })) as { workId: string };
        ids.push(output.workId);
    }
    assert.equal(new Set(ids).size, 4);
});

test('dory_create_work can fill a default title when reusing an external session', async () => {
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
        },
    } as unknown as WebActionServices);

    const first = (await getTool('dory_create_work').execute(ctx, { externalSessionId: 'session-1' })) as any;
    const second = (await getTool('dory_create_work').execute(ctx, { externalSessionId: 'session-1', userQuestion: 'Show order volume by day' })) as any;

    assert.equal(first.workId, 'work-1');
    assert.equal(second.workId, 'work-1');
    assert.equal(second.title, 'Show order volume by day');
    assert.equal(works.works.get(second.workId)?.title, 'Show order volume by day');
});

test('dory_finish_work persists agent summary metadata and status', async () => {
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
        },
    } as unknown as WebActionServices);

    const work = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: 'Analyze HN hot posts' })) as any;
    const output = (await getTool('dory_finish_work').execute(ctx, {
        workId: work.workId,
        status: 'completed',
        summaryTitle: 'HN hot posts analysis',
        findings: ['Story scores are concentrated in the middle of the sampled range.'],
        steps: ['Queried story score distribution', 'Created editable SQL tabs'],
    })) as any;

    assert.equal(output.status, 'completed');
    assert.equal(output.workspaceUrl, 'https://dory.test/org-1/agent-runs/work-1/workspace/conn-1');
    assert.deepEqual(output.findings, ['Story scores are concentrated in the middle of the sampled range.']);
    assert.deepEqual(output.steps, ['Queried story score distribution', 'Created editable SQL tabs']);
    assert.deepEqual(works.works.get(work.workId)?.metadata?.agentRunSummary, {
        summaryTitle: 'HN hot posts analysis',
        findings: ['Story scores are concentrated in the middle of the sampled range.'],
        steps: ['Queried story score distribution', 'Created editable SQL tabs'],
        sections: [
            {
                summaryTitle: 'HN hot posts analysis',
                findings: ['Story scores are concentrated in the middle of the sampled range.'],
                steps: ['Queried story score distribution', 'Created editable SQL tabs'],
                finishedAt: '2026-06-01T00:00:00.000Z',
            },
        ],
        updatedAt: '2026-06-01T00:00:00.000Z',
    });
    assert.equal(works.works.get(work.workId)?.status, 'completed');
    assert.equal(works.events.at(-1)?.toolName, 'dory_finish_work');
    assert.equal(works.events.at(-1)?.status, 'success');
});

test('dory_finish_work can finish a setup check without inventing analytical findings', async () => {
    const works = createWorksMock();
    const ctx = createContext({ db: { works } } as unknown as WebActionServices);
    const work = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: 'Check semantic context' })) as any;
    const output = (await getTool('dory_finish_work').execute(ctx, {
        workId: work.workId,
        status: 'completed',
        summaryTitle: 'Semantic context check completed',
        findings: [],
        steps: ['Confirmed that semantic context was automatically applied.'],
    })) as any;

    assert.equal(output.status, 'completed');
    assert.deepEqual(output.findings, []);
    assert.deepEqual(works.finishInputs.at(-1)?.findings, []);
    assert.deepEqual(output.steps, ['Confirmed that semantic context was automatically applied.']);
});

test('dory_finish_work accepts a structured, evidence-backed primary Finding', async () => {
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
        },
    } as unknown as WebActionServices);

    const work = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: 'Validate payment incident' })) as any;
    await getTool('dory_finish_work').execute(ctx, {
        workId: work.workId,
        status: 'completed',
        findings: [
            {
                title: 'Atlas Pay failure rate was 36.84% during the incident week.',
                evidenceArtifactIds: ['artifact-payment-incident'],
                isPrimary: true,
                presentation: {
                    metricLabel: 'Atlas Pay failure rate',
                    metricValue: '36.84',
                    metricUnit: '%',
                    timeframe: '2026-05-11 to 2026-05-17',
                    dimensions: ['Atlas Pay', 'payments'],
                    facts: [
                        { label: 'Failed payments', value: '7' },
                        { label: 'Total payments', value: '19' },
                    ],
                },
            },
        ],
        steps: ['Ran read-only payment incident query', 'Preserved the result set as evidence'],
    });

    assert.deepEqual(works.finishInputs.at(-1)?.findings, [
        {
            title: 'Atlas Pay failure rate was 36.84% during the incident week.',
            evidenceArtifactIds: ['artifact-payment-incident'],
            isPrimary: true,
            presentation: {
                metricLabel: 'Atlas Pay failure rate',
                metricValue: '36.84',
                metricUnit: '%',
                timeframe: '2026-05-11 to 2026-05-17',
                dimensions: ['Atlas Pay', 'payments'],
                facts: [
                    { label: 'Failed payments', value: '7' },
                    { label: 'Total payments', value: '19' },
                ],
            },
        },
    ]);
});

test('dory_finish_work preserves Agent-authored trend conclusions and selected facts without deriving a summary', async () => {
    const works = createWorksMock();
    const ctx = createContext({ db: { works } } as unknown as WebActionServices);
    const work = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: '月度净收入与订单趋势' })) as { workId: string };
    const finding = {
        title: '净收入在 3 月达峰后回落',
        content: '3 月净收入与订单数均达峰，随后净收入连续三个月回落，6 月较峰值下降 9.10%。',
        evidenceArtifactIds: ['artifact-monthly'],
        isPrimary: true,
        presentation: {
            timeframe: '2026 年 1—6 月',
            facts: [
                { label: '3 月峰值净收入', value: '199,414.66' },
                { label: '6 月净收入', value: '181,273.27' },
                { label: '较峰值下降', value: '9.10%' },
            ],
        },
    };

    await getTool('dory_finish_work').execute(ctx, {
        workId: work.workId,
        status: 'completed',
        findings: [finding],
        steps: ['Analyzed the monthly SQL results.'],
    });

    assert.deepEqual(works.finishInputs.at(-1)?.findings, [finding]);
});

test('dory_finish_work appends continuation findings and steps without replacing existing summary', async () => {
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
        },
    } as unknown as WebActionServices);

    const work = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: 'Analyze orders' })) as any;
    await getTool('dory_finish_work').execute(ctx, {
        workId: work.workId,
        status: 'completed',
        summaryTitle: 'Initial order analysis',
        findings: ['Pending orders are the largest status group.'],
        steps: ['Created order status tab', 'Ran baseline distribution query'],
    });
    const output = (await getTool('dory_finish_work').execute(ctx, {
        workId: work.workId,
        status: 'completed',
        findings: ['One-year order status distribution matches the baseline pattern.'],
        steps: ['Continued from human-edited workspace', 'Added one-year comparison tab'],
    })) as any;

    assert.deepEqual(output.findings, ['Pending orders are the largest status group.', 'One-year order status distribution matches the baseline pattern.']);
    assert.deepEqual(output.steps, ['Created order status tab', 'Ran baseline distribution query', 'Continued from human-edited workspace', 'Added one-year comparison tab']);
    assert.deepEqual(works.works.get(work.workId)?.metadata?.agentRunSummary, {
        summaryTitle: 'Initial order analysis',
        findings: ['Pending orders are the largest status group.', 'One-year order status distribution matches the baseline pattern.'],
        steps: ['Created order status tab', 'Ran baseline distribution query', 'Continued from human-edited workspace', 'Added one-year comparison tab'],
        sections: [
            {
                summaryTitle: 'Initial order analysis',
                findings: ['Pending orders are the largest status group.'],
                steps: ['Created order status tab', 'Ran baseline distribution query'],
                finishedAt: '2026-06-01T00:00:00.000Z',
            },
            {
                summaryTitle: null,
                findings: ['One-year order status distribution matches the baseline pattern.'],
                steps: ['Continued from human-edited workspace', 'Added one-year comparison tab'],
                finishedAt: '2026-06-01T00:00:00.000Z',
            },
        ],
        updatedAt: '2026-06-01T00:00:00.000Z',
    });
});

test('dory_finish_work rejects work owned by another user', async () => {
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
        },
    } as unknown as WebActionServices);
    const work = (await getTool('dory_create_work').execute(ctx, { title: 'Owned run' })) as any;
    const otherCtx = {
        ...ctx,
        userId: 'user-2',
    } as ActionContext<WebActionServices>;

    await assertRejectsCode(
        () =>
            getTool('dory_finish_work').execute(otherCtx, {
                workId: work.workId,
                status: 'completed',
                findings: ['Should not write'],
                steps: ['Attempted unauthorized finish'],
            }),
        'WORK_NOT_FOUND',
    );
});

test('non-SQL MCP facade tools record standalone Agent activity without creating a work', async () => {
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
            connections: {
                list: async () => [],
            },
        },
    } as unknown as WebActionServices);

    const output = (await getTool('dory_list_connections').execute(ctx, { includeRecent: true })) as any;
    assert.deepEqual(output.connections, []);
    assert.equal(works.works.size, 0);
    assert.equal(works.activities[0].toolName, 'dory_list_connections');
    const work = (await getTool('dory_create_work').execute(ctx, { title: 'SQL analysis', connectionId: 'conn-1' })) as any;
    await getTool('dory_list_connections').execute(ctx, { workId: work.work.workId, includeRecent: true });
    assert.equal(works.works.size, 1);
    assert.equal(works.events.at(-1)?.toolName, 'dory_list_connections');
    assert.equal(getTool('dory_compare_schema').inputSchema.safeParse({ comparisonId: 'cmp_1' }).success, true);
    assert.equal(getTool('dory_analyze_database_changes').inputSchema.safeParse({ runId: 'cmprun_1' }).success, true);
});

test('knowledge search returns summaries while successful detail reads record immutable usage', async () => {
    const works = createWorksMock();
    const source = {
        id: 'source-age',
        organizationId: 'org-1',
        knowledgeModelId: 'model-1',
        connectionId: 'conn-1',
        fileName: 'Age.md',
        format: 'markdown',
        contentText: 'Customer age in whole years.',
        byteSize: 28,
        systemRole: null,
        createdBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        folderId: null,
        projectId: null,
        projectName: null,
        connectorId: null,
        connectorProvider: null,
        sourceUrl: null,
        remotePath: null,
        remoteRevision: null,
    };
    const model = { id: 'model-1', name: 'Customer profile', updatedAt: new Date(), businessContextMd: 'Customer guide' };
    const knowledge = {
        listModels: async () => [model],
        searchKnowledgeSources: async () => [source],
        getModel: async () => model,
        getKnowledgeSource: async ({ id }: { id: string }) => {
            if (id !== source.id) throw new Error('Knowledge source not found.');
            return source;
        },
    };
    const ctx = createContext(
        {
            db: { works, knowledge },
        } as unknown as WebActionServices,
        ['knowledge:read', 'analysis:run'],
    );
    const work = (await getTool('dory_create_work').execute(ctx, { title: 'Knowledge run', connectionId: 'conn-1' })) as any;
    works.events.length = 0;

    const standaloneSearch = (await getTool('dory_read').execute(ctx, {
        operation: 'run',
        actionId: 'knowledge.searchKnowledge',
        input: { connectionId: 'conn-1', query: 'age' },
    })) as any;
    assert.equal(standaloneSearch.data.models[0].knowledgeSources[0].fileName, 'Age.md');
    assert.equal(works.activities[0].actionId, 'knowledge.searchKnowledge');

    const search = (await getTool('dory_read').execute(ctx, {
        operation: 'run',
        actionId: 'knowledge.searchKnowledge',
        input: { connectionId: 'conn-1', query: 'age' },
        workId: work.workId,
        projection: 'mcp',
    })) as any;
    assert.equal(search.data.models[0].knowledgeSources[0].fileName, 'Age.md');
    assert.equal('contentText' in search.data.models[0].knowledgeSources[0], false);
    assert.equal(works.knowledgeUsage.length, 0);
    assert.equal(works.events[0].actionId, 'knowledge.searchKnowledge');

    for (let read = 0; read < 2; read += 1) {
        await getTool('dory_read').execute(ctx, {
            operation: 'run',
            actionId: 'knowledge.getKnowledgeSource',
            input: { knowledgeModelId: 'model-1', id: source.id, connectionId: 'conn-1' },
            workId: work.workId,
            projection: 'mcp',
        });
    }
    assert.equal(works.knowledgeUsage.length, 1);
    assert.equal(works.knowledgeUsage[0].useCount, 2);
    assert.deepEqual(works.knowledgeUsage[0].assetSnapshot, {
        title: 'Age.md',
        knowledgeModelId: 'model-1',
        knowledgeModelName: 'Customer profile',
        deepLink: '/org-1/knowledge/model-1?tab=documents&file=source-age',
    });
    assert.equal(works.events.filter(event => event.actionId === 'knowledge.getKnowledgeSource').length, 2);

    await assert.rejects(() =>
        getTool('dory_read').execute(ctx, {
            operation: 'run',
            actionId: 'knowledge.getKnowledgeSource',
            input: { knowledgeModelId: 'model-1', id: 'missing', connectionId: 'conn-1' },
            workId: work.workId,
        }),
    );
    assert.equal(works.knowledgeUsage.length, 1);
    assert.equal(works.knowledgeUsage[0].useCount, 2);
});

test('knowledge readers discover registered lists but cannot discover writable operations through dory_read', async () => {
    const ctx = createContext({ db: {} } as unknown as WebActionServices, ['knowledge:read']);
    const output = (await getTool('dory_read').execute(ctx, { operation: 'list' })) as any;
    const actionIds = output.actions.map((action: any) => action.id);

    assert.ok(actionIds.includes('knowledge.get'));
    assert.ok(!actionIds.includes('knowledge.delete'));
    assert.equal(actionIds.includes('knowledge.listDefinitions'), false);
    assert.ok(actionIds.includes('knowledge.listVerifiedQueries'));
    assert.ok(actionIds.includes('knowledge.listKnowledgeSources'));
    assert.ok(actionIds.includes('knowledge.searchKnowledge'));
    assert.ok(!actionIds.includes('knowledge.getDefinition'));
});

test('schema Comparison MCP contracts accept saved and create-and-run paths', () => {
    const compare = getTool('dory_compare_schema');
    assert.equal(compare.inputSchema.safeParse({ comparisonId: 'cmp_1', workId: 'work-1' }).success, true);
    assert.equal(
        compare.inputSchema.safeParse({
            name: 'Production vs Staging',
            source: { connectionId: 'conn-source', database: 'app' },
            target: { connectionId: 'conn-target', database: 'app' },
            schemaFilter: ['public'],
            objectTypes: ['table', 'column', 'index', 'constraint', 'view'],
            workId: 'work-1',
        }).success,
        true,
    );
    assert.equal(compare.inputSchema.safeParse({ workId: 'work-1' }).success, false);

    const analyze = getTool('dory_analyze_database_changes');
    assert.equal(analyze.inputSchema.safeParse({ runId: 'cmprun_1', workId: 'work-1' }).success, true);
    assert.equal(analyze.inputSchema.safeParse({ comparisonId: 'cmp_1', workId: 'work-1' }).success, false);
});

test('strict MCP output schemas accept structured error envelopes', () => {
    const readonlyTool = getTool('dory_run_readonly_sql');
    const errorEnvelope = structuredMcpFacadeError(new Error('boom')).structuredContent;

    assert.equal(readonlyTool.outputSchema.safeParse(errorEnvelope).success, true);
});

test('registered MCP schema does not require SQL success fields for error outputs', async () => {
    const server = new McpServer({ name: 'dory-test', version: '1.0.0' });
    registerDoryMcpTools(server, {
        organizationId: 'org-1',
        userId: 'user-1',
        tokenId: 'token-1',
        scopes: ['query:read'],
        access: {
            source: 'local',
            organizationId: 'org-1',
            userId: 'user-1',
            isMember: true,
            role: 'member',
            permissions: getOrganizationPermissionMap('member'),
            organization: {
                id: 'org-1',
                slug: 'org-1',
                name: 'Org 1',
            },
        },
        requestOrigin: 'https://dory.test',
    });

    const client = new Client({ name: 'dory-test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    try {
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
        const tools = await client.listTools();
        const readonlyTool = tools.tools.find(tool => tool.name === 'dory_run_readonly_sql');
        assert.ok(readonlyTool?.outputSchema);

        const required = Array.isArray(readonlyTool.outputSchema.required) ? readonlyTool.outputSchema.required : [];
        assert.equal(required.includes('result'), false);
        assert.equal(required.includes('columns'), false);
        assert.equal(required.includes('rowCount'), false);
        const artifactSchema = (readonlyTool.outputSchema.properties as any).artifacts.items;
        assert.ok(artifactSchema.properties.namingSource);
        assert.ok(artifactSchema.properties.namingRequestId);
        assert.deepEqual(artifactSchema.required.sort(), ['artifactId', 'resultSetId', 'rowCount', 'title']);
        assert.ok((readonlyTool.outputSchema.properties as any)?.error, 'Expected error envelope in SQL output schema.');
    } finally {
        await client.close().catch(() => undefined);
        await server.close().catch(() => undefined);
    }
});

test('dory_list_connections returns agent-oriented connection context', async () => {
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
            connections: {
                list: async () => [
                    {
                        connection: {
                            id: 'conn-1',
                            name: 'Warehouse',
                            type: 'postgres',
                            database: 'analytics',
                            environment: 'prod',
                            updatedAt: new Date('2026-06-01T00:00:00.000Z'),
                        },
                        identities: [
                            {
                                id: 'identity-1',
                                isDefault: true,
                                database: 'analytics_ro',
                            },
                        ],
                    },
                ],
            },
        },
    } as unknown as WebActionServices);

    const work = (await getTool('dory_create_work').execute(ctx, { title: 'Connection discovery' })) as any;
    const output = (await getTool('dory_list_connections').execute(ctx, { includeRecent: true, workId: work.workId })) as any;

    assert.equal(output.work.workId, 'work-1');
    assert.equal(output.workspaceUrl, 'https://dory.test/org-1/agent-runs/work-1');
    assert.deepEqual(output.connections, [
        {
            connectionId: 'conn-1',
            name: 'Warehouse',
            type: 'postgres',
            environment: 'prod',
            defaultDatabase: 'analytics',
            lastUsedAt: null,
            permissionsSummary: 'read-only SQL, schema exploration, workspace tabs, and saved queries according to granted scopes',
        },
    ]);
});

test('dory_workspace_tabs manages SQL and table workspace tabs through internal actions', async () => {
    const savedTabs = new Map<string, any>();
    savedTabs.set('tab-1', {
        tabId: 'tab-1',
        userId: 'user-1',
        connectionId: 'conn-1',
        workId: 'work-1',
        tabType: 'sql',
        tabName: 'Existing',
        content: 'select 1',
        orderIndex: 0,
        createdAt: '2026-06-01T00:00:00.000Z',
    });
    const deleted: string[] = [];
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
            tabState: {
                loadAllTab: async (_userId: string, _connectionId: string, workId?: string | null) =>
                    [...savedTabs.values()].filter(tab => (tab.workId ?? null) === (workId ?? null)),
                loadTabStateById: async (tabId: string) => savedTabs.get(tabId) ?? null,
                saveTabState: async (payload: any) => {
                    savedTabs.set(payload.tabId, {
                        tabId: payload.tabId,
                        userId: payload.userId,
                        connectionId: payload.connectionId,
                        workId: payload.workId ?? null,
                        ...payload.state,
                        resultMeta: payload.resultMeta ?? null,
                    });
                },
                updateTabName: async ({ tabId, newName }: any) => {
                    savedTabs.set(tabId, {
                        ...savedTabs.get(tabId),
                        tabName: newName,
                    });
                },
                deleteTabState: async (tabId: string) => {
                    deleted.push(tabId);
                    savedTabs.delete(tabId);
                },
            },
        },
    } as unknown as WebActionServices);
    const tool = getTool('dory_workspace_tabs');
    const initialWork = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', externalSessionId: 'session-1', title: 'Workspace tabs' })) as any;
    const work = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', externalSessionId: 'session-1' })) as any;
    assert.equal(work.workId, initialWork.workId);
    assert.equal(works.works.size, 1);

    const listed = (await tool.execute(ctx, { operation: 'list', connectionId: 'conn-1', workId: work.workId })) as any;
    assert.equal(listed.tabs.length, 1);
    assert.equal(listed.work.workId, 'work-1');

    const created = (await tool.execute(ctx, {
        operation: 'create_sql',
        connectionId: 'conn-1',
        workId: work.workId,
        sql: 'select 2',
        tabName: 'Created',
    })) as any;
    assert.equal(savedTabs.get(created.tabId).content, 'select 2');
    assert.equal(created.work.workId, 'work-1');
    assert.equal(savedTabs.get(created.tabId).workId, 'work-1');

    const appended = (await tool.execute(ctx, {
        operation: 'append_sql',
        connectionId: 'conn-1',
        workId: work.workId,
        tabId: 'tab-1',
        sql: 'select 3',
        appendSeparator: '\n-- next\n',
    })) as any;
    assert.deepEqual(appended.workspaceAction, {
        mode: 'append_to_tab',
        tabId: 'tab-1',
        tabName: 'Existing',
        status: 'updated',
    });
    assert.equal(savedTabs.get('tab-1').content, 'select 1;\n-- next\nselect 3;');

    await tool.execute(ctx, {
        operation: 'replace_sql',
        connectionId: 'conn-1',
        workId: work.workId,
        tabId: 'tab-1',
        sql: 'select 4',
        tabName: 'Replaced',
    });
    assert.equal(savedTabs.get('tab-1').content, 'select 4;');
    assert.equal(savedTabs.get('tab-1').tabName, 'Replaced');

    const tableTab = (await tool.execute(ctx, {
        operation: 'open_table',
        connectionId: 'conn-1',
        workId: work.workId,
        databaseName: 'analytics',
        tableName: 'orders',
    })) as any;
    assert.equal(savedTabs.get(tableTab.tabId).tabType, 'table');
    assert.equal(savedTabs.get(tableTab.tabId).tableName, 'orders');

    await tool.execute(ctx, {
        operation: 'delete',
        connectionId: 'conn-1',
        workId: work.workId,
        tabId: 'tab-1',
    });
    assert.deepEqual(deleted, ['tab-1']);
    const finished = (await getTool('dory_finish_work').execute(ctx, { workId: work.workId, status: 'completed', findings: [], steps: ['Updated workspace'] })) as {
        work: { workId: string };
    };
    assert.equal(finished.work.workId, initialWork.workId);
    assert.equal(works.works.size, 1);
    assert.ok(works.events.every(event => event.workId === initialWork.workId));
});

test('dory_workspace_tabs reports tab work mismatches clearly', async () => {
    const savedTabs = new Map<string, any>();
    savedTabs.set('tab-other', {
        tabId: 'tab-other',
        userId: 'user-1',
        connectionId: 'conn-1',
        workId: 'work-other',
        tabType: 'sql',
        tabName: 'Other work',
        content: 'select 1',
    });
    const works = createWorksMock();
    const ctx = createContext({
        db: {
            works,
            tabState: {
                loadAllTab: async (_userId: string, _connectionId: string, workId?: string | null) =>
                    [...savedTabs.values()].filter(tab => (tab.workId ?? null) === (workId ?? null)),
                loadTabStateById: async (tabId: string) => savedTabs.get(tabId) ?? null,
                saveTabState: async () => {},
            },
        },
    } as unknown as WebActionServices);
    const work = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', title: 'Current work' })) as any;

    await assertRejectsCode(
        () =>
            getTool('dory_workspace_tabs').execute(ctx, {
                operation: 'append_sql',
                connectionId: 'conn-1',
                workId: work.workId,
                tabId: 'tab-other',
                sql: 'select 2',
            }),
        'SQL_TAB_WORK_MISMATCH',
    );
});

test('dory_saved_queries dispatches v1 operations and preserves write scope checks', async () => {
    const calls: Array<{ method: string; payload: any }> = [];
    const works = createWorksMock();
    const services = {
        db: {
            savedQueries: {
                list: async (payload: any) => {
                    calls.push({ method: 'list', payload });
                    return [{ id: 'query-1', title: 'Revenue', sqlText: 'select 1' }];
                },
                getById: async (payload: any) => {
                    calls.push({ method: 'getById', payload });
                    return { id: payload.id, title: 'Revenue', sqlText: 'select 1' };
                },
                create: async (payload: any) => {
                    calls.push({ method: 'create', payload });
                    return { id: 'query-2', ...payload };
                },
                update: async (payload: any) => {
                    calls.push({ method: 'update', payload });
                    return { id: payload.id, ...payload.patch };
                },
                delete: async (payload: any) => {
                    calls.push({ method: 'delete', payload });
                },
            },
            works,
        },
    } as unknown as WebActionServices;
    const ctx = createContext(services);
    const tool = getTool('dory_saved_queries');
    const work = (await getTool('dory_create_work').execute(ctx, { connectionId: 'conn-1', externalSessionId: 'session-1', title: 'Saved queries' })) as any;

    assert.equal(((await tool.execute(ctx, { operation: 'list', connectionId: 'conn-1', workId: work.workId })) as any).savedQueries.length, 1);
    assert.equal(((await tool.execute(ctx, { operation: 'get', connectionId: 'conn-1', workId: work.workId, id: 'query-1' })) as any).savedQuery.id, 'query-1');
    await tool.execute(ctx, { operation: 'create', connectionId: 'conn-1', workId: work.workId, title: 'New', sqlText: 'select 2' });
    await tool.execute(ctx, { operation: 'update', connectionId: 'conn-1', workId: work.workId, id: 'query-1', title: 'Updated' });
    const deleted = (await tool.execute(ctx, { operation: 'delete', connectionId: 'conn-1', workId: work.workId, id: 'query-1' })) as any;
    assert.deepEqual(deleted.deleted, ['query-1']);
    assert.equal(deleted.work.workId, 'work-1');
    assert.deepEqual(
        calls.map(call => call.method),
        ['list', 'getById', 'create', 'update', 'delete'],
    );
    assert.equal(calls[2]?.payload.title, 'New');
    assert.deepEqual(calls[3]?.payload.patch, { title: 'Updated' });

    const readOnlyCtx = createContext(services, ['connections:read', 'saved_queries:read']);
    await assert.rejects(
        () =>
            tool.execute(readOnlyCtx, {
                operation: 'create',
                connectionId: 'conn-1',
                workId: work.workId,
                title: 'Denied',
                sqlText: 'select 1',
            }),
        /Missing action scope "saved_queries:write"/,
    );
});

test('MCP Artifact previews read persisted rows within the authorized organization', async () => {
    const readInputs: unknown[] = [];
    const artifact = {
        id: 'artifact-1',
        type: 'result_set',
        title: 'Evidence',
        status: 'ready',
        resourceId: 'rs-1',
        parentArtifactId: null,
        sourceResultSetId: 'rs-1',
        connectionId: 'conn-1',
        connectionName: 'Commerce',
        workId: null,
        agentRunId: null,
        runTitle: null,
        comparisonId: null,
        comparisonName: null,
        sourceType: 'query-run',
        createdByActorType: 'mcp',
        createdByActorId: 'user-1',
        createdByName: 'Demo User',
        rowCount: 1,
        byteSize: 100,
        fileName: null,
        fileFormat: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        expiresAt: null,
        pinnedAt: null,
        pinnedByActorId: null,
        retentionDays: null,
        usedByCount: 0,
        chartState: null,
        resultSet: null,
        workspaceTarget: null,
        downloadUrl: null,
        usedBy: [],
    };
    const services = {
        db: {
            artifacts: { get: async () => artifact },
            resultSets: {
                readRows: async (input: unknown) => {
                    readInputs.push(input);
                    return { rows: [{ revenue: 123.45 }], columns: [{ name: 'revenue' }], rowCount: 1 };
                },
            },
        },
    } as unknown as WebActionServices;
    const output = (await getTool('dory_artifacts').execute(createContext(services), { artifactId: 'artifact-1', previewRows: 20 })) as { preview: { rows: unknown[] } };
    assert.deepEqual(output.preview.rows, [{ revenue: 123.45 }]);
    assert.deepEqual(readInputs, [{ organizationId: 'org-1', resultSetId: 'rs-1', offset: 0, limit: 20 }]);
    await assert.rejects(() => getTool('dory_artifacts').execute(createContext(services, []), { artifactId: 'artifact-1' }));
    assert.equal(readInputs.length, 1, 'Missing query scope must fail before reading rows.');
});

test('MCP cannot create server-owned chat evidence or save state through metadata', async () => {
    const works = createWorksMock();
    const ctx = createContext({ db: { works } as any });
    await assertRejectsCode(() => getTool('dory_create_work').execute(ctx, { metadata: { source: 'internal_chat', chatTurn: { evidence: { forged: {} } } } }), 'RESERVED_METADATA');
});

test('memory requires explicit personal consent, follows the credential and never logs Markdown', async () => {
    const tool = getTool('dory_read_memory');
    assert.equal(tool.annotations?.readOnlyHint, true);
    assert.equal(
        getPublicDoryMcpTools(undefined, true).some(t => t.name === tool.name),
        false,
    );
    const works = createWorksMock();
    const reads: string[] = [];
    let revision = 2;
    const db = {
        works,
        knowledge: {
            listModels: async () => [
                { id: 'team', dataSources: [{ connectionId: 'a' }] },
                { id: 'restricted', dataSources: [{ connectionId: 'a' }, { connectionId: 'b' }] },
            ],
            memory: {
                read: async ({ userId, knowledgeModelId, connectionId }: { userId: string; knowledgeModelId?: string; connectionId: string }) => {
                    reads.push(knowledgeModelId ?? userId);
                    return {
                        id: 'hidden-document-id',
                        knowledgeModelId: knowledgeModelId ?? null,
                        connectionId,
                        revision,
                        contentText: knowledgeModelId ? 'Team' : 'P🌍' + userId,
                    };
                },
            },
        },
    };
    const run = async (principalId: string, scopes: string[], input: Record<string, unknown> = {}, principalType = 'user') => {
        const ctx = createContext({ db } as unknown as WebActionServices, scopes, {
            userId: principalId,
            actor: { type: 'mcp', id: 'token', scopes, metadata: { principalType, principalId, allowedConnectionIds: ['a', 'app_snapshot'] } },
            access: { isMember: true, permissions: getOrganizationPermissionMap('owner') },
        });
        return (await tool.execute(ctx, { connectionId: 'a', ...input })) as {
            visibleScopes: string[];
            documents: Array<{ scope: string; revision: number; markdown: string; offset: number }>;
            nextCursor: string | null;
        };
    };
    const authorized = ['read', 'memory:read:self'];
    assert.deepEqual((await run('alice', ['read', 'write'])).visibleScopes, ['team']);
    assert.deepEqual((await run('agent', authorized, {}, 'service')).visibleScopes, ['team']);
    assert.deepEqual((await run('alice', authorized, { connectionId: 'app_snapshot' })).visibleScopes, ['team']);
    assert.deepEqual(reads, ['team', 'team']);
    const first = await run('alice', authorized, { maxChars: 2 });
    assert.deepEqual(first.visibleScopes, ['personal', 'team']);
    assert.equal(first.documents[0]?.markdown, 'P');
    assert.ok(first.nextCursor);
    const next = await run('alice', authorized, { cursor: first.nextCursor });
    assert.deepEqual(
        next.documents.map(d => [d.scope, d.revision, d.markdown, d.offset]),
        [
            ['personal', 2, '🌍alice', 1],
            ['team', 2, 'Team', 0],
        ],
    );
    assert.equal(next.nextCursor, null);
    assert.doesNotMatch(JSON.stringify(next), /hidden-document-id/);
    await assertRejectsCode(() => run('bob', authorized, { cursor: first.nextCursor }), 'STALE_CURSOR');
    assert.equal((await run('bob', authorized)).documents[0]?.markdown, 'P🌍bob');
    revision++;
    await assertRejectsCode(() => run('alice', authorized, { cursor: first.nextCursor }), 'STALE_CURSOR');
    await assertRejectsCode(() => run('alice', authorized, { connectionId: 'b' }), 'FORBIDDEN');
    await assertRejectsCode(() => run('alice', ['query:read']), 'FORBIDDEN');
    await assert.rejects(run('alice', authorized, { userId: 'bob' }));
    assert.equal(reads.includes('restricted'), false);
    assert.doesNotMatch(JSON.stringify(works.activities), /🌍|hidden-document-id|Team|nextCursor|revision/);
});

test('object memory follows the Work base, connection and personal grant, with full text available via a bound cursor', async () => {
    const { readMcpMemory } = await import('@/lib/server/mcp/memory');
    const target = { connectionId: 'a', database: 'sales', schema: 'public', table: 'orders' };
    const contentText = 'Net revenue. '.repeat(600);
    const works = createWorksMock();
    const db = {
        works,
        connections: { getById: async () => ({ connection: { type: 'postgres' } }) },
        knowledge: {
            listModels: async () => ['finance', 'ops'].map(id => ({ id, name: id, dataSources: [{ connectionId: 'a' }] })),
            memory: { read: async () => null },
            objects: {
                readContext: async () => ({
                    documents: [
                        { knowledgeModelId: 'finance', sourceId: 'net', target, contentText, revision: 2 },
                        { knowledgeModelId: 'ops', sourceId: 'gross', target, contentText: 'Gross', revision: 4 },
                        { knowledgeModelId: 'finance', sourceId: 'other', target: { ...target, schema: 'other' }, contentText: 'Wrong schema', revision: 1 },
                    ],
                    memories: [
                        { id: 'p', target, knowledgeModelId: null, text: 'Private', revision: 3, visibility: 'personal' },
                        { id: 't', target, knowledgeModelId: null, text: 'Common', revision: 2, visibility: 'team' },
                    ],
                }),
            },
        },
    };
    const read = (modelIds: string[], personal: boolean, input: Record<string, unknown> = {}) => {
        const scopes = personal ? ['read', 'memory:read:self'] : ['read'];
        const ctx = createContext({ db, knowledgeAccess: { disabled: false, modelIds, connectionIds: ['a'] } } as unknown as WebActionServices, scopes, {
            userId: 'alice',
            actor: { type: 'mcp', id: 'token', scopes, metadata: { principalType: 'user', principalId: 'alice', allowedConnectionIds: ['a'] } },
            access: { isMember: true, permissions: getOrganizationPermissionMap('owner') },
        });
        return readMcpMemory(ctx, { connectionId: 'a', workId: 'work', target: { database: 'sales', schema: 'public', table: 'orders' }, ...input });
    };
    const first = await read(['finance'], false, { maxChars: 10 });
    assert.deepEqual(
        first.documents.map(row => [row.scope, row.markdown]),
        [
            ['team', 'Common'],
            ['team', 'Net '],
        ],
    );
    assert.ok(first.nextCursor);
    const next = await read(['finance'], false, { cursor: first.nextCursor });
    assert.equal(next.documents[0]?.markdown, contentText.slice(4));
    assert.equal(next.documents[0]?.object?.modelName, 'finance');
    await assertRejectsCode(() => read(['finance'], false, { cursor: first.nextCursor, workId: 'other' }), 'STALE_CURSOR');
    await assertRejectsCode(() => read(['finance'], false, { connectionId: 'denied' }), 'FORBIDDEN');
    assert.deepEqual(
        (await read(['finance', 'ops'], false)).documents.map(d => d.markdown),
        ['Common'],
    );
    assert.deepEqual(
        (await read([], true)).documents.map(d => d.markdown),
        ['Private', 'Common'],
    );
    const scopes = ['read', 'memory:read:self'];
    const ctx = createContext({ db } as unknown as WebActionServices, scopes, {
        userId: 'alice',
        actor: { type: 'mcp', id: 'token', scopes, metadata: { principalType: 'user', principalId: 'alice', allowedConnectionIds: ['a'] } },
        access: { isMember: true, permissions: getOrganizationPermissionMap('owner') },
    });
    const input = { connectionId: 'a', target: { database: 'sales', schema: 'public', table: 'orders' } };
    const tool = getTool('dory_read_memory');
    const result = await tool.execute(ctx, input);
    assert.match(JSON.stringify(result), /Private/);
    assert.doesNotMatch(JSON.stringify(result), /Gross|Net revenue/);
    assert.doesNotMatch(JSON.stringify([works.activities, works.events]), /Private|Common|orders|Net revenue|Gross|markdown|nextCursor/);
    await assertRejectsCode(() => readMcpMemory({ ...ctx, access: { ...ctx.access, isMember: false } }, input), 'FORBIDDEN');
    await assertRejectsCode(() => readMcpMemory({ ...ctx, actor: { ...ctx.actor, scopes: ['write', 'memory:read:self'] } }, input), 'FORBIDDEN');
    await assertRejectsCode(
        () => readMcpMemory({ ...ctx, services: { ...ctx.services, agentTurn: { workId: 'id', requestId: 'req', responseMessageId: 'response' } } }, input),
        'FORBIDDEN',
    );
    await assertRejectsCode(
        () => readMcpMemory({ ...ctx, services: { ...ctx.services, analysisScope: { connectionIds: ['a'], databasesByConnection: { a: 'other' } } } }, input),
        'FORBIDDEN',
    );
    await assert.rejects(tool.execute(ctx, { ...input, target: { ...input.target, objectType: 'schema' } }));
});

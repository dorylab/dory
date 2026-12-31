import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import type { ActionContext, ActionResult } from '@/lib/copilot/action/types';
import type { WorkbenchActor } from '@/lib/server/workbench-knowledge';
import { relationCatalog } from '@/lib/server/knowledge-memory/targets';
import { model } from './workbench-memory-model.fixture';
import { getOrganizationPermissionMap } from '@/lib/auth/organization-ac';

const require = createRequire(import.meta.url);
const marker = require.resolve('server-only');
require.cache[marker] = { id: marker, filename: marker, loaded: true, exports: {} } as NodeJS.Module;

// Keep these action tests offline, including provider selection and usage metering.
const alias = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (
            (context.parentURL?.includes('/copilot/action/server/llm-json.ts') && specifier === '@/lib/ai/execution/resolver') ||
            (context.parentURL?.includes('/ai/structured-output.ts') && specifier === './gateway')
        ) {
            return nextResolve(new URL('./workbench-memory-model.fixture.ts', import.meta.url).href, context);
        }
        return nextResolve(specifier, context);
    },
});
const { loadWorkbenchMemory, workbenchKnowledgePrompt, usedKnowledgeCitations } = await import('@/lib/server/workbench-knowledge');
const { withSqlMemoryReview } = await import('@/lib/copilot/action/server/review-memory');
const { PrivateContextUnavailable } = await import('@/lib/copilot/action/server/llm-json');

alias.deregister();

const personal = { id: 'private-id', connectionId: 'a', knowledgeModelId: null, contentText: 'Revenue uses paid_at. Secret cannot be cited.', revision: 3 };
const team = { id: 'shared-id', connectionId: 'a', knowledgeModelId: 'finance', contentText: 'Revenue uses created_at.', revision: 2 };

function actor() {
    const reads: string[] = [];
    const context = {
        actor: { id: 'alice', type: 'user', scopes: ['read'] },
        userId: 'alice',
        organizationId: 'org',
        currentConnectionId: 'a',
        runtime: 'web',
        access: { isMember: true, permissions: structuredClone(getOrganizationPermissionMap('owner')), sourceScope: { read: ['a'], write: [] } },
        services: {
            req: {},
            db: {
                connections: { getById: async (org: string, id: string) => (org === 'org' && id === 'a' ? { connection: { type: 'postgres' } } : null) },
                knowledge: {
                    listModels: async () => [
                        { id: 'finance', dataSources: [{ connectionId: 'a' }] },
                        { id: 'restricted', dataSources: [{ connectionId: 'a' }, { connectionId: 'b' }] },
                    ],
                    objects: {
                        readContext: async () => ({
                            documents: [],
                            memories: [
                                {
                                    id: 'example',
                                    knowledgeModelId: null,
                                    target: { connectionId: 'a', database: 'news', schema: 'public', table: 'rankings' },
                                    text: 'Distinct by story_id',
                                    revision: 1,
                                    origin: 'sql',
                                },
                            ],
                        }),
                    },
                    memory: {
                        read: async ({
                            organizationId,
                            userId,
                            connectionId,
                            knowledgeModelId,
                        }: {
                            organizationId: string;
                            userId: string;
                            connectionId: string;
                            knowledgeModelId?: string;
                        }) => {
                            reads.push([organizationId, userId, connectionId, knowledgeModelId ?? 'personal'].join(':'));
                            return knowledgeModelId === undefined ? personal : team;
                        },
                    },
                },
            },
        },
    } as unknown as WorkbenchActor;
    return { context, reads };
}

test('Copilot accepts only interactive, in-scope users, and separately checks every team source', async () => {
    const { context, reads } = actor();
    assert.deepEqual(await loadWorkbenchMemory(context, 'a', 'revenue'), [personal]);
    context.services.knowledgeAccess = { disabled: false, connectionIds: ['a'], modelIds: ['finance', 'restricted'] };
    assert.deepEqual(await loadWorkbenchMemory(context, 'a', 'revenue'), [personal]);
    context.services.knowledgeAccess = { disabled: false, connectionIds: ['a'], modelIds: ['finance'] };
    reads.length = 0;
    assert.deepEqual(await loadWorkbenchMemory(context, 'a', 'revenue'), [personal, team]);
    assert.deepEqual(reads, ['org:alice:a:personal', 'org:alice:a:finance']);
    for (const type of ['agent', 'mcp', 'automation'] as const) {
        assert.deepEqual(await loadWorkbenchMemory({ ...context, actor: { ...context.actor, type } }, 'a', 'revenue'), []);
    }
    assert.deepEqual(await loadWorkbenchMemory({ ...context, runtime: 'headless' }, 'a', 'revenue'), []);
    assert.deepEqual(await loadWorkbenchMemory({ ...context, userId: 'bob' }, 'a', 'revenue'), []);
    assert.deepEqual(await loadWorkbenchMemory({ ...context, services: { ...context.services, req: undefined } }, 'a', 'revenue'), []);
    assert.deepEqual(await loadWorkbenchMemory(context, 'b', 'revenue'), []);
    context.services.knowledgeAccess = { disabled: true, connectionIds: null };
    assert.deepEqual(await loadWorkbenchMemory(context, 'a', 'revenue'), []);
    context.services.knowledgeAccess = undefined;
    context.access.sourceScope = { read: [], write: [] };
    assert.deepEqual(await loadWorkbenchMemory(context, 'a', 'revenue'), []);
    assert.equal(reads.length, 2);
});

test('Copilot loads object notes only for the current relation and its allowed database', async t => {
    t.mock.method(relationCatalog, 'load', async () => ({ tables: [{ name: 'rankings', schema: 'public' }], views: [] }));
    const { context } = actor();
    const target = { connectionId: 'a', database: 'news', schema: 'public', table: 'rankings' };
    const prompt = async (t = target) => workbenchKnowledgePrompt([], 'generate', await loadWorkbenchMemory(context, 'a', 'stories', [t]));
    assert.match(await prompt(), /Distinct by story_id/);
    assert.doesNotMatch(await prompt({ ...target, schema: 'archive' }), /Distinct by story_id/);
    context.services.analysisScope = { connectionIds: ['a'], databasesByConnection: { a: ['archive'] } };
    assert.doesNotMatch(await prompt(), /Distinct by story_id/);
    context.services.analysisScope = { connectionIds: ['a'], knowledgeMode: 'none' };
    assert.equal(await prompt(), '');
});

test('personal memory follows the actual connection even without a team library and stays outside citations', async () => {
    const { context } = actor();
    context.services.knowledgeAccess = { disabled: false, connectionIds: ['b'], modelIds: ['another'] };
    assert.deepEqual(await loadWorkbenchMemory(context, 'a', 'revenue'), [personal]);
    context.services.knowledgeAccess = undefined;
    context.access.permissions.knowledge.read = false;
    assert.deepEqual(await loadWorkbenchMemory(context, 'a', 'revenue'), [personal]);
    const prompt = workbenchKnowledgePrompt([], 'generate', [personal]);
    assert.match(prompt, /paid_at/);
    assert.match(prompt, /RULES.md/);
    assert.match(prompt, /needsClarification/);
    assert.doesNotMatch(prompt, /private-id/);
    assert.deepEqual(usedKnowledgeCitations([], ['private-id']), []);
    assert.match(workbenchKnowledgePrompt([], 'preserve', [personal]), /preserve the original business semantics/);
});

const request: ActionContext = {
    organizationId: 'org',
    userId: 'alice',
    dialect: 'mysql',
    connectionId: 'a',
    instruction: 'Total revenue',
    sql: 'SELECT 1',
    memory: [personal, team],
    locale: 'en',
};
const ask = async () =>
    JSON.stringify({
        kind: 'ask',
        question: 'Which date?',
        options: [
            { id: '2', quote: 'created_at' },
            { id: '1', quote: 'paid_at' },
        ],
    });
const blocked = async (): Promise<ActionResult> => assert.fail('unresolved definitions must not reach SQL generation');
const success = async (ctx: ActionContext): Promise<ActionResult> => ({ title: 'SQL', explanation: ctx.instruction!, fixedSql: 'SELECT paid_at FROM orders', risk: 'low' });

test('verified SQL clarification is task-local, ordered by the displayed choices and authorizes no new references', async () => {
    const result = await withSqlMemoryReview(request, undefined, blocked, ask);
    assert.equal(result.needsClarification, true);
    assert.equal(result.fixedSql, request.sql);
    assert.match(result.explanation, /1\. .*created_at/);
    assert.doesNotMatch(JSON.stringify(result), /private-id|Secret|dory:\/\//);
    const choices = result.choices;
    assert.equal(choices?.length, 2);
    const reordered = await withSqlMemoryReview(request, { choices: choices?.slice().reverse(), answer: '1' }, blocked, ask);
    assert.equal(reordered.needsClarification, true);
    const retry = await withSqlMemoryReview(request, { choices, answer: 'continue' }, blocked, async () => '{"kind":"repeat"}');
    assert.equal(retry.needsClarification, true);
    const chosen = await withSqlMemoryReview(request, { choices, answer: '2' }, success, async () => assert.fail('exact menu replies require no additional model call'));
    assert.match(chosen.explanation, /Total revenue\n.*memory index 1/);
    assert.equal(chosen.needsClarification, undefined);
    assert.equal(request.instruction, 'Total revenue');
    for (const change of [{ userId: 'bob' }, { connectionId: 'b' }, { sql: 'SELECT 2' }, { memory: [team] }, { memory: [{ ...personal, revision: 4 }, team] }]) {
        const stale = await withSqlMemoryReview({ ...request, ...change }, { choices, answer: '2' }, blocked, ask);
        assert.equal(stale.needsClarification, true);
        assert.equal(stale.choices, undefined);
    }
});

test('clear or compatible definitions proceed and unsupported local-agent transports receive no memory', async () => {
    assert.equal((await withSqlMemoryReview(request, undefined, success, async () => '{"kind":"clear"}')).fixedSql, 'SELECT paid_at FROM orders');
    const answer = await withSqlMemoryReview({ ...request, memory: [personal] }, { answer: 'use paid_at' }, success);
    assert.match(answer.explanation, /use paid_at/);
    await withSqlMemoryReview(
        request,
        undefined,
        async ctx => {
            assert.equal(ctx.memory, undefined);
            return success(ctx);
        },
        async () => {
            throw new PrivateContextUnavailable();
        },
    );
    const result = await withSqlMemoryReview(request, undefined, blocked, ask);
    const retry = await withSqlMemoryReview(
        request,
        { answer: '2', choices: result.choices },
        async () => {
            throw new PrivateContextUnavailable();
        },
        ask,
    );
    assert.equal(retry.needsClarification, true);
});

test('inline generation, rewrite and preservation pass personal content only to protected, non-bridge requests', async () => {
    const { traces, modelCalls } = model;
    const { runInlineAskSqlGeneration } = await import('@/lib/copilot/action/server/inline-ask');
    const { runQuickActionServer } = await import('@/lib/copilot/action/server/runQuickActionServer');
    const { context } = actor();
    context.access.permissions.knowledge.read = false;
    const options = { actor: context, userId: context.userId, organizationId: context.organizationId, req: context.services.req, locale: 'en' as const };
    const schema = { candidateTables: [{ name: 'orders' }], schemaContext: 'orders(paid_at)' };
    const inline = { ...schema, prompt: 'Revenue', editorSql: '', connectionId: 'a', dialect: 'mysql' as const };
    const action = { ...schema, surface: 'sql' as const, instruction: 'Revenue', meta: { connectionId: 'a' }, lastExecution: { sql: 'SELECT 1', dialect: 'mysql' as const } };
    const generated = await runInlineAskSqlGeneration(inline, options);
    assert.equal(generated.fixedSql, 'SELECT paid_at FROM orders');
    assert.deepEqual(generated.knowledgeCitations, []);
    const rewrite = await runQuickActionServer('rewrite-sql', action, options);
    assert.deepEqual(rewrite.knowledgeCitations, []);
    const optimized = await runQuickActionServer('optimize-performance', action, options);
    assert.equal(optimized.fixedSql, 'SELECT 1');
    assert.deepEqual(
        modelCalls.map(c => c.context.feature),
        ['copilot_action_generate_sql', 'copilot_action_rewrite_sql', 'copilot_action_optimize_performance', 'copilot_action_knowledge_review'],
    );
    for (const i of [0, 1, 3]) {
        assert.match(modelCalls[i]!.prompt, /Secret cannot be cited/);
        assert.equal(modelCalls[i]!.captureContent, false);
        assert.equal(traces[i]?.captureContent, false);
    }
    assert.doesNotMatch(modelCalls[2]!.prompt, /Secret cannot be cited/);
    model.supportsPrivateContext = false;
    await runInlineAskSqlGeneration(inline, options);
    assert.equal(modelCalls.length, 5);
    assert.doesNotMatch(modelCalls[4]!.prompt, /Secret cannot be cited/);
});

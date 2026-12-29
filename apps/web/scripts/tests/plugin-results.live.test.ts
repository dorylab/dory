import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { pluginFixture } from './plugin-live-fixture';
import { setup } from '../../../../packages/create-app/templates/orders-example/tests/driver/fixture';

// Run once per engine. Only opt in with archives built by the local acceptance script.
const archives = process.env.DORY_TEST_ORDER_ARCHIVES?.split(',').filter(Boolean);
const postgres = process.env.DORY_TEST_PLUGIN_POSTGRES_ADMIN_URL;
test('installed drivers share Work, MCP, Chart, Report and Markdown evidence on ' + (postgres ? 'PostgreSQL' : 'PGlite'), { skip: !archives?.length }, async t => {
    const { owner, db, install } = await pluginFixture(t, postgres);
    const { validateAnalysisScope, saveWorkDraft } = await import('@/lib/server/work-documents');
    const { createChatAnalysis } = await import('@/lib/server/chat-analysis');
    const { getAgentExecutionTools } = await import('@/lib/server/agent-execution');
    const { rerunPluginResult } = await import('@/lib/server/plugin-results');
    const { openKnowledgeCatalog } = await import('@/lib/server/knowledge-metadata');
    const { runKnowledgeChecks, knowledgeInspection } = await import('@/lib/server/knowledge-schema-checks');
    for (const path of archives!) {
        await t.test(path.split('/').at(-1)!, async t => {
            const service = await setup(t);
            const { manifest, connectionId, connectionIds, access, ctx } = await install(path, { fields: service.config.remote });
            const { executeAction } = await import('@/lib/actions/server/execute');
            const { data: base } = await executeAction<{ id: string }>(ctx, 'knowledge.create', { name: manifest.id, connectionIds });
            const model = { ...owner, connectionId, knowledgeModelId: base.id };
            const catalog = await openKnowledgeCatalog(db, model, { write: true });
            assert.deepEqual(await catalog.databases(), []);
            const tables = await catalog.tables('');
            assert.deepEqual(tables.names, ['orders']);
            const facts = await tables.describe('orders');
            assert.equal(facts.schema?.origin, 'declared');
            assert.equal(facts.schema?.coverage, 'complete');
            // Binding starts a background baseline. Wait for the active claim rather than
            // racing a manual inspection against that first snapshot.
            for (let i = 0; ; i++) {
                const status = await knowledgeInspection(db, model);
                if (status.state === 'ready' && status.checkedAt) {
                    assert.deepEqual(status.changes, []);
                    break;
                }
                assert.ok(i < 200, JSON.stringify(status));
                await delay(50);
            }
            service.addDiscount();
            const schedule = (daily: boolean) => executeAction(ctx, 'knowledge.scheduleSchema', { connectionId, knowledgeModelId: base.id, daily });
            await schedule(true);
            await Promise.all([runKnowledgeChecks(db), runKnowledgeChecks(db)]);
            assert.equal((await db.knowledge.schemaChecks.due()).length, 0);
            await schedule(false);
            const changes = await knowledgeInspection(db, model);
            assert.match(JSON.stringify(changes.changes), /discount_amount/);
            const source = await db.knowledge.createKnowledgeSource({
                ...model,
                fileName: 'Revenue.md',
                contentText: 'Only valid orders count. Exclude cancelled orders.',
                createdBy: owner.userId,
            });
            const ref = 'dory://knowledge/' + base.id + '/sources/' + source.id;
            const analysisScope = await validateAnalysisScope(db, owner, { connectionIds, connectionMode: 'manual', knowledgeMode: 'manual', knowledgeModelId: base.id });
            const requestId = randomUUID(),
                chatId = randomUUID();
            await db.chat.createGlobalSession({ ...owner, id: chatId, metadata: { analysisScope } });
            const work = await db.works.startChatTurn({
                ...owner,
                requestId,
                externalSessionId: 'chat:' + chatId,
                metadata: { source: 'internal_chat', chatId, analysisScope, progressCheckpoints: true },
            });
            const sdk = createChatAnalysis({
                db,
                progressCheckpoints: true,
                ...owner,
                chatId,
                requestId,
                connectionId: null,
                analysisScope,
                locale: 'en',
                requestOrigin: 'http://localhost:3000',
                signal: new AbortController().signal,
                resolveWork: async () => work,
                access,
            });
            const invoke = (tool: string, input: Record<string, unknown>, toolCallId = randomUUID()) =>
                sdk.tools[tool]!.execute!(input, { toolCallId, context: undefined, messages: [], abortSignal: new AbortController().signal });
            const initial = await sdk.readInitialKnowledge(ref);
            assert.equal(initial.state, 'output-available');
            const monthly = {
                operation: 'read',
                connectionId,
                method: 'monthly',
                args: JSON.stringify({ table: 'orders', status: 'valid' }),
                usedKnowledgeRefs: [{ ref, sourceVersion: 1, reason: 'Exclude cancellations' }],
            };
            const callId = randomUUID();
            const [first, repeat] = await Promise.all([invoke('pluginSource', monthly, callId), invoke('pluginSource', monthly, callId)]);
            assert.deepEqual(first, repeat);
            const result = z
                .object({
                    artifactId: z.string(),
                    resultSetId: z.string(),
                    rows: z.array(z.object({ month: z.string(), amount: z.number() })),
                    limited: z.literal(false),
                    pluginSource: z.object({ driverId: z.string(), replayable: z.literal(true) }),
                    appliedKnowledge: z.array(z.object({ ref: z.string(), artifactId: z.string() })),
                })
                .parse(first);
            assert.equal(result.pluginSource.driverId, manifest.driver.id);
            assert.equal(result.rows.length, 12);
            assert.ok(result.rows.every(row => row.amount === 12000));
            assert.deepEqual(result.appliedKnowledge, [{ ref, artifactId: result.artifactId }]);
            assert.equal((await db.works.listEvents({ ...owner, workId: work.workId })).filter(e => e.toolName === 'dory_plugin_source').length, 1);
            const { artifactId } = result;
            const contentText = 'Only valid orders count.';
            const { data: definition } = await executeAction<{ id: string }>(ctx, 'knowledge.saveResultDefinition', {
                artifactId,
                knowledgeModelId: base.id,
                connectionId,
                fileName: 'Verified.md',
                contentText,
            });
            assert.equal((await db.knowledge.getKnowledgeSource({ ...owner, knowledgeModelId: base.id, id: definition.id })).contentText, contentText);
            const chart = await invoke('chartBuilder', { artifactId, chartType: 'line', xKey: 'month', yKeys: [{ key: 'amount' }] });
            assert.equal(z.object({ source: z.object({ artifactId: z.string() }) }).parse(chart).source.artifactId, artifactId);
            assert.deepEqual(z.object({ data: z.array(z.unknown()) }).parse(chart).data, result.rows);
            const doc = await db.workDocuments.create({
                ...owner,
                chatId,
                creationKey: randomUUID(),
                title: 'Annual revenue',
                scope: analysisScope,
                content: { markdown: '', visuals: [], evidence: [], knowledge: [] },
            });
            const target = { ...owner, documentId: doc.id };
            const save = (evidenceId: string, expectedRevision: number) =>
                saveWorkDraft(db, {
                    ...target,
                    expectedRevision,
                    source: 'user',
                    scope: analysisScope,
                    draft: {
                        title: 'Annual revenue',
                        format: 'restricted-mdx',
                        markdown: '<DataTable source="rows" />',
                        body: '<DataTable source="rows" />',
                        visuals: [{ id: 'rows', type: 'table', title: 'Orders', evidenceId }],
                        status: 'ready',
                    },
                });
            const saved = await save(artifactId, doc.revision);
            assert.equal(saved.content.evidence[0]?.artifactId, artifactId);
            assert.deepEqual(saved.content.evidence[0]?.rows, result.rows);
            assert.equal(saved.content.evidence[0]?.appliedKnowledge?.[0]?.ref, ref);
            const mcp = getAgentExecutionTools().find(tool => tool.name === 'dory_plugin_source')!;
            const storesRead = () =>
                mcp.execute(
                    {
                        ...ctx,
                        actor: { type: 'mcp', scopes: ['read'] },
                        services: { db, agentToolCallId: 'mcp:test:1', agentTurn: { workId: work.workId, requestId, responseMessageId: 'msg_' + requestId } },
                    },
                    {
                        operation: 'read',
                        connectionId,
                        method: 'stores',
                        args: JSON.stringify({ table: 'orders', month: '2025-01' }),
                        usedKnowledgeRefs: [],
                        knowledgeNotUsedReason: 'Pagination test',
                    },
                );
            const stores = await storesRead();
            assert.equal(z.object({ alreadyExecuted: z.literal(true) }).parse(await storesRead()).alreadyExecuted, true);
            assert.equal((await db.works.listEvents({ ...owner, workId: work.workId })).filter(event => event.toolName === 'dory_plugin_source').length, 2);
            const page = z.object({ resultSetId: z.string(), rowCount: z.literal(120), limited: z.literal(false), previewTruncated: z.literal(true) }).parse(stores);
            const full = await db.resultSets.readRows({ ...owner, resultSetId: page.resultSetId, limit: 200 });
            assert.equal(new Set(full.rows.map(r => r.store)).size, 120);
            assert.equal(
                full.rows.reduce((n, row) => n + Number(row.amount), 0),
                12000,
            );
            assert.doesNotMatch(JSON.stringify(stores), /nextCursor|doryPage|pluginReplay|encryptedReplay/);
            const subset = await invoke('pluginSource', {
                operation: 'read',
                connectionId,
                method: 'scan',
                args: JSON.stringify({ table: 'orders', limit: 5 }),
                usedKnowledgeRefs: [],
                knowledgeNotUsedReason: 'Sampling rows',
            });
            const partial = z.object({ artifactId: z.string(), limited: z.literal(true) }).parse(subset);
            await assert.rejects(save(partial.artifactId, saved.revision));
            await assert.rejects(rerunPluginResult(ctx, { artifactId, chatId, connectionIds: [] }));
            const chartRequest = { sessionId: chatId, messageId: randomUUID(), toolCallId: randomUUID(), expectedVersion: 0, artifactId };
            await db.chat.appendMessage({
                ...owner,
                sessionId: chatId,
                message: {
                    ...owner,
                    sessionId: chatId,
                    id: chartRequest.messageId,
                    role: 'assistant',
                    metadata: { responseStatus: 'completed' },
                    parts: [{ type: 'tool-chartBuilder', toolCallId: chartRequest.toolCallId, input: { artifactId }, state: 'output-available', output: chart }],
                },
            });
            await db.works.finishChatTurn({ ...owner, workId: work.workId, requestId, outcome: 'completed' });
            service.changeJanuary();
            const { data: preview } = await executeAction<{ confirm: string; preview: { data: Record<string, unknown>[] } }>(ctx, 'chat.chart.refresh', chartRequest);
            assert.equal(preview.preview.data[0]?.amount, 12020);
            await executeAction(ctx, 'chat.chart.refresh', { ...chartRequest, confirm: preview.confirm });
            const refreshInput = { documentId: doc.id, componentId: 'rows', artifactId };
            const { data: fresh } = await executeAction<{ artifactId: string }>(ctx, 'report.component.refresh', refreshInput);
            assert.notEqual(fresh.artifactId, artifactId);
            const updated = await save(fresh.artifactId, saved.revision);
            const current = updated.content.evidence[0]!.rows;
            assert.equal(current[0]!.amount, 12020);
            assert.deepEqual(current.slice(1), result.rows.slice(1));
            assert.equal(
                current.reduce((sum, r) => sum + Number(r.amount), 0),
                144020,
            );
            await service.disconnect();
            await assert.rejects(rerunPluginResult(ctx, { artifactId, chatId, connectionIds }));
            const offline = await db.resultSets.readRows({ ...owner, resultSetId: result.resultSetId });
            assert.deepEqual(offline.rows, result.rows);
            const original = await db.workDocuments.getVersion({ ...target, revision: saved.revision });
            assert.deepEqual(original.content.evidence[0]!.rows, result.rows);
        });
    }
});

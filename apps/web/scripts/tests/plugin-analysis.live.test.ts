import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import test from 'node:test';
import { z } from 'zod';
import { pluginFixture } from './plugin-live-fixture';

// This test runs native code from explicitly selected, locally built archives.
// Supply only disposable fixtures. Connection secrets stay in environment variables.
const query = z.strictObject({
    method: z.string(),
    args: z.record(z.string(), z.json()),
    topK: z.int().positive().optional(),
    count: z.int().nonnegative(),
    distinct: z.string().optional(),
    sum: z.object({ column: z.string(), value: z.number() }).optional(),
    replayable: z.boolean(),
    chart: z.object({ x: z.string(), y: z.string() }).optional(),
});
const suite = z
    .array(
        z.strictObject({
            archive: z.string(),
            directory: z.string().optional(),
            fieldsEnv: z.string().optional(),
            database: z.string().default(''),
            table: z.string(),
            origin: z.enum(['declared', 'sampled']),
            queries: query.array().min(1),
        }),
    )
    .min(1);
const plan = process.env.DORY_TEST_ANALYSIS_PLAN;
test('packaged data sources share the same Work, Knowledge, Chart and Report contract', { skip: !plan }, async t => {
    const cases = suite.parse(JSON.parse(await readFile(plan!, 'utf8')));
    const { db, owner, install } = await pluginFixture(t, process.env.DORY_TEST_PLUGIN_POSTGRES_ADMIN_URL);
    const { executeAction } = await import('@/lib/actions/server/execute');
    const { openKnowledgeCatalog } = await import('@/lib/server/knowledge-metadata');
    const { saveWorkDraft, validateAnalysisScope } = await import('@/lib/server/work-documents');
    const { createChatAnalysis } = await import('@/lib/server/chat-analysis');
    const { rerunPluginResult } = await import('@/lib/server/plugin-results');
    for (const entry of cases)
        await t.test(entry.archive.split('/').at(-1)!, async () => {
            const target = entry.directory
                ? { directory: await realpath(entry.directory) }
                : { fields: z.record(z.string(), z.string()).parse(JSON.parse(process.env[entry.fieldsEnv!] ?? 'null')) };
            const { manifest, ctx, access, connectionId, connectionIds } = await install(entry.archive, target);
            const { data: base } = await executeAction<{ id: string }>(ctx, 'knowledge.create', { name: manifest.id, connectionIds });
            const model = { ...owner, connectionId, knowledgeModelId: base.id };
            const catalog = await openKnowledgeCatalog(db, model, { write: true });
            if (entry.database) assert.ok((await catalog.databases()).some(item => item.value === entry.database));
            const tables = await catalog.tables(entry.database);
            assert.ok(tables.names.includes(entry.table));
            const facts = await tables.describe(entry.table);
            assert.equal(facts.schema?.origin, entry.origin);
            assert.ok(facts.schema.columns.length);
            const analysisScope = await validateAnalysisScope(db, owner, { connectionIds, connectionMode: 'manual', knowledgeMode: 'manual', knowledgeModelId: base.id });
            for (const q of entry.queries) {
                const chatId = randomUUID(),
                    requestId = randomUUID();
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
                const invoke = (name: string, input: Record<string, unknown>) =>
                    sdk.tools[name]!.execute!(input, { toolCallId: randomUUID(), context: undefined, messages: [], abortSignal: new AbortController().signal });
                const raw = await invoke('pluginSource', {
                    operation: 'read',
                    connectionId,
                    method: q.method,
                    args: JSON.stringify(q.args),
                    topK: q.topK,
                    usedKnowledgeRefs: [],
                    knowledgeNotUsedReason: 'Fixture verification',
                });
                const result = z
                    .object({
                        artifactId: z.string(),
                        resultSetId: z.string(),
                        rowCount: z.number(),
                        limited: z.literal(false),
                        pluginSource: z.object({ scope: z.string(), replayable: z.boolean() }),
                    })
                    .parse(raw);
                const { artifactId, resultSetId } = result;
                assert.equal(result.pluginSource.scope, q.topK ? 'topK' : 'complete');
                assert.equal(result.pluginSource.replayable, q.replayable);
                assert.equal(result.rowCount, q.count, q.method);
                const data = await db.resultSets.readRows({ ...owner, resultSetId, limit: 1000 });
                assert.equal(data.dataAvailability, 'full');
                assert.equal(data.rows.length, q.count);
                if (q.distinct) assert.equal(new Set(data.rows.map(row => row[q.distinct!])).size, q.count);
                if (q.sum)
                    assert.equal(
                        data.rows.reduce((n, r) => n + Number(r[q.sum!.column]), 0),
                        q.sum.value,
                    );
                if (q.chart) {
                    const chart = await invoke('chartBuilder', { artifactId, chartType: 'bar', xKey: q.chart.x, yKeys: [{ key: q.chart.y }] });
                    assert.equal(z.object({ source: z.object({ artifactId: z.string() }) }).parse(chart).source.artifactId, artifactId);
                }
                const report = await db.workDocuments.create({
                    ...owner,
                    chatId,
                    creationKey: randomUUID(),
                    title: 'Analysis',
                    scope: analysisScope,
                    content: { markdown: '', visuals: [], evidence: [], knowledge: [] },
                });
                const body = '<DataTable source="rows" />';
                const saved = await saveWorkDraft(db, {
                    ...owner,
                    documentId: report.id,
                    expectedRevision: report.revision,
                    source: 'user',
                    scope: analysisScope,
                    draft: {
                        title: 'Analysis',
                        format: 'restricted-mdx',
                        markdown: body,
                        body,
                        visuals: [{ id: 'rows', type: 'table', title: 'Results', evidenceId: artifactId }],
                        status: 'ready',
                    },
                });
                assert.equal(saved.content.evidence[0]?.artifactId, artifactId);
                await db.works.finishChatTurn({ ...owner, workId: work.workId, requestId, outcome: 'completed' });
                const rerun = () => rerunPluginResult(ctx, { artifactId, chatId, connectionIds });
                if (q.replayable) assert.notEqual((await rerun()).artifactId, artifactId);
                else await assert.rejects(rerun());
                t.diagnostic(manifest.name + ' ' + q.method + ' ' + q.count + ' rows');
            }
        });
});

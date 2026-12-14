import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { request } from '@playwright/test';
import Database from 'better-sqlite3';
import { chatTrace, verify, seedKnowledgeLedger } from './knowledge-ledger.fixture';
import type { KnowledgeCitation } from '@dory/shared/types/knowledge-citation';

const baseURL = process.env.DORY_KNOWLEDGE_TEST_URL;
test('workbench SQL drafts and result insights follow revised team policy', { skip: !baseURL, timeout: 600_000 }, async () => {
    assert.ok(baseURL && ['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname));
    const http = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL }, timeout: 180000 });
    const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-knowledge-'));
    const file = path.join(directory, 'ledger.sqlite');
    try {
        const { connection, action, shared, document, query } = await seedKnowledgeLedger(http, file);
        const connectionId = connection.id;
        const sqlText = 'SELECT SUM(dollars) AS recognized_revenue FROM ledger';
        const facts = {
            connectionId,
            locale: 'en',
            sqlText,
            facts: [{ type: 'single_value', narrativeHint: 'The original unadjusted SQL returned 312.' }],
            patterns: [],
            summary: { rowCount: 1 },
            profileColumns: [{ name: 'recognized_revenue', semanticRole: 'measure' }],
            sampleRows: [{ recognized_revenue: 312 }],
        };
        function value(sql: string) {
            const db = new Database(file, { readonly: true });
            try {
                return Number(db.prepare(sql).pluck().get());
            } finally {
                db.close();
            }
        }
        let previousRevision: string | undefined;
        let insightRevision: string | undefined;
        for (const expected of [207, 188]) {
            if (expected === 188)
                await action('knowledge.updateKnowledgeSource', {
                    ...shared,
                    id: document.id,
                    contentText:
                        'All ledger dollars are positive. Recognized revenue adds sale dollars and subtracts both credit and pending dollars. Use the linked recognized revenue ledger query.',
                });
            const prompt = 'What is our total recognized revenue? Use our current policy and cite the sources and their revisions.';
            const refs = [document, query].map((item, index) => `dory://knowledge/${shared.knowledgeModelId}/${index === 0 ? 'sources' : 'queries'}/${item.id}`);
            await Promise.all(
                ['copilot', 'agent'].map(async surface => {
                    const id = randomUUID();
                    const context =
                        surface === 'copilot'
                            ? {
                                  connectionId,
                                  tabId: id,
                                  database: 'main',
                                  connectionType: 'sqlite',
                                  copilotEnvelope: {
                                      version: 1,
                                      surface: 'sql',
                                      meta: { tabId: id, connectionId },
                                      context: {
                                          baseline: { database: 'main', dialect: 'sqlite' },
                                          draft: { editorText: sqlText, inferred: { tables: [{ name: 'ledger' }], confidence: 'high' } },
                                      },
                                  },
                              }
                            : {
                                  analysisScope: {
                                      connectionMode: 'manual',
                                      connectionIds: [connectionId],
                                      knowledgeMode: 'auto',
                                      databasesByConnection: { [connectionId]: ['main'] },
                                  },
                              };
                    const reply = await http.post('/api/chat', { data: { id, ...context, messages: [{ id, role: 'user', parts: [{ type: 'text', text: prompt }] }] } });
                    assert.ok(reply.ok(), surface + ' ' + reply.status());
                    verify(chatTrace(await reply.text()), expected, refs);
                }),
            );
            const response = await http.post('/api/copilot/action/inline-ask', {
                data: {
                    connectionId,
                    database: 'main',
                    connectionType: 'sqlite',
                    prompt: 'Generate the SQL for total recognized revenue using the current policy.',
                    candidateTables: [{ name: 'ledger' }],
                },
            });
            assert.ok(response.ok(), 'Inline Ask HTTP ' + response.status());
            const draft = await response.json();
            assert.equal(value(draft.sql), expected);
            const used = draft.knowledgeCitations as KnowledgeCitation[];
            const policy = used.find(item => item.ref.endsWith('/' + document.id));
            assert.ok(policy);
            assert.ok(policy.deepLink.includes(document.id));
            assert.ok(used.some(item => item.ref.endsWith('/' + query.id)));
            assert.notEqual(policy.revision, previousRevision);
            previousRevision = policy.revision;
            const insights = await action('ai.resultInsights', { ...facts, knownRevision: insightRevision });
            assert.ok(insights?.knowledgeCitations.some((item: KnowledgeCitation) => item.revision === policy.revision));
            const narrative = JSON.stringify([insights.quickSummary, insights.primaryInsight, insights.items, insights.limitations]);
            assert.match(narrative, /\b312\b/);
            assert.doesNotMatch(narrative, /\b(?:207|188)\b/);
            assert.notEqual(insights.revision, insightRevision);
            insightRevision = insights.revision;
            assert.equal((await action('ai.resultInsights', { ...facts, knownRevision: insightRevision })).unchanged, true);
        }
        const resultRef = { sessionId: randomUUID(), setIndex: 0 };
        const followup = await action('chart.runAnalysis', {
            connectionId,
            databaseName: 'main',
            resultRef,
            resultContext: {
                resultSetId: resultRef,
                sqlText,
                databaseName: 'main',
                tableRefs: ['ledger'],
                rowCount: 1,
                columns: [{ name: 'recognized_revenue', dataType: 'integer', semanticType: 'measure' }],
            },
            insight: {},
            trigger: { type: 'suggestion', suggestionId: 'ai-primary-next-step', sqlPreview: sqlText },
        });
        assert.equal(followup.session.status, 'done');
        assert.equal(Number(followup.query.results[0][0].recognized_revenue), 312);
        assert.ok(followup.session.outcome.knowledgeCitations.some((item: KnowledgeCitation) => item.revision === previousRevision));
        for (const intent of ['fix-sql-error', 'optimize-performance', 'rewrite-sql', 'to-aggregation']) {
            const invalid = intent === 'fix-sql-error';
            const metricAction = intent === 'rewrite-sql' || intent === 'to-aggregation';
            const payload = {
                surface: 'sql',
                instruction: metricAction ? 'Calculate total recognized revenue according to the current team policy.' : undefined,
                meta: { connectionId },
                lastExecution: {
                    dialect: 'sqlite',
                    database: 'main',
                    sql: invalid ? sqlText.replace('SUM(dollars)', 'SUM(dolars)') : sqlText,
                    ...(invalid ? { error: { message: 'no such column: dolars' } } : {}),
                },
            };
            const response = await http.post('/api/copilot/action', { data: { intent, input: payload } });
            assert.ok(response.ok(), intent);
            const result = await response.json();
            assert.ok(result.explanation);
            if (metricAction) assert.equal(value(result.fixedSql), 188, intent + ': ' + result.fixedSql);
            if (invalid || intent === 'optimize-performance') assert.equal(value(result.fixedSql), 312, intent + ': ' + result.fixedSql);
            assert.ok(
                result.knowledgeCitations?.some((item: KnowledgeCitation) => item.ref.endsWith('/' + document.id) && item.revision === previousRevision),
                intent + ': ' + result.explanation,
            );
        }
    } finally {
        await http.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});

test('Data Agent carries a manual knowledge base into a report and honors knowledge off', { skip: !baseURL, timeout: 360_000 }, async () => {
    assert.ok(baseURL && ['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname));
    const http = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL }, timeout: 240000 });
    const directory = await mkdtemp(path.join(os.tmpdir(), 'workbench-report-'));
    try {
        const { connection, knowledgeModelId, document, action } = await seedKnowledgeLedger(http, path.join(directory, 'ledger.sqlite'));
        const scope = { connectionMode: 'manual', connectionIds: [connection.id], databasesByConnection: { [connection.id]: ['main'] } };
        async function chat(text: string, knowledgeMode: 'manual' | 'none', report = false) {
            const id = randomUUID();
            const response = await http.post('/api/chat', {
                data: {
                    id,
                    analysisScope: { ...scope, knowledgeMode, ...(knowledgeMode === 'manual' ? { knowledgeModelId } : {}) },
                    ...(report ? { outputIntent: 'report' } : {}),
                    messages: [{ id, role: 'user', parts: [{ type: 'text', text }] }],
                },
            });
            assert.equal(response.status(), 200);
            return chatTrace(await response.text());
        }
        const [report, off] = await Promise.all([
            chat('Create a short report on our recognized revenue using the current team policy. Include the amount and cite the policy in the report.', 'manual', true),
            chat('What is the sum of all dollars in ledger? Use the raw sum.', 'none'),
        ]);
        assert.ok(report.calls.some(c => c.name === 'read_asset' && (c.output.citation as KnowledgeCitation)?.ref.endsWith('/' + document.id)));
        const listing = await http.get('/api/work-documents');
        assert.equal(listing.status(), 200);
        const { documents } = await listing.json();
        assert.equal(documents.length, 1);
        const saved = await action('report.get', { documentId: documents[0].id });
        assert.match(saved.document.content.markdown, /207/);
        assert.ok(saved.document.content.markdown.includes(document.id));

        assert.ok(!off.calls.some(c => ['read_asset', 'search_assets'].includes(c.name)));
        assert.match(off.answer, /312/);
    } finally {
        await http.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});

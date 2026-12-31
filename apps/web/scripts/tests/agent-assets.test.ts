import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

const { assetRevision, artifactAgentAssetRef, knowledgeSourceAgentAssetRef, parseAgentAssetRef, readAgentAsset, searchAgentAssets } = await import('@/lib/server/agent-assets');

const now = new Date('2026-09-17T00:00:00.000Z');
const model = {
    id: 'kn-1',
    organizationId: 'org-1',
    name: 'Revenue knowledge',
    description: null,
    businessContextMd: '',
    analysisRulesSourceId: null as string | null,
    dataSources: [{ connectionId: 'conn-1', name: 'Warehouse', type: 'postgres', engine: 'postgres' }],
    verifiedQueryCount: 1,
    knowledgeSourceCount: 1,
    createdAt: now,
    updatedAt: now,
};

function dbMock() {
    const sourceText = 'abcdefghijklmnopqrstuvwxyz';
    return {
        artifacts: {
            list: async () => ({
                rows: [
                    {
                        id: 'art-1',
                        type: 'result_set',
                        title: 'Revenue result',
                        status: 'ready',
                        resourceId: 'rs-1',
                        parentArtifactId: null,
                        sourceResultSetId: 'rs-1',
                        connectionId: 'conn-1',
                        connectionName: 'Warehouse',
                        workId: 'work-1',
                        agentRunId: 'work-1',
                        runTitle: 'Revenue analysis',
                        comparisonId: null,
                        comparisonName: null,
                        sourceType: 'query-run',
                        createdByActorType: 'agent',
                        createdByActorId: 'user-1',
                        createdByName: 'User',
                        rowCount: 500,
                        byteSize: 100,
                        fileName: null,
                        fileFormat: null,
                        createdAt: now,
                        updatedAt: now,
                        expiresAt: null,
                        pinnedAt: null,
                        pinnedByActorId: null,
                        retentionDays: 30,
                        usedByCount: 0,
                    },
                    {
                        id: 'art-expired',
                        type: 'result_set',
                        title: 'Expired revenue result',
                        status: 'ready',
                        resourceId: 'rs-expired',
                        connectionId: 'conn-1',
                        connectionName: 'Warehouse',
                        sourceType: 'query-run',
                        createdAt: now,
                        updatedAt: now,
                        expiresAt: new Date('2020-01-01T00:00:00.000Z'),
                    },
                ],
                total: 1,
            }),
            get: async () => ({
                ...(await (dbMock() as any).artifacts.list()).rows[0],
                chartState: null,
                resultSet: { id: 'rs-1', columns: [], dataAvailability: 'full', sql: 'select 1', previewRowCount: 1 },
                workspaceTarget: null,
                downloadUrl: null,
                usedBy: [],
            }),
        },
        knowledge: {
            listModels: async () => [model],
            async searchCatalog(input: { connectionIds: string[] | null; knowledgeModelId?: string; query: string; documents: boolean; queries: boolean }) {
                const [base] = await this.listModels();
                const allowed = (id: string) => !input.connectionIds || input.connectionIds.includes(id);
                if ((input.knowledgeModelId && input.knowledgeModelId !== base.id) || !allowed('conn-1')) return { bases: [], documents: [], verified: [] };
                const sources = await this.listKnowledgeSources();
                const matches = await this.searchKnowledgeSources();
                return {
                    bases: [
                        {
                            ...base,
                            rulesId: base.analysisRulesSourceId,
                            connectionIds: ['conn-1'],
                            guideExcerpt: base.businessContextMd,
                            guideRevision: assetRevision(base.businessContextMd),
                        },
                    ],
                    documents: input.documents
                        ? sources
                              .filter((source: { connectionId: string }) => allowed(source.connectionId))
                              .map((source: { id: string }) => ({
                                  ...source,
                                  excerpt: matches.find((match: { id: string }) => match.id === source.id)?.excerpt ?? '',
                                  score: 10,
                                  revision: assetRevision({ id: source.id, contentText: sourceText }),
                              }))
                        : [],
                    verified: input.queries && /mrr|select/i.test(input.query) ? await this.listVerifiedQueries() : [],
                };
            },
            getModel: async () => model,
            listVerifiedQueries: async () => [
                {
                    id: 'query-1',
                    knowledgeModelId: 'kn-1',
                    sourceConnectionId: 'conn-1',
                    title: 'MRR by month',
                    question: 'What is MRR?',
                    sql: 'select 1',
                    description: null,
                    sourceType: 'saved_query',
                    sourceId: 'saved-1',
                    createdBy: 'user-1',
                    updatedBy: 'user-1',
                    updatedByName: 'User',
                    createdAt: now,
                    updatedAt: now,
                },
            ],
            getVerifiedQuery: async () => (await (dbMock() as any).knowledge.listVerifiedQueries())[0],
            listKnowledgeSources: async () => [
                {
                    id: 'source-1',
                    organizationId: 'org-1',
                    knowledgeModelId: 'kn-1',
                    connectionId: 'conn-1',
                    fileName: 'metrics.md',
                    format: 'markdown',
                    byteSize: sourceText.length,
                    createdBy: 'user-1',
                    createdAt: now,
                    updatedAt: now,
                    connectorId: null,
                    connectorProvider: null,
                    remotePath: null,
                    sourceUrl: 'https://linear.app/dory/document/revenue',
                },
            ],
            searchKnowledgeSources: async () => [{ id: 'source-1', fileName: 'metrics.md', format: 'markdown', connectionId: 'conn-1', excerpt: 'Recurring revenue' }],
            getKnowledgeSource: async () => ({ ...(await (dbMock() as any).knowledge.listKnowledgeSources())[0], contentText: sourceText }),
            listQuerySources: async () => [],
            listSourceQueries: async () => [],
        },
        resultSets: {
            readRows: async ({ limit }: { limit: number }) => ({
                resultSetId: 'rs-1',
                rows: Array.from({ length: limit + 20 }, (_, index) => ({ index })),
                offset: 0,
                limit,
                rowCount: 500,
                columns: [],
                dataAvailability: 'full',
            }),
        },
    } as any;
}

test('Agent asset refs parse stable Artifact and Knowledge URIs', () => {
    assert.deepEqual(parseAgentAssetRef(artifactAgentAssetRef('art-1')), { kind: 'artifact', artifactId: 'art-1' });
    assert.deepEqual(parseAgentAssetRef(knowledgeSourceAgentAssetRef('kn-1', 'source-1')), { kind: 'knowledge_source', knowledgeModelId: 'kn-1', sourceId: 'source-1' });
});

test('Agent asset search finds knowledge sources and supports connection allowlists', async () => {
    const result = await searchAgentAssets(dbMock(), { organizationId: 'org-1', query: 'revenue', allowedConnectionIds: ['conn-1'] });
    assert.ok(result.assets.some(asset => asset.kind === 'artifact'));
    assert.ok(result.assets.some(asset => asset.kind === 'knowledge_source'));
    assert.equal(
        result.assets.some(asset => asset.ref.includes('draft')),
        false,
    );
    assert.equal(
        result.assets.some(asset => asset.ref.includes('art-expired')),
        false,
    );

    const denied = await searchAgentAssets(dbMock(), { organizationId: 'org-1', allowedConnectionIds: ['conn-2'] });
    assert.equal(denied.assets.length, 0);
});

test('Agent asset search scores public Artifact titles without repository prefiltering', async () => {
    const db = dbMock();
    const list = db.artifacts.list;
    let receivedInput: { query?: string | undefined } | undefined;
    db.artifacts.list = async (input: { organizationId: string; query?: string; limit?: number }) => {
        receivedInput = input;
        return list(input);
    };

    const result = await searchAgentAssets(db, { organizationId: 'org-1', query: 'revenue' });

    assert.equal(receivedInput?.query, undefined);
    assert.ok(result.assets.some(asset => asset.ref === artifactAgentAssetRef('art-1')));
});

test('Agent asset reads chunk untrusted sources and cap Artifact previews', async () => {
    const source = await readAgentAsset(dbMock(), { organizationId: 'org-1', ref: knowledgeSourceAgentAssetRef('kn-1', 'source-1'), maxChars: 10 });
    assert.equal((source.content as any).text, 'abcdefghij');
    assert.equal((source.content as any).untrustedContent, true);
    assert.ok((source.content as any).nextCursor);
    assert.equal(source.asset.sourceUrl, 'https://linear.app/dory/document/revenue');
    assert.equal(source.citation.sourceUrl, source.asset.sourceUrl);
    const metadata = (source.content as { source: { createdAt: unknown; updatedAt: unknown } }).source;
    assert.equal(metadata.createdAt, now.toISOString());
    assert.equal(metadata.updatedAt, now.toISOString());
    assert.deepEqual(JSON.parse(JSON.stringify(source)), source, 'Agent tool results must be JSON values accepted by the model SDK');

    const artifact = await readAgentAsset(dbMock(), { organizationId: 'org-1', ref: artifactAgentAssetRef('art-1'), previewRows: 500 });
    assert.equal((artifact.content as any).preview.rows.length, 200);
});

test('manual Knowledge reads preserve SQL scope, guides paginate and disabled Knowledge retains Artifacts', async () => {
    const db = dbMock();
    const source = { ...model, analysisRulesSourceId: 'rules', businessContextMd: 'x'.repeat(3000) + ' yearly renewal definition' };
    db.knowledge.listModels = async () => [source];
    db.knowledge.getModel = async () => source;
    const manual = { organizationId: 'org-1', allowedConnectionIds: ['other'], knowledgeAccess: { disabled: false, modelId: 'kn-1', connectionIds: ['conn-1'] } };
    const hits = await searchAgentAssets(db, { ...manual, query: 'yearly renewal' });
    const guide = hits.assets.find(asset => asset.ref.endsWith('/guide'))!;
    assert.equal(guide.rulesRef, 'dory://knowledge/kn-1/sources/rules');
    const page = await readAgentAsset(db, { ...manual, ref: guide.ref, maxChars: 3000 });
    assert.ok('nextCursor' in page.content && page.content.nextCursor);
    const next = await readAgentAsset(db, { ...manual, ref: guide.ref, contentCursor: page.content.nextCursor! });
    assert.ok('text' in next.content);
    assert.match(next.content.text, /yearly renewal/);
    assert.equal(next.citation.revision, guide.revision);
    await assert.rejects(readAgentAsset(db, { ...manual, ref: 'dory://knowledge/other/guide' }));
    const disabled = { organizationId: 'org-1', knowledgeAccess: { disabled: true, connectionIds: null } };
    assert.deepEqual(
        (await searchAgentAssets(db, disabled)).assets.map(asset => asset.kind),
        ['artifact'],
    );
    await assert.rejects(readAgentAsset(db, { ...disabled, ref: guide.ref }));
    assert.equal((await readAgentAsset(db, { ...disabled, ref: 'dory://artifacts/art-1' })).asset.kind, 'artifact');
});

test('question context suggests scoped Knowledge refs and does not count candidates as reads', async () => {
    const { resolveSemanticModelContext } = await import('@/lib/server/semantic-model-context');
    const db = dbMock();
    db.knowledge.listAnalysisRuleCandidates = async () => [];
    const sources = await db.knowledge.listKnowledgeSources();
    db.knowledge.listKnowledgeSources = async () => [sources[0], { ...sources[0], id: 'other', connectionId: 'private' }];
    db.knowledge.searchKnowledgeSources = async () => ['source-1', 'other'].map(id => ({ id, excerpt: '净利润以调整后口径为准' }));
    const input = { organizationId: 'org-1', question: '上个财年的净利润是多少？', scope: { connectionIds: ['conn-1'] } };
    const result = await resolveSemanticModelContext(db, input);
    assert.match(result.context!, /kn-1\/sources\/source-1/);
    assert.doesNotMatch(result.context!, /\/sources\/other/);
    assert.deepEqual(result.models, []);
    const none = await resolveSemanticModelContext(db, { ...input, scope: { ...input.scope, knowledgeMode: 'none' } });
    assert.equal(none.context, null);
    db.knowledge.listModels = async () => [{ ...model, dataSources: [...model.dataSources, { connectionId: 'private' }] }];
    const page = await searchAgentAssets(db, { organizationId: input.organizationId, query: input.question, limit: 1 });
    assert.ok(page.nextCursor);
    const next = await searchAgentAssets(db, { organizationId: input.organizationId, query: input.question, limit: 1, cursor: page.nextCursor });
    assert.ok(next.assets.length);
    assert.notEqual(page.assets[0]?.ref, next.assets[0]?.ref);
});

test('unscoped questions and changed metrics suggest reads; presentation-only turns and disabled Knowledge skip discovery', async () => {
    const { resolveSemanticModelContext } = await import('@/lib/server/semantic-model-context');
    const db = dbMock();
    db.knowledge.listModels = async () => [{ ...model, analysisRulesSourceId: 'rules' }];
    const input = { organizationId: 'org-1', scope: {}, question: 'How is revenue calculated?' };
    const context = await resolveSemanticModelContext(db, input);
    assert.equal(context.firstReadRef, knowledgeSourceAgentAssetRef(model.id, 'rules'));
    assert.equal(context.candidates?.[0]?.ref, knowledgeSourceAgentAssetRef(model.id, 'source-1'));
    assert.deepEqual(context.models, []);
    assert.equal((await resolveSemanticModelContext(db, { ...input, reuseEvidence: true, question: '改成统计净收入' })).firstReadRef, context.firstReadRef);
    const search = test.mock.method(db.knowledge, 'searchCatalog');
    assert.equal((await resolveSemanticModelContext(db, { ...input, reuseEvidence: true, question: '帮我把上面的结果画成柱状图' })).firstReadRef, undefined);
    assert.equal((await resolveSemanticModelContext(db, { ...input, scope: { knowledgeMode: 'none' } })).context, null);
    assert.equal(search.mock.callCount(), 0);
});

test('follow-ups can reuse a full read at the current revision', async () => {
    const { hasKnowledgeRead } = await import('@/lib/agent-runs/chat-response');
    const ref = knowledgeSourceAgentAssetRef('base', 'doc');
    const message = (nextCursor: string | null, offset = 0): import('ai').UIMessage => ({
        id: 'earlier',
        role: 'assistant',
        parts: [
            {
                type: 'dynamic-tool',
                toolName: 'read_asset',
                toolCallId: 'read',
                state: 'output-available',
                input: { ref },
                output: { citation: { ref, revision: 'original' }, content: { text: 'policy', offset, nextCursor } },
            },
        ],
    });
    assert.ok(hasKnowledgeRead([message(null)], ref, 'original'));
    assert.ok(!hasKnowledgeRead([message(null)], ref, 'updated'));
    assert.ok(!hasKnowledgeRead([message('next')], ref, 'original'));
    assert.ok(!hasKnowledgeRead([message(null, 100)], ref, 'original'));
});

test('workbench evidence is connection scoped, bounded, and only reports citations selected from reads', async () => {
    const { loadWorkbenchKnowledge, usedKnowledgeCitations } = await import('@/lib/server/workbench-knowledge');
    const db = dbMock();
    Object.assign(db, { connections: { getById: async () => ({ id: 'conn-1' }) } });
    const scope = { db, organizationId: 'org-1', userId: 'member', connectionId: 'conn-1', access: { disabled: false, connectionIds: ['conn-1'], modelId: 'kn-1' } };
    assert.deepEqual(await loadWorkbenchKnowledge({ ...scope, access: { disabled: false, connectionIds: ['conn-1'] } }, 'mrr'), []);
    const evidence = await loadWorkbenchKnowledge(scope, 'mrr');
    assert.ok(evidence.length > 0 && evidence.length <= 6);
    const ref = evidence[0]!.citation.ref;
    assert.deepEqual(usedKnowledgeCitations(evidence, [ref, ref, 'dory://unknown']), [evidence[0]!.citation]);
    assert.deepEqual(usedKnowledgeCitations(evidence), []);
    for (const forbidden of [{ connectionId: null }, { connectionId: 'elsewhere' }, { access: { disabled: true, connectionIds: null } }]) {
        assert.deepEqual(await loadWorkbenchKnowledge({ ...scope, ...forbidden }, 'mrr'), []);
    }
});

test('Copilot searches referenced SQL context and keeps independent metric questions scoped to the new question', async () => {
    const { resolveSemanticModelContext } = await import('@/lib/server/semantic-model-context');
    const db = dbMock();
    db.knowledge.listAnalysisRuleCandidates = async () => [];
    const search = test.mock.method(db.knowledge, 'searchCatalog');
    const input = { organizationId: 'org-1', scope: { connectionIds: ['conn-1'] }, searchTerms: 'ledger recognized_revenue' };
    await resolveSemanticModelContext(db, { ...input, question: '解释这条 SQL' });
    await resolveSemanticModelContext(db, { ...input, question: 'How many accounts signed up?' });
    assert.match(search.mock.calls[0]!.arguments[0].query, /recognized_revenue/);
    assert.equal(search.mock.calls[1]!.arguments[0].query, 'How many accounts signed up?');
});

test('only the requested, read, current version can be adopted by a successful query result', async () => {
    const { checkKnowledgeClaims, bindKnowledgeToResults, knowledgeDecisionPrompt } = await import('@/lib/server/applied-knowledge');
    const { appliedFromEvents } = await import('@/lib/agent-runs/applied-knowledge');
    const db = dbMock();
    const source = await db.knowledge.getKnowledgeSource();
    let currentRevision = 2;
    db.knowledge.getKnowledgeSource = async () => ({ ...source, currentRevision });
    const owner = { organizationId: 'org-1', userId: 'u1' };
    const turn = { workId: 'w1', requestId: 'r1', responseMessageId: 'msg_r1' };
    const ref = knowledgeSourceAgentAssetRef('kn-1', 'source-1');
    const { citation } = await readAgentAsset(db, { ...owner, ref });
    assert.equal(citation.sourceVersion, 2);
    assert.match(citation.markdown, /v2.*sourceVersion=2/);
    const read = { toolName: 'dory_read_asset', status: 'success', inputSummary: { requestId: turn.requestId }, outputSummary: citation };
    db.works = { listEvents: async () => [read] };
    const claim = { ref, sourceVersion: 2, reason: 'Unique PR authors over the whole interval.', setIndex: 1 };
    const input = { ...owner, turn, claims: [claim], connectionId: 'conn-1', knowledgeAccess: { disabled: false, connectionIds: ['conn-1'] } };
    assert.deepEqual(await checkKnowledgeClaims(db, { ...input, claims: [] }), []);
    assert.equal(await knowledgeDecisionPrompt(db, { ...input, connectionId: 'other' }), null);
    assert.equal(await knowledgeDecisionPrompt(db, { ...input, turn: { ...turn, requestId: 'other' } }), null);
    assert.equal(await knowledgeDecisionPrompt(db, { ...input, knowledgeAccess: { disabled: true, connectionIds: null } }), null);
    assert.deepEqual((await knowledgeDecisionPrompt(db, input))?.candidates, [{ ref, sourceVersion: 2 }]);
    await assert.rejects(checkKnowledgeClaims(db, { ...input, turn: { ...turn, requestId: 'other' } }));
    await assert.rejects(checkKnowledgeClaims(db, { ...input, connectionId: 'other' }));
    await assert.rejects(checkKnowledgeClaims(db, { ...input, knowledgeAccess: { disabled: true, connectionIds: null } }));
    await assert.rejects(checkKnowledgeClaims(db, { ...input, claims: [{ ...claim, ref: ref + '-unread' }] }), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /TOOL_INPUT_INVALID: usedKnowledgeRefs.*sourceVersion.*usedKnowledgeRefs: \[\].*knowledgeNotUsedReason/);
        assert.doesNotMatch(error.message, /unread|dory:\/\/knowledge/);
        return true;
    });
    const checked = await checkKnowledgeClaims(db, input);
    const queryResultSets = [0, 1].map(setIndex => ({ sessionId: 'sql1', setIndex, sqlText: 'select ' + setIndex, status: 'success' }));
    const session = { sessionId: 'sql1', sqlText: 'select 0; select 1', status: 'success' };
    const artifacts = [0, 1].map(i => ({ artifactId: 'a' + i, resultSetId: 'rs' + i }));
    const applied = bindKnowledgeToResults(checked, { session, queryResultSets }, artifacts);
    assert.equal(applied.length, 1);
    assert.equal(applied[0]?.resultSetId, 'rs1');
    assert.equal(applied[0]?.messageId, turn.responseMessageId);
    assert.equal(applied[0]?.sourceVersion, 2);
    assert.deepEqual(bindKnowledgeToResults(checked, { session: { ...session, status: 'error' }, queryResultSets }, artifacts), []);
    assert.deepEqual(
        bindKnowledgeToResults(
            checked.map(item => ({ ...item, setIndex: undefined })),
            { session, queryResultSets },
            artifacts,
        ),
        [],
    );
    const query = { ...read, toolName: 'dory_run_readonly_sql', outputSummary: { sessionId: 'sql1', artifactIds: ['a0', 'a1'], appliedKnowledge: applied } };
    assert.deepEqual(appliedFromEvents([read], turn.workId), []);
    assert.deepEqual(appliedFromEvents([read, query], turn.workId), applied);
    assert.deepEqual(appliedFromEvents([{ ...query, inputSummary: { requestId: 'other' } }], turn.workId), []);
    assert.deepEqual(appliedFromEvents([query], 'w2'), []);
    currentRevision = 3;
    const restored = await readAgentAsset(db, { ...owner, ref });
    assert.equal(citation.revision, restored.citation.revision, 'a restore can have the same hash');
    assert.notEqual(restored.citation.deepLink, citation.deepLink);
    assert.equal(await knowledgeDecisionPrompt(db, input), null);
    await assert.rejects(checkKnowledgeClaims(db, input));
});

test('Work asks for declarations on current custom rules, never the default template or failed reads', async () => {
    const { knowledgeDecisionPrompt } = await import('@/lib/server/applied-knowledge');
    const { defaultKnowledgeRules } = await import('@dory/shared/utils/knowledge-rules');
    const db = dbMock();
    const source = await db.knowledge.getKnowledgeSource();
    const turn = { workId: 'w1', requestId: 'r1', responseMessageId: 'msg_r1' };
    const ref = knowledgeSourceAgentAssetRef('kn-1', 'source-1');
    const input = { organizationId: 'org-1', userId: 'u1', turn, connectionId: 'conn-1', knowledgeAccess: { disabled: false, connectionIds: ['conn-1'] } };
    for (const contentText of [defaultKnowledgeRules, 'Use UTC for all PR activity.']) {
        db.knowledge.getKnowledgeSource = async () => ({ ...source, systemRole: 'analysis_rules', contentText, currentRevision: 3 });
        const { citation } = await readAgentAsset(db, { ...input, ref });
        const read = { toolName: 'knowledge_rules_loaded', status: 'success', inputSummary: { requestId: turn.requestId }, outputSummary: citation };
        db.works = { listEvents: async () => [read] };
        assert.deepEqual((await knowledgeDecisionPrompt(db, input))?.candidates, contentText === defaultKnowledgeRules ? undefined : [{ ref, sourceVersion: 3 }]);
        read.status = 'error';
        assert.equal(await knowledgeDecisionPrompt(db, input), null);
    }
});

test('versioned document definitions participate in ambiguity review without granting read access', async () => {
    const { resolveSemanticModelContext } = await import('@/lib/server/semantic-model-context');
    const db = dbMock();
    const [source] = await db.knowledge.listKnowledgeSources();
    db.knowledge.listAnalysisRuleCandidates = async () => [];
    db.knowledge.listKnowledgeSources = async () => [source, { ...source, id: 'doc2' }].map(row => ({ ...row, currentRevision: 2 }));
    db.knowledge.getKnowledgeSource = async ({ id }: { id: string }) => ({
        ...source,
        id,
        currentRevision: 2,
        contentText: id === 'doc2' ? 'Daily PR authors' : 'Unique authors across the period',
    });
    const input = { organizationId: 'org-1', question: 'How many PR authors?', scope: { connectionIds: ['conn-1'] }, review: true };
    const result = await resolveSemanticModelContext(db, input);
    assert.equal(result.reviewSources?.length, 2);
    assert.equal(new Set(result.reviewSources?.map(item => item.id)).size, 2);
    assert.match(result.reviewSources![0]!.deepLink, /sourceVersion=2/);
    assert.equal(result.models.length, 0);
    assert.equal((await resolveSemanticModelContext(db, { ...input, allowedConnectionIds: [] })).reviewSources?.length ?? 0, 0);
});

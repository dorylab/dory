import assert from 'node:assert/strict';
import test from 'node:test';
import { organizationMembers, organizations, user } from '@dory/database/postgres/schemas';
import type { ReportResultPointer, ReportUpdateContext, ReportUpdateItem } from '@dory/shared/types/report-updates';
import { reportRetentionFixture } from '../../../../packages/database/scripts/tests/report-retention-fixture';
import { createReportUpdateActions } from '@/lib/actions/server/domains/report/updates';
import { checkedSqlSuggestions, citedSqlParagraphs, reviewSqlProse } from '@/lib/server/report-sql-update';
import { canvasBlocks } from '@/lib/work-documents/report-canvas';
import { initialWorkingState, versionContent } from '@/lib/work-documents/working-draft';
import { defaultSqlSelections, recoverLocalTabUpdates, recoverTabUpdates, reportUpdateSources, updateReady } from '@/lib/work-documents/report-updates';

test('SQL recovery only resumes the same report, draft and revision. Stale editors can copy SQL without replacing newer results', () => {
    const saved: ReportUpdateItem = { id: 'current', tabId: 'revenue', sourceTabId: 'revenue', title: 'Revenue', sql: 'SELECT 2', originalSql: 'SELECT 0', results: [] };
    const older = { ...saved, id: 'stale', sql: 'SELECT 1' };
    const removed = { ...older, id: 'removed', tabId: 'profit', title: 'Profit' };
    const initial: ReportUpdateContext = {
        document: { id: 'report', revision: 5, title: 'Sales', version: 5, content: { markdown: '', evidence: [], visuals: [], knowledge: [] } },
        draftId: 'current',
        draftRevision: 3,
        baseRevision: 4,
        latestRevision: 5,
        userId: 'alice',
        bindings: {},
        items: [saved],
    };
    const local = { draftId: 'current', revision: 3, reportRevision: 5, items: [older, removed] };
    assert.deepEqual(recoverLocalTabUpdates(initial, local).pending, local.items);
    assert.deepEqual(recoverLocalTabUpdates(initial, { ...local, items: [] }).pending, []);
    for (const stale of [{ revision: 2 }, { reportRevision: 4 }, { draftId: 'different' }, { draftId: undefined }]) {
        const recovery = recoverLocalTabUpdates(initial, { ...local, ...stale });
        assert.equal(recovery.pending, undefined);
        assert.deepEqual(recovery.conflicts, local.items);
        assert.equal(recoverLocalTabUpdates(initial, { ...local, ...stale, items: [] }).pending, undefined);
    }
    assert.deepEqual(recoverLocalTabUpdates(initial, { ...local, revision: 2, items: [saved] }).conflicts, []);
    assert.deepEqual(recoverTabUpdates([saved, older, removed], {}), [saved, removed]);
});

test('SQL preview and selected replacements are scoped to the working draft. AI review is opt-in and applied once', async () => {
    const f = await reportRetentionFixture();
    const owner = { organizationId: 'org', userId: 'alice' },
        connectionId = 'sec',
        workId = 'baidu';
    const sqlByTab = new Map<string, string>();
    let aiCalls = 0;
    const reportUpdateActions = createReportUpdateActions(async ({ results, content }) => {
        aiCalls++;
        if (aiCalls === 1) throw new Error('AI unavailable');
        const linked = results.find(entry => entry.replaces.length);
        if (!linked) return { edits: [], insertions: [], reason: 'Unrelated to financials' };
        const blocks = canvasBlocks(content);
        assert.equal(results.length, 1);
        return {
            edits: [
                {
                    blockId: blocks.find(b => b.source.includes('经营现金流需要'))!.id,
                    text: '更新后的金额为 8。 [依据](dory://evidence-group/quality)',
                    artifactIds: [linked.evidence.artifactId],
                },
            ],
            insertions: [],
            reason: '',
        };
    });
    let projectId: string | null = null;
    let activated: string | null = null;
    const context = {
        ...owner,
        access: { permissions: { connection: { read: true }, artifact: { read: true }, work: { read: true }, sql: { read: true } } },
        services: {
            db: {
                workDocuments: f.reports,
                artifacts: f.catalog,
                resultSets: f.results,
                works: {
                    getById: async () => ({ ...owner, workId, metadata: { source: 'internal_chat', chatId: 'original-chat' } }),
                    ensureReportWorkspace: async (input: { connectionId: string }) => {
                        activated = input.connectionId;
                    },
                },
                chat: { readSession: async () => ({ projectId }) },
                connections: { getById: async () => ({}) },
                tabState: { loadTabState: async (id: string) => ({ content: sqlByTab.get(id) }) },
            },
        },
    };
    async function action(id: string, input: unknown): Promise<any> {
        const a = reportUpdateActions.find(action => action.id === 'report.updates.' + id)!;
        return a.handler(context as never, a.inputSchema.parse(input) as never);
    }
    async function run(tabId: string, sessionId: string, setIndex: number, sql: string, rows: { year: number; amount: number }[], batchSql = sql): Promise<ReportResultPointer> {
        sqlByTab.set(tabId, batchSql);
        const result = await f.results.persistQueryResultSet({
            workId,
            ...owner,
            connectionId,
            tabId: tabId || undefined,
            sessionId,
            sourceDatabaseName: 'sec_financials',
            sessionSqlText: batchSql,
            rows,
            resultSet: {
                sessionId,
                setIndex,
                sqlText: sql,
                status: 'success',
                rowCount: rows.length,
                columns: [
                    { name: 'year', type: 'Int64' },
                    { name: 'amount', type: 'Int64' },
                ],
            },
        });
        return { connectionId, tabId, sessionId, setIndex, resultSetId: result.resultSetId, sql, database: 'sec_financials', rowCount: rows.length };
    }
    try {
        // The Web repository checks active membership when reopening a report.
        await f.db.insert(user).values({ id: owner.userId, name: 'Alice', email: 'alice@example.test' });
        await f.db.insert(organizations).values({ id: owner.organizationId, ownerUserId: owner.userId, name: 'Reports' });
        await f.db.insert(organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
        const old = await run('metrics', 'metrics-original', 0, 'select year, amount from financials', [{ year: 2023, amount: 1 }]);
        const id = 'artifact_' + old.resultSetId;
        const profit = await f.seedEvidence('profit-reference');
        const report = await f.reports.create({
            ...owner,
            creationKey: 'baidu-test',
            scope: { connectionIds: [connectionId] },
            title: '百度最近 3 年财报怎么样',
            content: {
                sourceWorkId: workId,
                markdown:
                    '## 财务概览\n\n![核心财务指标](dory://visual/core)\n\n## 现金流分析\n\n经营现金流需要结合利润变化解读。 [依据](dory://evidence-group/quality)\n\n![对照表](dory://visual/copy)',
                visuals: [
                    { id: 'core', title: '核心财务指标', type: 'table', evidenceId: id },
                    {
                        id: 'copy',
                        title: '对照表',
                        type: 'chart',
                        evidenceId: id,
                        chartSpec: { version: 1, chartType: 'line', xKey: 'year', yKey: 'sum:amount', groupKey: '__none__' },
                    },
                ],
                knowledge: [],
                evidenceGroups: [{ id: 'quality', references: [{ artifactId: 'profit-reference' }, { artifactId: id }] }],
                evidence: [
                    profit,
                    {
                        artifactId: id,
                        title: '核心指标',
                        connectionId,
                        connectionName: 'SEC',
                        sourceDatabaseName: old.database,
                        sourceSchemaName: 'reporting',
                        runId: workId,
                        sql: old.sql,
                        rows: [{ year: 2023, amount: 1 }],
                        rowCount: 1,
                        columns: ['year', 'amount'],
                        truncated: false,
                        capturedAt: new Date().toISOString(),
                    },
                ],
            },
        });
        const key = { ...owner, documentId: report.id, workId, revision: report.revision },
            initial = await action('get', key);
        assert.equal(initial.bindings[id].sessionId, old.sessionId);

        const imported = await run('', 'no-console-tab', 0, old.sql, [{ year: 2023, amount: 1 }]);
        const artifactId = 'artifact_' + imported.resultSetId;
        assert.equal((await f.catalog.get({ ...owner, artifactId })).workspaceTarget, null);
        const importedReport = await f.reports.create({
            ...owner,
            creationKey: 'no-console-tab',
            scope: report.scope,
            title: 'Imported report',
            content: {
                sourceWorkId: workId,
                markdown: '![Metrics](dory://visual/metrics)',
                visuals: [{ id: 'metrics', title: 'Metrics', type: 'table', evidenceId: artifactId }],
                knowledge: [],
                evidence: [{ ...report.content.evidence.find(entry => entry.artifactId === id)!, artifactId }],
            },
        });
        const importedKey = { workId, documentId: importedReport.id, revision: importedReport.revision };
        const restored = (await action('get', importedKey)).bindings[artifactId];
        assert.equal(restored.sessionId, imported.sessionId);
        assert.equal(restored.sql, imported.sql);
        assert.ok(restored.tabId);
        assert.equal((await action('get', importedKey)).bindings[artifactId].tabId, restored.tabId);
        context.access.permissions.connection.read = false;
        assert.deepEqual((await action('get', importedKey)).bindings, {});
        context.access.permissions.connection.read = true;

        const blank = await f.reports.create({
            ...owner,
            creationKey: 'text-only',
            scope: { connectionMode: 'auto', connectionIds: [] },
            title: 'Text only',
            content: { markdown: 'Intro', visuals: [], evidence: [], knowledge: [] },
        });
        const blankKey = { documentId: blank.id, workId: 'report_' + blank.id, revision: blank.revision };
        await assert.rejects(action('get', blankKey), /unavailable/);
        await f.reports.initializeWorkingDraft({ ...owner, documentId: blank.id, baseRevision: blank.revision, state: initialWorkingState(blank.title, report.content) });
        const adopted = await action('get', blankKey);
        assert.equal(activated, connectionId);
        assert.equal(adopted.bindings[id].sql, old.sql);
        await assert.rejects(action('get', { ...blankKey, workId: 'other' }), /unavailable/);
        await assert.rejects(action('get', { ...blankKey, historical: true }), /unavailable/);
        projectId = 'another-project';
        await assert.rejects(action('get', blankKey), /unavailable/);
        projectId = null;
        context.access.permissions.artifact.read = false;
        await assert.rejects(action('get', blankKey), /unavailable/);
        context.access.permissions.artifact.read = true;
        const result = await run(
            'metrics',
            'metrics-updated',
            0,
            old.sql + ' order by year',
            Array.from({ length: 9 }, (_, i) => ({ year: 2023 + Math.floor(i / 3), amount: i })),
        );
        const cashSql = 'select year, amount from cash_flow';
        const batchSql = 'select 1; ' + cashSql;
        const exploratory = await run('cash', 'cash-updated', 0, 'select 1', [], batchSql);
        const cash = await run(
            'cash',
            'cash-updated',
            1,
            cashSql,
            [
                { year: 2023, amount: 366 },
                { year: 2024, amount: 212 },
                { year: 2025, amount: -30 },
            ],
            batchSql,
        );
        function item(result: ReportResultPointer, title: string, originalSql: string | null): ReportUpdateItem {
            return { id: crypto.randomUUID(), tabId: result.tabId, sourceTabId: result.tabId, title, sql: result.sql, originalSql, executedSql: result.sql, results: [result] };
        }
        const core = item(result, 'Metrics', old.sql),
            line = { ...item(cash, 'Cash flow', null), sql: batchSql, executedSql: batchSql, results: [exploratory, cash] };
        assert.equal(updateReady({ ...core, sql: 'select 0' }), false);
        const edit = { ...key, baseRevision: initial.baseRevision, expectedDraftRevision: initial.draftRevision };
        async function save(items: ReportUpdateItem[]) {
            const saved = await action('save', { ...edit, items });
            edit.expectedDraftRevision = saved.draftRevision;
        }
        const commit = () => action('commit', { ...edit, requestId: crypto.randomUUID() });
        await assert.rejects(save([{ ...core, results: [{ ...result, sessionId: 'wrong-session' }] }]), /workspace/);
        await save([core, { ...line, results: [] }]);
        await assert.rejects(commit(), /every changed SQL tab/);
        await save([core, { ...line, results: [cash] }]);
        await assert.rejects(commit(), /complete SQL tab/);
        await save([core, line]);
        sqlByTab.set(core.tabId, 'select 0');
        await assert.rejects(commit(), /saved tab SQL changed/);
        sqlByTab.set(core.tabId, core.sql);
        await assert.rejects(f.results.deleteResultSet({ organizationId: 'org', resultSetId: cash.resultSetId }), /retained by a report/);
        const originalDraft = (await f.reports.workingDraft(edit))!;
        const manual = await f.reports.saveWorkingDraft({
            ...edit,
            state: {
                ...originalDraft.state,
                title: '手工标题',
                content: { ...originalDraft.state.content, body: originalDraft.state.content.body + '\n\n手工段落。\n\n<DataTable source="core" />' },
            },
        });
        await assert.rejects(commit(), /changed/);
        edit.expectedDraftRevision = manual.revision;
        const preview = await action('commit', { ...edit, mode: 'preview', requestId: crypto.randomUUID() });
        assert.equal(preview.previews.length, 3);
        assert.equal(preview.previews[0].targets[0].occurrences, 2);
        assert.equal(preview.previews[0].review.length, 1);
        assert.deepEqual(
            defaultSqlSelections(preview.previews).map(item => item.visualIds),
            [['core', 'copy'], [], []],
        );
        assert.equal(aiCalls, 0);
        const selections = [{ resultSetId: result.resultSetId, sourceArtifactId: id, visualIds: ['core'] }];
        const request = { ...edit, mode: 'apply', requestId: crypto.randomUUID(), selections };
        await assert.rejects(action('commit', { ...request, selections: [{ ...selections[0], visualIds: ['missing'] }] }), /unavailable/);
        await assert.rejects(action('commit', { ...request, selections: [{ ...selections[0], sourceArtifactId: 'profit-reference' }] }), /binding/);
        const applied = await action('commit', request);
        assert.deepEqual(await action('commit', request), applied);
        await assert.rejects(action('commit', { ...request, selections: [] }), /already used/);
        assert.equal(aiCalls, 0);
        assert.equal(applied.revision, key.revision);
        assert.equal((await f.reports.get(key)).revision, key.revision);
        const working = await action('get', key);
        assert.equal(working.items.length, 1);
        assert.equal(working.items[0].id, line.id);
        const branches = (await f.reports.workingDraft(edit))!.state.tabs;
        assert.deepEqual(branches.find(tab => tab.sourceArtifactId === id)?.componentIds, ['copy']);
        assert.deepEqual(branches.find(tab => tab.sourceArtifactId === 'artifact_' + result.resultSetId)?.componentIds, ['core']);
        const content = working.document.content;
        assert.equal(working.document.title, '手工标题');
        assert.ok(content.body.includes('手工段落。'));
        assert.equal(content.visuals.find((v: any) => v.id === 'copy').evidenceId, id);
        assert.equal(content.visuals.find((v: any) => v.id === 'core').evidenceId, 'artifact_' + result.resultSetId);
        assert.equal(content.evidence.find((e: any) => e.sql === result.sql).sourceSchemaName, 'reporting');
        assert.deepEqual(
            content.evidenceGroups[0].references.map((r: any) => r.artifactId),
            ['profit-reference', id],
        );
        assert.equal(content.evidenceGroups[0].needsReview, true);
        assert.equal((await f.reports.workingDraft(edit))!.state.proseNeedsReview, true);
        assert.ok(working.bindings['artifact_' + result.resultSetId]);
        assert.equal((await action('get', { ...key, historical: true })).document.title, report.title);
        edit.expectedDraftRevision = applied.draftRevision;

        // Reopen the sibling on the old snapshot. Its tab and statement index match
        // both snapshots, so only an explicit source can identify the old one.
        const rerun = await run('metrics', 'new-session', 0, old.sql + ' order by year desc', [{ year: 2025, amount: 8 }]);
        const sibling = { ...item(rerun, 'Chart', old.sql), sourceArtifactId: id };
        assert.equal(reportUpdateSources({ ...sibling, sourceArtifactId: undefined }, working.bindings)[0].sources.length, 2);
        assert.equal(reportUpdateSources(sibling, working.bindings)[0].sources.length, 1);
        await save([sibling, line]);
        const chooseChart = [{ resultSetId: rerun.resultSetId, sourceArtifactId: id, visualIds: ['copy'] }];
        const suggest = () => action('commit', { ...edit, requestId: crypto.randomUUID(), mode: 'suggest', selections: chooseChart });
        await assert.rejects(suggest(), /AI unavailable/);
        const suggestions = (await suggest()).suggestions;
        assert.equal(aiCalls, 2);
        assert.equal(suggestions.length, 1);
        assert.equal((await f.reports.workingDraft(edit))!.revision, edit.expectedDraftRevision);
        const accepted = { ...edit, mode: 'apply', requestId: crypto.randomUUID(), selections: chooseChart, accepted: suggestions };
        await assert.rejects(action('commit', { ...accepted, accepted: [{ ...suggestions[0], text: '## Replaced' }] }), /preserve/);
        const merged = await action('commit', accepted);
        const updated = (await f.reports.workingDraft(edit))!;
        assert.equal(updated.revision, merged.draftRevision);
        assert.ok(updated.state.content.body?.includes('更新后的金额为 8。'));
        assert.ok(updated.state.content.body?.includes('手工段落。'));
        assert.equal(updated.state.content.visuals.find(v => v.id === 'core')?.evidenceId, 'artifact_' + result.resultSetId);
        assert.ok(updated.state.content.visuals.find(v => v.id === 'copy')?.chartData);
        assert.equal(updated.state.content.evidenceGroups?.[0].references[1].artifactId, 'artifact_' + rerun.resultSetId);
        assert.equal(updated.state.content.evidenceGroups?.[0].needsReview, true);
        assert.equal((await f.reports.versions(key)).length, 1);
        edit.expectedDraftRevision = updated.revision;
        await assert.rejects(f.reports.saveWorkingVersion({ ...edit, requestId: crypto.randomUUID(), content: versionContent(updated) }), /Review/);
        const append = await action('commit', {
            ...edit,
            mode: 'apply',
            requestId: crypto.randomUUID(),
            selections: [{ resultSetId: cash.resultSetId, visualIds: [], insert: true }],
        });
        const final = (await f.reports.workingDraft(edit))!;
        assert.equal(final.revision, append.draftRevision);
        assert.equal(final.state.updates?.length, 0);
        assert.ok(final.state.content.visuals.some(v => v.evidenceId === 'artifact_' + cash.resultSetId));
        assert.ok(!final.state.content.evidence.some(e => e.artifactId === 'artifact_' + exploratory.resultSetId));
        assert.equal((await f.reports.versions(key)).length, 1);
        assert.equal(aiCalls, 2);
        edit.expectedDraftRevision = append.draftRevision;
        const other = item(await run('other', 'other-session', 0, 'select 3', []), 'Unrelated', null);
        const superseded = item(await run('same-tab', 'prior-session', 0, 'select 5', []), 'Prior SQL', null);
        await save([other, superseded]);
        const renamed = await f.reports.rename({ ...key, title: '另一个标题', expectedRevision: key.revision });
        await assert.rejects(commit(), /changed/);
        const current = item(await run('same-tab', 'current-session', 0, 'select 6', []), 'Newer SQL', null);
        await f.reports.initializeWorkingDraft({
            ...owner,
            documentId: key.documentId,
            baseRevision: renamed.revision,
            state: { ...initialWorkingState(renamed.title, renamed.content), updates: [current] },
        });
        const recovered = await action('get', { ...key, revision: renamed.revision });
        assert.equal(recovered.items.length, 2);
        assert.equal(recovered.items[0].sql, current.sql);
        assert.equal(updateReady(recovered.items[0]), true);
        assert.equal(recovered.items[1].sql, other.sql);
        assert.equal(updateReady(recovered.items[1]), false);
        const stored = await f.reports.currentWorkingDraft({ ...key, revision: renamed.revision });
        assert.deepEqual(
            stored?.state.updates?.map(item => item.id),
            [current.id, other.id],
        );
    } finally {
        await f.close();
    }
});

test('conclusion suggestions can only update individually cited paragraphs and preserve the full link list', () => {
    const content = {
        markdown: '',
        visuals: [],
        evidence: [],
        knowledge: [],
        body: 'Personal notes.\n\n- Original [Sales](dory://evidence/old)\n- Related [Orders](dory://evidence/old)\n- Other [Costs](dory://evidence/cost)',
    };
    const blocks = citedSqlParagraphs(content);
    assert.equal(blocks.length, 3);
    const revisions = new Map([['old', 'new']]);
    const edit = { blockId: blocks[0].id, artifactIds: ['new'], text: 'Updated [Sales](dory://evidence/old)' };
    assert.throws(() => checkedSqlSuggestions(content, revisions, [{ ...edit, text: edit.text + ' [external](https://example.org)' }]), /preserve/);
    assert.throws(() => checkedSqlSuggestions(content, revisions, [{ ...edit, blockId: blocks[2].id }]), /does not match/);
    const accepted = checkedSqlSuggestions(content, revisions, [edit]);
    reviewSqlProse(content, revisions, accepted);
    assert.equal(content.body, 'Personal notes.\n\n- Updated [Sales](dory://evidence/new)\n- Related [Orders](dory://evidence/old)\n- Other [Costs](dory://evidence/cost)');
});

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ChatMessagePart } from '@dory/shared/types/chat';
import { getOrganizationPermissionMap } from '@dory/shared/types/organization';
import type { ReportWorkingDraft } from '@dory/shared/types/report-workspace';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;

test('an inaccessible project proposal can be discarded without exposing it or blocking another review', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'dory-report-review-'));
    process.env.DB_TYPE = 'pglite';
    process.env.PGLITE_DB_PATH = join(directory, 'db');
    process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = join(directory, 'artifacts');
    const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
    t.after(async () => {
        await resetPgliteClient();
        await rm(directory, { recursive: true, force: true });
    });
    const { getClient } = await import('@dory/database/postgres/client');
    const { getDBService } = await import('@dory/database');
    const schema = await import('@dory/database/postgres/schemas');
    const { resolveOrganizationAccess } = await import('@/lib/server/authz');
    const { listReportEditReviews, decideReportEdit } = await import('@/lib/server/report-edit-review');
    const database = await getClient();
    await migrate(database as unknown as PgliteDatabase, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
    const db = await getDBService();
    const owner = { userId: 'alice', organizationId: 'org' };
    await database.insert(schema.user).values({ id: owner.userId, name: 'Alice', email: 'alice@example.test' });
    await database.insert(schema.organizations).values({ id: owner.organizationId, name: 'Reports', ownerUserId: owner.userId });
    await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
    await database
        .insert(schema.connections)
        .values({ id: 'sales', organizationId: owner.organizationId, type: 'sqlite', engine: 'sqlite', name: 'Sales', path: join(directory, 'sales.sqlite') });
    const access = await resolveOrganizationAccess(owner.organizationId, owner.userId);
    assert.ok(access);
    const projectDraft = { ...owner, name: 'Project', instructions: '', connectionIds: ['sales'], databasesByConnection: {}, knowledgeModelIds: [] };
    const project = await db.workProjects.create(projectDraft);
    const chat = await db.chat.createGlobalSession({ ...owner, projectId: project.id });
    const scope = {
        connectionIds: projectDraft.connectionIds,
        connectionMode: 'manual' as const,
        knowledgeMode: 'none' as const,
        projectId: project.id,
        projectRevision: project.revision,
    };
    const content = { markdown: '', visuals: [], knowledge: [], evidence: [] };
    const { id } = await db.workDocuments.create({ ...owner, scope, chatId: chat.id, creationKey: 'first', content, title: 'Sales' });
    const target = { ...owner, documentId: id };
    const saved = await db.workDocuments.update({
        ...target,
        scope,
        expectedRevision: 1,
        title: 'Sales',
        status: 'ready',
        source: 'user',
        content: { ...content, markdown: 'Saved' },
    });
    async function propose(requestId: string, markdown: string, projectRevision: number) {
        const turn = { ...target, requestId };
        await db.workDocuments.stageAgent({
            ...turn,
            scope: { ...scope, projectRevision },
            sourceChatId: chat.id,
            title: 'Sales',
            expectedRevision: saved.revision,
            status: 'ready',
            content: { ...content, markdown },
        });
        await db.workDocuments.finishAgent(turn);
    }
    await propose('first', 'Confidential text', project.revision);
    const [original] = (await listReportEditReviews(db, access, id)).edits;
    assert.ok('after' in original);
    assert.equal(original.after.body, 'Confidential text');
    await db.workProjects.update({ ...projectDraft, projectId: project.id, revision: project.revision, name: 'Renamed' });
    await propose('second', 'Revised proposal', project.revision + 1);
    const { edits } = await listReportEditReviews(db, access, id);
    assert.equal(edits.length, 2);
    const stale = edits.find(item => item.requestId === 'first')!;
    const current = edits.find(item => item.requestId === 'second')!;
    assert.deepEqual(stale, { requestId: 'first', token: original.token, submittedAt: original.submittedAt, unavailable: true });
    assert.ok('after' in current);
    assert.equal(current.after.body, 'Revised proposal');
    const discard = { action: 'discard', requestId: 'first', token: stale.token };
    await assert.rejects(decideReportEdit(db, access, id, { ...discard, action: 'approve' }), /project changed/);
    await assert.rejects(decideReportEdit(db, { ...access, permissions: getOrganizationPermissionMap('viewer') }, id, discard), /edit access/);
    await assert.rejects(decideReportEdit(db, { ...access, userId: 'bob' }, id, discard), /unavailable/);
    await assert.rejects(decideReportEdit(db, access, id, { ...discard, token: current.token }), /no longer pending/);
    process.env.DORY_WORK_REPORT_DISABLED_STAGES = 'P1';
    try {
        await assert.rejects(decideReportEdit(db, access, id, { action: 'approve', requestId: 'second', token: current.token }), /P1/);
        await decideReportEdit(db, access, id, discard);
        await decideReportEdit(db, access, id, discard);
        assert.equal((await db.workDocuments.getVersion({ ...target, revision: saved.revision })).content.markdown, 'Saved');
    } finally {
        delete process.env.DORY_WORK_REPORT_DISABLED_STAGES;
    }
    assert.equal((await db.workDocuments.get(target)).revision, saved.revision);
    assert.deepEqual(
        (await listReportEditReviews(db, access, id)).edits.map(item => item.requestId),
        ['second'],
    );
    await decideReportEdit(db, access, id, { action: 'approve', requestId: 'second', token: current.token });
    const updated = await db.workDocuments.get(target);
    assert.equal(updated.revision, saved.revision + 1);
    assert.equal(updated.content.markdown, 'Revised proposal');
    assert.equal((await listReportEditReviews(db, access, id)).edits.length, 0);

    // A user-selected answer is copied from server history into the same working draft.
    const { addAnswerAction } = await import('@/lib/actions/server/domains/report/add-answer');
    assert.deepEqual(addAnswerAction.exposure.actors, ['user']);
    const direct = await db.chat.createGlobalSession({ ...owner });
    const report = await db.workDocuments.create({
        ...owner,
        scope: { connectionIds: ['sales'], knowledgeMode: 'none' },
        chatId: direct.id,
        creationKey: 'answer',
        content,
        title: 'Answer',
    });
    const destination = { ...owner, documentId: report.id };
    const version = await db.workDocuments.update({
        ...destination,
        scope: report.scope,
        expectedRevision: report.revision,
        title: report.title,
        status: 'ready',
        source: 'user',
        content: { ...content, markdown: 'Initial text' },
    });
    const source = { ...owner, sessionId: direct.id };
    await db.chat.appendMessage({ ...source, message: { ...source, id: 'answer', role: 'assistant', parts: [{ type: 'text', text: 'New result from the conversation.' }] } });
    const context = { ...owner, access, services: { db } };
    const operationId = crypto.randomUUID();
    const add = (changes: Record<string, unknown> = {}) =>
        Promise.resolve(
            addAnswerAction.handler(
                context as never,
                addAnswerAction.inputSchema.parse({
                    operationId,
                    chatId: direct.id,
                    messageId: 'answer',
                    documentId: report.id,
                    revision: version.revision,
                    includeText: true,
                    chartIds: [],
                    ...changes,
                }),
            ),
        );
    const [first, concurrent] = await Promise.all([add(), add()]);
    assert.equal(first.draftRevision, concurrent.draftRevision);
    const retry = await add();
    assert.equal(first.draftRevision, retry.draftRevision);
    await assert.rejects(add({ selectedText: 'New result' }), /already used/);
    await assert.rejects(add({ operationId: crypto.randomUUID(), selectedText: 'invented' }), /selected text/);
    const repeated = await add({ operationId: crypto.randomUUID() });
    assert.equal(repeated.draftRevision, first.draftRevision + 1);
    await add({ operationId: crypto.randomUUID(), selectedText: 'New result' });

    const draft = await db.workDocuments.workingDraft({ ...destination, baseRevision: version.revision });
    assert.ok(draft);
    assert.match(draft.state.content.body!, /Initial text\s+New result from the conversation\./);
    assert.equal(draft.state.canvas?.undo?.content.body?.match(/New result from the conversation/g)?.length, 2);
    assert.match(draft.state.content.body!, /New result$/);
    assert.equal((await db.workDocuments.get(destination)).revision, version.revision);
    await assert.rejects(add({ messageId: 'fabricated' }), /answer/);
    await assert.rejects(add({ operationId: crypto.randomUUID(), chartIds: ['fabricated'] }), /chart/);
    await assert.rejects(add({ chatId: chat.id }), /conversation/);
    await assert.rejects(add({ operationId: crypto.randomUUID(), workingDraft: { id: draft.id, revision: draft.revision + 1, baseRevision: draft.baseRevision } }), /changed/);
    const turn = { ...destination, requestId: 'interactive' };
    await db.workDocuments.beginWorkingProposal({ ...turn, draft, content: draft.state.content });
    const changed = { ...draft.state.content, markdown: 'Proposed text', body: 'Proposed text' };
    await db.workDocuments.stageAgent({ ...turn, title: 'Proposed title', scope: version.scope, expectedRevision: version.revision, content: changed, status: 'ready' });
    await db.workDocuments.finishAgent(turn);
    const [review] = (await listReportEditReviews(db, access, report.id)).edits;
    assert.ok('after' in review && review.workingProposal);
    const result = await decideReportEdit(db, access, report.id, { action: 'approve', requestId: review.requestId, token: review.token });
    assert.equal(result.revision, null);
    const accepted = await db.workDocuments.workingDraft({ ...destination, baseRevision: version.revision });
    assert.ok(accepted);
    assert.equal(accepted.state.title, 'Proposed title');
    const { changeReportDraft } = await import('@/lib/work-documents/working-draft');
    assert.equal(changeReportDraft(accepted, { type: 'undo' }).title, version.title);
    assert.equal(accepted?.state.content.body, 'Proposed text');
    assert.equal(accepted?.state.canvas?.undo?.content.body, draft.state.content.body);
    assert.equal((await db.workDocuments.get(destination)).revision, version.revision);
    assert.equal((await listReportEditReviews(db, access, report.id)).edits.length, 0);

    await t.test('the hosted Work tool stages the proposal against the private copy', async () => {
        assert.ok(accepted);
        const { createWorkDocumentTools } = await import('@/lib/server/work-document-tools');
        const requestId = 'hosted-interactive';
        const run = await db.works.startChatTurn({
            ...owner,
            requestId,
            externalSessionId: 'chat:' + direct.id,
            metadata: { source: 'internal_chat', chatId: direct.id, reportTarget: { documentId: report.id }, analysisScope: version.scope },
        });
        await db.workDocuments.beginWorkingProposal({ ...destination, requestId, draft: accepted, content: accepted.state.content });
        const tools = createWorkDocumentTools({
            ...destination,
            requestId,
            db,
            chatId: direct.id,
            creationKey: 'answer',
            scope: version.scope,
            requireUpdate: true,
            runId: async () => run.workId,
        });
        await tools.tools.updateWorkReport.execute!(
            { documentId: report.id, expectedRevision: version.revision, patch: { edits: [], appendText: 'Hosted suggestion.', status: 'ready' } },
            { toolCallId: 'hosted-suggestion', messages: [], context: {} },
        );
        await tools.assertReady();
        assert.equal(tools.pendingReview(), true);
        const [review] = (await listReportEditReviews(db, access, report.id)).edits;
        assert.ok('after' in review && review.workingProposal);
        assert.match(review.after.body ?? '', /Proposed text[\s\S]*Hosted suggestion/);
        await decideReportEdit(db, access, report.id, { action: 'discard', requestId, token: review.token });
        assert.equal((await db.workDocuments.currentWorkingDraft({ ...destination, revision: version.revision }))?.revision, accepted.revision);
        assert.equal((await db.workDocuments.get(destination)).revision, version.revision);
        await db.works.finishChatTurn({ ...owner, workId: run.workId, requestId, outcome: 'completed' });
    });

    await t.test('the local Work tool reads the private draft and leaves a review without writing the report', async () => {
        assert.ok(accepted);
        const { getAgentExecutionTools } = await import('@/lib/server/agent-execution');
        const requestId = 'local-interactive';
        const run = await db.works.startChatTurn({
            ...owner,
            requestId,
            externalSessionId: 'chat:' + direct.id,
            metadata: {
                source: 'internal_chat',
                chatId: direct.id,
                workReadOnly: true,
                reportReadOnly: false,
                outputIntent: 'answer',
                reportTarget: { documentId: report.id },
                analysisScope: version.scope,
            },
        });
        await db.workDocuments.beginWorkingProposal({ ...destination, requestId, draft: accepted, content: accepted.state.content });
        const ctx = {
            ...owner,
            access,
            currentConnectionId: null,
            actor: {
                type: 'agent' as const,
                id: owner.userId,
                scopes: ['connections:read', 'schema:read', 'query:read', 'tabs:read', 'tabs:write', 'knowledge:read', 'assets:read'],
            },
            audit: { record: () => undefined },
            services: { db, agentTurn: { workId: run.workId, requestId, responseMessageId: 'local-answer' } },
        };
        const finish = getAgentExecutionTools().find(tool => tool.name === 'dory_finish_work')!;
        const input = { workId: run.workId, findings: [], steps: ['Analyze report'] };
        const view = (await finish.execute(ctx, { ...input, status: 'active', report: { documentId: report.id, read: true } })) as { report: { body: string } };
        assert.equal(view.report.body, 'Proposed text');
        const outcome = (await finish.execute(ctx, {
            ...input,
            status: 'completed',
            finalAnswer: 'Review the proposed addition.',
            report: { documentId: report.id, expectedRevision: version.revision, patch: { edits: [], appendText: 'MCP analysis.', status: 'ready' } },
        })) as { reportPendingReview: boolean; reportSaved: boolean };
        assert.equal(outcome.reportPendingReview, true);
        assert.equal(outcome.reportSaved, false);
        assert.equal((await db.workDocuments.currentWorkingDraft({ ...destination, revision: version.revision }))?.revision, accepted.revision);
        const [proposal] = (await listReportEditReviews(db, access, report.id)).edits;
        assert.ok('after' in proposal && proposal.workingProposal);
        assert.match(proposal.after.body ?? '', /MCP analysis/);
        assert.equal((await db.workDocuments.get(destination)).revision, version.revision);
    });

    await t.test('adding a saved chat chart uses the original result and binds the new SQL tab', async () => {
        const chat = await db.chat.createGlobalSession(owner);
        const run = await db.works.startChatTurn({
            ...owner,
            requestId: 'chart-source',
            externalSessionId: 'chat:' + chat.id,
            metadata: { source: 'internal_chat', chatId: chat.id, analysisScope: version.scope },
        });
        const query = { ...owner, workId: run.workId };
        const sql = "SELECT 'May' AS month, 42 AS revenue";
        await db.resultSets.persistQueryResultSet({
            ...query,
            connectionId: 'sales',
            sessionId: 'chart-query',
            sessionSqlText: sql,
            resultSet: { sessionId: 'chart-query', setIndex: 0, sqlText: sql, status: 'success' },
            rows: [{ month: 'May', revenue: 42 }],
        });
        const [artifact] = await db.artifacts.listByWork(query);
        await db.works.finishChatTurn({ ...query, requestId: 'chart-source', outcome: 'completed' });
        const chart: ChatMessagePart = {
            type: 'tool-chartBuilder',
            toolCallId: 'chart-call',
            state: 'output-available',
            output: {
                type: 'chart',
                chartType: 'bar',
                title: 'Revenue',
                xKey: 'month',
                yKeys: [{ key: 'revenue' }],
                source: { artifactId: artifact.id },
                dataState: 'ready',
                data: [{ month: 'forged', revenue: 999 }],
            },
        };
        const source = { ...owner, sessionId: chat.id };
        await db.chat.appendMessage({ ...source, message: { ...source, id: 'chart-message', role: 'assistant', parts: [chart] } });
        const selection = { operationId: crypto.randomUUID(), chatId: chat.id, messageId: 'chart-message', includeText: false, chartIds: ['chart-call'] };
        await assert.rejects(add({ ...selection, chartIds: ['unavailable'] }), /selected chart/);
        await add(selection);
        const current = await db.workDocuments.currentWorkingDraft({ ...destination, revision: version.revision });
        assert.ok(current);
        const [visual] = current.state.content.visuals;
        assert.equal(visual.evidenceId, artifact.id);
        assert.equal(Number(current.state.content.evidence[0].rows[0].revenue), 42);
        assert.deepEqual(current.state.tabs[0].componentIds, [visual.id]);
        assert.equal(current.state.tabs[0].sql, sql);
        const { reportWorkingDraftActions } = await import('@/lib/actions/server/domains/report/working-draft');
        const { draftIdentity } = await import('@/lib/work-documents/report-editor-session');
        async function action(name: 'apply' | 'saveDraft', draft: ReportWorkingDraft, values: Record<string, unknown>) {
            const definition = reportWorkingDraftActions.find(item => item.id === 'report.workspace.' + name)!;
            return (await definition.handler(context as never, definition.inputSchema.parse({ ...draftIdentity(draft), ...values }) as never)) as ReportWorkingDraft;
        }
        const removed = await action('apply', current, { operation: { type: 'undo' } });
        assert.equal(removed.state.tabs.length, 0);
        assert.equal(removed.state.activeTabId, null);
        assert.equal(removed.state.content.body, 'Proposed text');
        for (const editor of ['sync', 'discard']) {
            await add({ ...selection, operationId: crypto.randomUUID() });
            const withChart = await db.workDocuments.currentWorkingDraft({ ...destination, revision: version.revision });
            assert.ok(withChart);
            const input = { title: 'Answer', body: 'Manual text', visuals: [], tabs: [], activeTabId: null };
            const clean = await action('saveDraft', withChart, { ...input, editor });
            assert.equal(clean.state.content.body?.trim(), editor === 'sync' ? 'Manual text' : 'Initial text');
            assert.equal(clean.state.content.evidence.length, 0);
            assert.equal(clean.state.tabs.length, 0);
            await action('saveDraft', clean, { ...input, body: clean.state.content.body, tabs: clean.state.tabs });
        }
        assert.equal((await db.workDocuments.get(destination)).revision, version.revision);
    });
});

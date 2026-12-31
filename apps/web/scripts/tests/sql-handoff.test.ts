import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Database from 'better-sqlite3';
import type { SqlHandoffHistoryEntry, SqlHandoffPreview, SqlHandoffRun } from '@dory/shared/types/sql-handoff';
import type { ProposalResponse, ProposalPreview, ProposalReceipt } from '@dory/shared/types/knowledge-proposal';
import type { ReportUpdateContext, ReportResultPointer, ReportUpdateItem } from '@dory/shared/types/report-updates';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { reportHandoffOptions } from '@/lib/work-documents/sql-handoff';

const require = createRequire(import.meta.url);
const serverOnly = require.resolve('server-only');
require.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {} } as NodeJS.Module;

test('Work and Report freeze verified SQL and only publish a proposal after a message and review', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'dory-handoff-'));
    process.env.DB_TYPE = 'pglite';
    process.env.PGLITE_DB_PATH = join(directory, 'db');
    process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = join(directory, 'artifacts');
    const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
    try {
        const { getClient } = await import('@dory/database/postgres/client');
        const { getDBService } = await import('@dory/database');
        const schema = await import('@dory/database/postgres/schemas');
        const { editTabId, originalForEdit, getSqlHandoff, prepareSqlHandoff, verifySqlHandoffEvidence } = await import('@/lib/server/sql-handoff');
        const { isSqlMemoryCorrection } = await import('@/lib/server/knowledge-memory/sql-correction');
        const { resolveOrganizationAccess } = await import('@/lib/server/authz');
        const { createReportUpdateActions } = await import('@/lib/actions/server/domains/report/updates');
        const { executeSqlActionStream } = await import('@/lib/actions/server/domains/query/execute-operation');
        const { destroyDriverPool } = await import('@dory/drivers/core');
        const { extractKnowledgeProposals } = await import('@/lib/server/knowledge-proposal');
        const { sqlHandoffActions } = await import('@/lib/actions/server/domains/work/sql-handoff');
        const { knowledgeProposalActions } = await import('@/lib/actions/server/domains/knowledge/proposals');
        const { knowledgeHistoryActions } = await import('@/lib/actions/server/domains/knowledge/history');
        const database = await getClient();
        await migrate(database as unknown as PgliteDatabase, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
        const db = await getDBService();
        const owner = { organizationId: 'org', userId: 'alice' };
        const chatId = 'chat',
            sourceMessageId = 'answer';
        await database.insert(schema.user).values({ id: owner.userId, name: 'Alice', email: 'alice@example.test' });
        await database.insert(schema.organizations).values({ id: owner.organizationId, ownerUserId: owner.userId, name: 'Team' });
        await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
        const file = join(directory, 'pull-requests.sqlite');
        const sqlite = new Database(file);
        sqlite.exec("CREATE TABLE prs(author text); INSERT INTO prs VALUES ('one'), ('one'), ('two')");
        sqlite.exec('CREATE VIEW authors AS SELECT author FROM prs');
        const beforeSql = 'select count(*) as n from prs';
        const originalRows = sqlite.prepare(beforeSql).all();
        sqlite.close();
        const {
            connection: { id: connectionId },
        } = await db.connections.create(owner.userId, owner.organizationId, {
            connection: { organizationId: owner.organizationId, type: 'sqlite', engine: 'sqlite', name: 'Source', host: null, port: null, path: file, database: 'main' },
            identities: [],
        });
        t.after(() => destroyDriverPool(connectionId));
        const access = await resolveOrganizationAccess(owner.organizationId, owner.userId);
        assert.ok(access);
        const ctx = { ...owner, actor: { type: 'user' }, access, services: { db }, locale: 'en' };
        const actions = [
            ...createReportUpdateActions(async () => assert.fail('handoff cannot update the report')),
            ...sqlHandoffActions,
            ...knowledgeProposalActions,
            ...knowledgeHistoryActions,
        ];
        async function action<T>(id: string, input: unknown, actor = ctx): Promise<T> {
            const entry = actions.find(a => a.id === id)!;
            const output = await entry.handler(actor as never, entry.inputSchema.parse(input) as never);
            return entry.outputSchema.parse(output) as T;
        }
        const { id: knowledgeModelId } = await db.knowledge.createModel({ ...owner, name: 'GitHub metrics', connectionIds: [connectionId] });
        const scope = { connectionIds: [connectionId], knowledgeMode: 'manual' as const, knowledgeModelIds: [knowledgeModelId] };
        await db.chat.createGlobalSession({ ...owner, id: chatId, title: 'Pull requests', metadata: { analysisScope: scope } });
        const { workId } = await db.works.create({ ...owner, connectionId, title: 'PRs', metadata: { source: 'internal_chat', chatId } });
        const run = async (sessionId: string, tabId: string, sql: string, batch = sql, limited = false): Promise<ReportResultPointer> => {
            const [{ resultSetId }] = await db.works.saveSqlSnapshot(workId, {
                session: {
                    sessionId,
                    userId: owner.userId,
                    tabId,
                    connectionId,
                    sqlText: batch,
                    status: 'success',
                    database: 'main',
                    source: sessionId === 'original' ? 'agent' : 'user',
                },
                queryResultSets: [{ sessionId, setIndex: 0, sqlText: sql, title: 'PR authors', rowCount: 1, columns: [{ name: 'n', type: 'Int64' }], limited, status: 'success' }],
                results: [sessionId === 'original' ? originalRows : [{ n: 2 }]],
            });
            return { tabId, sql, connectionId, database: 'main', resultSetId, sessionId, setIndex: 0, rowCount: 1 };
        };
        const original = await run('original', 'prs', beforeSql);
        const sourceArtifactId = 'artifact_' + original.resultSetId;
        await db.works.recordEvent({
            ...owner,
            workId,
            toolName: 'run_sql',
            status: 'success',
            inputSummary: { requestId: 'request' },
            outputSummary: { sessionId: original.sessionId },
        });
        await db.chat.appendMessage({
            ...owner,
            sessionId: chatId,
            message: {
                ...owner,
                id: sourceMessageId,
                sessionId: chatId,
                role: 'assistant',
                parts: [{ type: 'text', text: 'PRs' }],
                metadata: { agentRunId: workId, requestId: 'request' },
            },
        });
        const origin = { chatId, sourceMessageId, workId, sourceArtifactId };
        assert.deepEqual((await originalForEdit(db, owner, origin)).pointer, original);
        await assert.rejects(originalForEdit(db, owner, { ...origin, sourceMessageId: 'another-message' }));
        const revised = 'select count(distinct author) as n from prs';
        const interactive = { ...ctx, actor: { type: 'user', id: owner.userId }, services: { db, req: {} } };
        const correct = (sql: string, partialSelection = false) => action<SqlHandoffRun>('work.runHandoffSql', { ...origin, sql, partialSelection }, interactive);
        assert.equal((await correct(revised, true)).memorySuggestion, null);
        assert.equal((await correct(beforeSql + ' limit 1')).memorySuggestion, null);
        const correction = await correct(revised);
        assert.equal(correction.memorySuggestion?.knowledgeModelId, knowledgeModelId);
        assert.equal(correction.memorySuggestion?.origin, 'sql');
        assert.match(correction.memorySuggestion?.text ?? '', /COUNT\(DISTINCT author\)/);
        const target = { connectionId, database: 'main', schema: null, table: 'prs' };
        assert.deepEqual(correction.memorySuggestion?.target, target);
        assert.deepEqual((await db.knowledge.objects.read({ ...owner, target, knowledgeModelId })).memories, []);
        const repeat = await correct(revised);
        assert.ok(correction.memorySuggestion?.candidateId);
        assert.equal(repeat.memorySuggestion?.candidateId, correction.memorySuggestion.candidateId);
        const learned = await db.knowledge.candidates.list({ ...owner, sourceKeys: ['handoff:answer'] });
        assert.equal(learned.length, 1);
        assert.equal(learned[0].scope, 'model');
        assert.equal(learned[0].id, correction.memorySuggestion.candidateId);
        await t.test('real SQLite catalog preserves view identity before a Work query and when suggesting a SQL correction', async () => {
            const { createTurnMemory } = await import('@/lib/server/knowledge-memory/turn');
            const { detectSqlCorrection, suggestSqlCorrection } = await import('@/lib/server/knowledge-memory/sql-correction');
            const view = { ...target, table: 'authors', objectType: 'view' as const };
            const originalSql = 'select count(*) as n from authors';
            const correctedSql = 'select count(distinct author) as n from authors';
            const detected = await detectSqlCorrection({ connectionId, database: 'main', dialect: 'sqlite' }, originalSql, correctedSql);
            assert.ok(detected);
            const suggestion = await suggestSqlCorrection(db, owner, detected, 'en', scope, [connectionId]);
            assert.deepEqual(suggestion?.target, view);
            await db.knowledge.objects.saveDocument({ ...owner, target: view, knowledgeModelId, contentText: 'Count unique authors', expectedRevision: null });
            const turn = createTurnMemory(
                db,
                {
                    ...owner,
                    includePersonal: true,
                    includeTeam: true,
                    modelIds: [knowledgeModelId],
                    allowedConnectionIds: [connectionId],
                    analysisScope: scope,
                    question: 'How many authors?',
                },
                'en',
            );
            await assert.rejects(turn.inspect(connectionId, true, { sql: originalSql, database: 'main' }), /Review/);
            assert.deepEqual(turn.singleTarget, view);
            assert.match(turn.instruction(), /Count unique authors/);
            await turn.inspect(connectionId, true, { sql: correctedSql, database: 'main' });
        });
        const batch = revised + '; select 1';
        const workRun = await action<SqlHandoffRun>('work.runHandoffSql', { ...origin, sql: batch });
        assert.equal(workRun.results.length, 2);
        const result = workRun.results[0].pointer;
        assert.equal(Number(workRun.results[0].preview[0].n), 2);
        assert.equal((await db.artifacts.get({ ...owner, artifactId: 'artifact_' + result.resultSetId })).createdByActorType, 'user');
        const item = { sourceArtifactId, result, executedSql: batch };
        const input = { source: 'work' as const, chatId, workId, sourceMessageId, items: [item] };
        for (const invalid of [
            { ...item, executedSql: revised },
            { ...item, result: { ...result, sql: 'select 0' } },
            { ...item, result: { ...result, rowCount: 50 } },
            { ...item, result: { ...result, setIndex: 1 } },
            { ...item, result: { ...result, database: 'other' } },
        ]) {
            await assert.rejects(prepareSqlHandoff(db, owner, { ...input, items: [invalid] }));
        }
        await assert.rejects(prepareSqlHandoff(db, owner, { ...input, items: [item, item] }));
        const limited = await run('partial', editTabId(original), revised, batch, true);
        await assert.rejects(prepareSqlHandoff(db, owner, { ...input, items: [{ ...item, result: limited }] }));
        const preview = await prepareSqlHandoff(db, owner, input);
        assert.equal(await isSqlMemoryCorrection(db, owner, preview.evidence), false, 'a selected result from a batch was never prompted');
        assert.equal(
            await isSqlMemoryCorrection(db, owner, {
                ...preview.evidence,
                items: [{ ...preview.evidence.items[0], result: correction.results[0].pointer }],
            }),
            true,
            'do not repeat the personal suggestion in a later knowledge proposal',
        );
        assert.equal(preview.evidence.sourceMessageId, sourceMessageId);
        assert.deepEqual(preview.evidence.items[0].result, result);
        assert.ok(!('rows' in preview.evidence.items[0]));
        await run('later', editTabId(original), 'select 42');
        assert.deepEqual(await getSqlHandoff(db, owner, preview.handoffId, chatId), preview);
        await assert.rejects(getSqlHandoff(db, owner, preview.handoffId, 'another-chat'));
        await assert.rejects(verifySqlHandoffEvidence(db, owner, chatId, preview.evidence, { connectionIds: [] }));
        const document = await db.workDocuments.create({
            ...owner,
            chatId,
            creationKey: 'prs',
            scope,
            title: 'PR report',
            content: {
                sourceWorkId: workId,
                markdown: 'PRs',
                visuals: [],
                knowledge: [],
                evidence: [
                    {
                        artifactId: sourceArtifactId,
                        title: 'PR authors',
                        connectionId,
                        connectionName: 'Source',
                        sourceDatabaseName: original.database,
                        runId: workId,
                        sql: original.sql,
                        rows: [{ n: 3 }],
                        rowCount: 1,
                        columns: ['n'],
                        truncated: false,
                        capturedAt: new Date().toISOString(),
                    },
                ],
            },
        });
        const report = { documentId: document.id, revision: document.revision };
        const tabId = 'report-prs';
        const initial = await action<ReportUpdateContext>('report.updates.get', { ...report, workId });
        assert.deepEqual(initial.bindings[sourceArtifactId], original);
        const editor = revised + '; select 42';
        const save = (content: string) => db.tabState.saveTabState({ workId, tabId, userId: owner.userId, connectionId, state: { tabType: 'sql', content } });
        await save(editor);
        // The original was saved by the Agent. The revised selection runs via the SQL console used by Report.
        const sessionId = 'report-edit';
        const output = await executeSqlActionStream(
            ctx as never,
            { connectionId, workId, tabId, sessionId, sql: revised, database: 'main', source: 'user_sql_console' },
            { onEvent: () => {} },
        );
        assert.equal(output.session.status, 'success', String(output.session.errorMessage));
        const set = output.queryResultSets[0];
        assert.ok(typeof set?.resultSetId === 'string');
        const reportResult: ReportResultPointer = { ...original, tabId, sessionId, resultSetId: set.resultSetId, sql: revised };
        assert.equal(Number((await db.resultSets.readRows({ ...owner, resultSetId: set.resultSetId })).rows[0].n), 2);
        const edit: ReportUpdateItem = {
            id: 'edit',
            tabId,
            sourceTabId: original.tabId,
            title: 'PRs',
            originalSql: original.sql,
            sql: editor,
            executedSql: revised,
            results: [reportResult],
        };
        const options = reportHandoffOptions(edit, initial.bindings);
        assert.equal(options.length, 1);
        assert.equal(reportHandoffOptions({ ...edit, needsReview: true }, { [sourceArtifactId]: original }).length, 0);
        assert.equal(reportHandoffOptions({ ...edit, sql: 'select 1' }, { [sourceArtifactId]: original }).length, 0);
        await action('report.updates.save', { ...report, workId, baseRevision: initial.baseRevision, expectedDraftRevision: initial.draftRevision, items: [edit] });
        await assert.rejects(prepareSqlHandoff(db, owner, { source: 'report', workId: 'unrelated-work', report, items: options }));
        const request = { source: 'report' as const, workId, report, items: options };
        const reportPreview = await action<SqlHandoffPreview>('work.prepareSqlHandoff', request);
        assert.equal(reportPreview.chatId, chatId);
        assert.equal(reportPreview.evidence.sourceMessageId, sourceMessageId);
        assert.equal(reportPreview.evidence.items[0].result.sql, revised);
        await save('select 3');
        await assert.rejects(prepareSqlHandoff(db, owner, request));
        assert.deepEqual(await getSqlHandoff(db, owner, reportPreview.handoffId, chatId), reportPreview);
        assert.equal((await db.chat.listMessages({ ...owner, sessionId: chatId })).length, 1);
        await t.test('the prepared report selection reaches a reviewed, versioned knowledge document with its exact SQL', async () => {
            const handoffId = reportPreview.handoffId;
            const store = db.knowledge.writeback;
            const messageId = 'revision-message';
            const ref = { ...owner, chatId, messageId };
            const explanation = 'Each author counts once over the entire reporting period.';
            await verifySqlHandoffEvidence(db, owner, chatId, reportPreview.evidence, scope);
            await db.chat.appendMessage({
                ...owner,
                sessionId: chatId,
                sqlHandoffId: handoffId,
                sqlHandoffContext: { scope, locale: 'en' },
                message: {
                    ...owner,
                    id: messageId,
                    role: 'user',
                    sessionId: chatId,
                    parts: [{ type: 'text', text: explanation }],
                    metadata: { sqlHandoffId: handoffId },
                },
            });
            assert.equal((await store.getTask(ref))?.status, 'waiting');
            assert.equal(await store.release(ref), true);
            const task = await store.claim();
            assert.ok(task);
            assert.equal(task.handoff.messageId, messageId);
            assert.deepEqual(task.handoff.evidence.report, report);
            const proposals = await extractKnowledgeProposals({
                evidence: task.handoff.evidence,
                explanation,
                locale: 'en',
                question: '',
                candidates: [],
                generate: async (_, prompt) => {
                    const { changes } = JSON.parse(prompt);
                    assert.equal(changes[0].before, original.sql);
                    assert.equal(changes[0].after, revised);
                    return JSON.stringify({
                        kind: 'suggest',
                        suggestions: [
                            {
                                kind: 'metric',
                                itemIndex: 0,
                                title: 'PR authors',
                                definition: explanation,
                                basis: 'Author count replaces raw PR count.',
                                conditions: 'Over one reporting period',
                                exceptions: '',
                                fields: ['author'],
                                inferred: false,
                            },
                        ],
                    });
                },
            });
            assert.equal(await store.complete({ ...task, proposals }), true);
            const response = await action<ProposalResponse>('knowledge.getProposal', { chatId, messageId, handoffId });
            assert.equal(response.status, 'ready');
            const [proposal] = response.proposals;
            assert.deepEqual(
                proposal.targets.map(t => t.id),
                [knowledgeModelId],
            );
            assert.equal(proposal.canIncludeSql, true);
            const review = { id: proposal.id, knowledgeModelId, fileName: 'PR authors.md', contentText: proposal.payload.definition, includeSql: true };
            const compare = await action<ProposalPreview>('knowledge.previewProposal', review);
            assert.equal(compare.sql, revised);
            assert.equal(compare.expectedRevision, null);
            const receipt = await action<ProposalReceipt>('knowledge.confirmProposal', { ...review, token: compare.token, expectedRevision: null, requestId: 'confirm-pr' });
            assert.equal(receipt.revision, 1);
            const version = await action<{ contentText: string; origin: string; sqlExample: { sql: string; connectionId: string } }>('knowledge.getVersion', receipt);
            assert.equal(version.origin, 'proposal');
            assert.equal(version.contentText, explanation);
            assert.equal(version.sqlExample.sql, revised);
            assert.equal(version.sqlExample.connectionId, connectionId);
            assert.equal((await db.workDocuments.get({ ...owner, documentId: document.id })).revision, report.revision);
        });

        await t.test('history restores only the selected statements without a reply, live rows, write access or proposal', async () => {
            const read = (messageIds: string[], actor = ctx) => action<SqlHandoffHistoryEntry[]>('work.listSqlHandoffHistory', { chatId, messageIds }, actor);
            const unavailable = (messageId: string) => ({ messageId, available: false });
            const send = (messageId: string, handoffId: string) =>
                db.chat.appendMessage({
                    ...owner,
                    sessionId: chatId,
                    sqlHandoffId: handoffId,
                    message: { ...owner, id: messageId, role: 'user', sessionId: chatId, parts: [{ type: 'text', text: 'Correction' }], metadata: { sqlHandoffId: handoffId } },
                });
            const correction = async (indices: number[]) =>
                prepareSqlHandoff(db, owner, {
                    ...input,
                    items: indices.map(index => ({ ...item, result: workRun.results[index].pointer })),
                });
            const second = await correction([1]);
            const both = await correction([1, 0]);
            const messages = ['second-only', 'revision-message', 'both', sourceMessageId, preview.handoffId];
            assert.deepEqual(await read(['second-only', preview.handoffId]), ['second-only', preview.handoffId].map(unavailable));
            await send('second-only', second.handoffId);
            await send('second-only', second.handoffId);
            await send('both', both.handoffId);
            const before = await database.select().from(schema.knowledgeProposalTasks);
            const permission = (resource: 'report' | 'sql' | 'connection' | 'work' | 'artifact', read: boolean) => ({
                ...ctx,
                access: { ...ctx.access, permissions: { ...ctx.access.permissions, [resource]: { ...ctx.access.permissions[resource], read, write: false } } },
            });
            const history = await read(messages, permission('work', true));
            const [one, fromReport, many] = history;
            assert.ok(one.available && many.available && fromReport.available);
            assert.equal(one.handoffId, second.handoffId);
            assert.equal(one.source, 'work');
            assert.deepEqual(one.items, [
                {
                    title: second.evidence.items[0].title,
                    sourceArtifactId,
                    artifactId: second.evidence.items[0].artifactId,
                    resultSetId: workRun.results[1].pointer.resultSetId,
                    setIndex: 1,
                    originalSql: original.sql,
                    revisedSql: workRun.results[1].pointer.sql,
                    rowCount: 1,
                    resultAvailable: true,
                },
            ]);
            assert.equal(fromReport.source, 'report');
            assert.equal(fromReport.items[0].originalSql, original.sql);
            assert.equal(fromReport.items[0].revisedSql, revised);
            assert.equal(fromReport.items[0].resultAvailable, true);
            assert.deepEqual(
                many.items.map(i => i.revisedSql),
                [workRun.results[1].pointer.sql, result.sql],
            );
            assert.deepEqual(history.slice(3), messages.slice(3).map(unavailable));
            assert.deepEqual(await read(['second-only', 'second-only']), [one]);
            assert.deepEqual(await read(messages.slice(0, 2), permission('report', false)), [one, unavailable('revision-message')]);
            for (const grant of ['sql', 'connection', 'work', 'artifact'] as const) {
                assert.deepEqual(await read(messages, permission(grant, false)), messages.map(unavailable));
            }
            const restricted = { ...ctx, actor: { ...ctx.actor, metadata: { allowedConnectionIds: ['other'] } } };
            assert.deepEqual(await read(messages, restricted), messages.map(unavailable));
            assert.deepEqual(await read(messages, { ...ctx, access: { ...ctx.access, sourceScope: { read: [], write: [] } } }), messages.map(unavailable));
            assert.deepEqual(await read(messages, { ...ctx, access: { ...ctx.access, sourceScope: { read: [connectionId], write: [] } } }), history);
            assert.deepEqual(await read(messages, { ...ctx, userId: 'other' }), messages.map(unavailable));
            assert.deepEqual(await read(messages, { ...ctx, organizationId: 'other-org' }), messages.map(unavailable));
            await assert.rejects(read(Array(51).fill('second-only')));
            await database.update(schema.connections).set({ deletedAt: new Date() }).where(eq(schema.connections.id, connectionId));
            assert.deepEqual(await read(messages), messages.map(unavailable));
            await database.update(schema.connections).set({ deletedAt: null }).where(eq(schema.connections.id, connectionId));
            await database.update(schema.works).set({ archivedAt: new Date() }).where(eq(schema.works.workId, workId));
            assert.deepEqual(await read(messages), messages.map(unavailable));
            await database.update(schema.works).set({ archivedAt: null }).where(eq(schema.works.workId, workId));
            await database.update(schema.resultSets).set({ sourceDatabaseName: 'other' }).where(eq(schema.resultSets.id, one.items[0].resultSetId));
            assert.deepEqual(await read(['second-only', 'revision-message']), [unavailable('second-only'), fromReport]);
            await database.update(schema.resultSets).set({ sourceDatabaseName: 'main' }).where(eq(schema.resultSets.id, one.items[0].resultSetId));
            await database.update(schema.sqlHandoffs).set({ createdAt: sql`now()-interval '2 days'`, expiresAt: sql`now()-interval '1 day'` });
            await database.delete(schema.artifacts).where(eq(schema.artifacts.id, one.items[0].artifactId));
            await database.delete(schema.resultSets).where(eq(schema.resultSets.id, one.items[0].resultSetId));
            const [expired] = await read(['second-only']);
            assert.deepEqual(expired, { ...one, items: [{ ...one.items[0], resultAvailable: false }] });
            await assert.rejects(getSqlHandoff(db, owner, second.handoffId, chatId));
            await database.update(schema.workDocuments).set({ archivedAt: new Date() }).where(eq(schema.workDocuments.id, document.id));
            assert.deepEqual(await read(['revision-message']), [unavailable('revision-message')]);
            await database
                .update(schema.chatSessions)
                .set({ metadata: { analysisScope: { ...scope, databasesByConnection: { [connectionId]: ['another'] } } } })
                .where(eq(schema.chatSessions.id, chatId));
            assert.deepEqual(await read(messages), messages.map(unavailable));
            assert.deepEqual(await database.select().from(schema.knowledgeProposalTasks), before);
            assert.equal((await db.chat.listMessages({ ...owner, sessionId: chatId })).length, 4);
        });

        await t.test('project history follows the current database grants without opening the connection', async () => {
            const projectInput = {
                ...owner,
                name: 'GitHub',
                instructions: '',
                connectionIds: [connectionId],
                knowledgeModelIds: [],
                databasesByConnection: { [connectionId]: ['main'] },
            };
            const project = await db.workProjects.create(projectInput);
            await database
                .update(schema.chatSessions)
                .set({ projectId: project.id, metadata: { analysisScope: { connectionIds: [connectionId] } } })
                .where(eq(schema.chatSessions.id, chatId));
            const { id } = await db.knowledge.writeback.createHandoff({
                ...owner,
                projectId: project.id,
                chatId,
                evidence: preview.evidence,
                expiresAt: new Date(Date.now() + 60000),
            });
            const messageId = 'project-revision';
            await db.chat.appendMessage({
                ...owner,
                sessionId: chatId,
                sqlHandoffId: id,
                message: { ...owner, id: messageId, role: 'user', sessionId: chatId, parts: [{ type: 'text', text: 'Project review' }], metadata: { sqlHandoffId: id } },
            });
            const history = () => action<SqlHandoffHistoryEntry[]>('work.listSqlHandoffHistory', { chatId, messageIds: [messageId] });
            await destroyDriverPool(connectionId);
            await rm(file);
            const [saved] = await history();
            assert.ok(saved.available && saved.items[0].revisedSql === result.sql);
            await db.workProjects.update({ ...projectInput, projectId: project.id, revision: project.revision, databasesByConnection: { [connectionId]: ['unrelated'] } });
            assert.deepEqual(await history(), [{ messageId, available: false }]);
        });
    } finally {
        await resetPgliteClient();
        await rm(directory, { recursive: true, force: true });
    }
});

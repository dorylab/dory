import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ToolExecutionOptions } from 'ai';
import { eq } from 'drizzle-orm';
import type { PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const directory = await mkdtemp(join(tmpdir(), 'dory-work-service-'));
process.env.DB_TYPE = 'pglite';
process.env.PGLITE_DB_PATH = join(directory, 'db');
process.env.DORY_ARTIFACTS_FILESYSTEM_DIR = join(directory, 'artifacts');
const { getClient } = await import('@dory/database/postgres/client');
const { resetPgliteClient } = await import('@dory/database/postgres/client/pglite');
const { getDBService } = await import('@dory/database');
const schema = await import('@dory/database/postgres/schemas');
const { resolveChatContext } = await import('@/lib/server/chat-context');
const { saveWorkDraft } = await import('@/lib/server/work-documents');
const { getAgentExecutionTools } = await import('@/lib/server/agent-execution');
const { resolveOrganizationAccess } = await import('@/lib/server/authz');
const { createWorkDocumentTools } = await import('@/lib/server/work-document-tools');
const call: ToolExecutionOptions<Record<string, unknown>> = { toolCallId: 'report-test', messages: [], context: {} };

test('report tools preserve human edits, validate and retain evidence, reject incomplete refreshes and stale turns', async t => {
    try {
        const database = await getClient();
        await migrate(database as unknown as PgliteDatabase, { migrationsFolder: new URL('../../../../packages/database/src/pglite/migrations', import.meta.url).pathname });
        const db = await getDBService();
        const owner = { organizationId: 'reports-org', userId: 'reports-user' };
        await database.insert(schema.user).values({ id: owner.userId, name: 'Report user', email: 'reports@example.test' });
        await database.insert(schema.organizations).values({ id: owner.organizationId, name: 'Reports', ownerUserId: owner.userId });
        await database.insert(schema.organizationMembers).values({ ...owner, role: 'owner', status: 'active' });
        await t.test('auto scope permits zero sources while manual scope and knowledge remain explicit', async () => {
            const { validateAnalysisScope } = await import('@/lib/server/work-documents');
            const scope = await validateAnalysisScope(db, owner, { connectionIds: [], connectionMode: 'auto', knowledgeMode: 'auto' });
            assert.deepEqual(scope.connectionIds, []);
            assert.equal(scope.connectionMode, 'auto');
            assert.equal(scope.knowledgeMode, 'auto');
            await assert.rejects(validateAnalysisScope(db, owner, { connectionIds: [], connectionMode: 'manual' }));
            await assert.rejects(validateAnalysisScope(db, owner, { connectionIds: ['unavailable'], connectionMode: 'manual' }), /unavailable/);
            assert.equal((await validateAnalysisScope(db, owner, { connectionIds: [], knowledgeMode: 'none' })).knowledgeMode, 'none');
            await assert.rejects(validateAnalysisScope(db, owner, { connectionIds: [], knowledgeMode: 'manual' }), /Select a knowledge/i);
            await assert.rejects(validateAnalysisScope(db, { ...owner, userId: 'outsider' }, { connectionIds: [], connectionMode: 'auto' }), /denied/);
        });
        await t.test('a Work query and Report preserve only the definition actually applied, even after a new version is saved', async () => {
            const { createChatAnalysis } = await import('@/lib/server/chat-analysis');
            const { resolveSemanticModelContext } = await import('@/lib/server/semantic-model-context');
            const { destroyDriverPool } = await import('@dory/drivers/core');
            const { ensureConnectionPoolForUser } = await import('@/lib/connection/utils');
            const connectionId = 'authors';
            const path = join(directory, 'authors.sqlite');
            await writeFile(path, '');
            await database.insert(schema.connections).values({ id: connectionId, organizationId: owner.organizationId, type: 'sqlite', engine: 'sqlite', name: 'Authors', path });
            const base = await db.knowledge.createModel({ organizationId: owner.organizationId, name: 'Repository metrics', connectionIds: [connectionId] });
            const modelScope = { organizationId: owner.organizationId, knowledgeModelId: base.id };
            const source = await db.knowledge.createKnowledgeSource({
                ...modelScope,
                fileName: 'PR authors.md',
                contentText: 'Count distinct author_id across the entire interval.',
                connectionId,
                createdBy: owner.userId,
            });
            const analysisScope = { connectionIds: [connectionId], knowledgeMode: 'manual' as const, knowledgeModelId: base.id };
            const { reviewSources, firstReadRef } = await resolveSemanticModelContext(db, {
                organizationId: owner.organizationId,
                scope: analysisScope,
                question: 'How many PR authors?',
                review: true,
            });
            assert.equal(reviewSources?.length, 1, 'the default RULES.md has no business definition');
            assert.ok(firstReadRef && firstReadRef.endsWith(source.id));
            const { entry } = await ensureConnectionPoolForUser(owner.userId, owner.organizationId, connectionId);
            try {
                const chatId = 'authors-work';
                const requestId = 'authors-turn';
                await db.chat.createGlobalSession({ ...owner, id: chatId, connectionId: null });
                const work = await db.works.startChatTurn({
                    ...owner,
                    requestId,
                    externalSessionId: 'chat:' + chatId,
                    metadata: { source: 'internal_chat', chatId, analysisScope, progressCheckpoints: true },
                });
                const analysis = createChatAnalysis({
                    progressCheckpoints: true,
                    db,
                    ...owner,
                    requestId,
                    chatId,
                    connectionId: null,
                    analysisScope,
                    locale: 'en',
                    requestOrigin: 'https://dory.test',
                    signal: new AbortController().signal,
                    resolveWork: async () => work,
                });
                const read = await analysis.readInitialKnowledge(firstReadRef);
                assert.equal(read.state, 'output-available');
                const sql = 'SELECT COUNT(DISTINCT author_id) AS authors FROM (SELECT 101 AS author_id UNION ALL SELECT 101 UNION ALL SELECT 202)';
                const runWithoutClaim = (toolCallId: string, decision: Record<string, unknown> = {}) =>
                    analysis.tools.sqlRunner!.execute!({ sql, connectionId, database: 'main', ...decision }, { ...call, toolCallId });
                const unrelated = (await runWithoutClaim('unrelated', { usedKnowledgeRefs: [], knowledgeNotUsedReason: 'Exploring the schema' })) as {
                    sessionId?: string;
                    appliedKnowledge?: unknown[];
                };
                assert.ok(unrelated.sessionId);
                assert.equal(unrelated.appliedKnowledge?.length ?? 0, 0);
                const prompt = (await runWithoutClaim('authors-omitted', { usedKnowledgeRefs: [] })) as { code?: string; candidates?: unknown[] };
                assert.equal(prompt.code, 'KNOWLEDGE_USAGE_REQUIRED');
                assert.deepEqual(prompt.candidates, [{ ref: firstReadRef, sourceVersion: 1 }]);
                assert.equal(
                    (await db.works.listEvents({ ...owner, workId: work.workId })).filter(row => row.toolName === 'dory_run_readonly_sql' && row.status === 'success').length,
                    1,
                );
                const omitted = (await runWithoutClaim('authors-omitted-again')) as { code?: string; sessionId?: string };
                assert.equal(omitted.code, 'KNOWLEDGE_USAGE_REQUIRED');
                assert.equal(omitted.sessionId, undefined);
                analysis.prepareRetry('authors-omitted');
                const retry = (await runWithoutClaim('authors-omitted-retry', { usedKnowledgeRefs: [], knowledgeNotUsedReason: 'Only testing the connection.' })) as {
                    sessionId?: string;
                    appliedKnowledge?: unknown[];
                };
                assert.ok(retry.sessionId, JSON.stringify(retry));
                assert.equal(retry.appliedKnowledge?.length ?? 0, 0);
                analysis.prepareRetry();
                const output = (await analysis.tools.sqlRunner!.execute!(
                    {
                        sql,
                        connectionId,
                        database: 'main',
                        usedKnowledgeRefs: [{ ref: firstReadRef, sourceVersion: 1, reason: 'Count each author only once' }],
                    },
                    { ...call, toolCallId: 'authors-query' },
                )) as { result: unknown[]; artifacts: Array<{ artifactId: string; resultSetId: string }>; appliedKnowledge: Array<{ sourceVersion: number; resultSetId: string }> };
                assert.equal(output.appliedKnowledge?.[0]?.sourceVersion, 1, JSON.stringify(output));
                const artifact = output.artifacts[0]!;
                assert.equal(output.appliedKnowledge[0]!.resultSetId, artifact.resultSetId);
                await db.knowledge.updateKnowledgeSource({ ...modelScope, id: source.id, contentText: 'Use a weekly breakdown.', expectedRevision: 1, updatedBy: owner.userId });
                const doc = await db.workDocuments.create({
                    ...owner,
                    chatId,
                    creationKey: 'authors-report',
                    scope: analysisScope,
                    title: 'Authors',
                    content: { markdown: '', visuals: [], evidence: [], knowledge: [] },
                });
                const saved = await saveWorkDraft(db, {
                    ...owner,
                    documentId: doc.id,
                    expectedRevision: doc.revision,
                    draft: { title: 'Authors', markdown: '[Source](dory://evidence/' + artifact.artifactId + ')', visuals: [], status: 'ready' },
                    source: 'user',
                    scope: analysisScope,
                });
                assert.equal(saved.content.evidence[0]?.appliedKnowledge?.[0]?.sourceVersion, 1);
                assert.deepEqual(
                    saved.content.knowledge.map(row => row.ref),
                    [firstReadRef],
                );
                await db.workDocuments.archive({ ...owner, documentId: doc.id, archived: true });
            } finally {
                await destroyDriverPool(entry.config.id);
            }
        });
        await t.test('results and reports require a same-project reference even when both projects use the same database', async () => {
            const { loadProjectHistory } = await import('@/lib/server/work-project-context');
            const access = await resolveOrganizationAccess(owner.organizationId, owner.userId);
            assert.ok(access);
            const draft = { ...owner, instructions: '', connectionIds: ['reference-source'], databasesByConnection: {}, knowledgeModelIds: [] };
            const a = await db.workProjects.create({ ...draft, name: 'First' });
            const b = await db.workProjects.create({ ...draft, name: 'Second' });
            const source = await db.chat.createGlobalSession({ ...owner, projectId: a.id });
            const target = await db.chat.createGlobalSession({ ...owner, projectId: a.id });
            const scope = {
                connectionMode: 'manual' as const,
                connectionIds: draft.connectionIds,
                knowledgeMode: 'none' as const,
                projectId: a.id,
                projectContextId: 'reference-context',
            };
            const report = await db.workDocuments.create({
                ...owner,
                chatId: source.id,
                scope,
                creationKey: 'project-report',
                title: 'Sales',
                content: { markdown: 'Project total', visuals: [], evidence: [], knowledge: [] },
            });
            const run = await db.works.startChatTurn({
                ...owner,
                requestId: 'project-results',
                externalSessionId: 'chat:' + source.id,
                metadata: { source: 'internal_chat', chatId: source.id, analysisScope: scope },
            });
            const work = { ...owner, workId: run.workId };
            await db.resultSets.persistQueryResultSet({
                ...work,
                connectionId: 'reference-source',
                sessionId: 'project-query',
                sessionSqlText: 'SELECT 34',
                resultSet: { sessionId: 'project-query', setIndex: 0, sqlText: 'SELECT 34', status: 'success' },
                rows: [{ total: 34 }],
            });
            const [result] = await db.artifacts.listByWork(work);
            await db.works.finishChatTurn({ ...work, requestId: 'project-results', outcome: 'completed' });
            const references = [
                { kind: 'report', id: report.id, title: 'Report' },
                { kind: 'artifact', id: result.id, title: 'Result' },
            ];
            const resolved = await resolveChatContext(db, owner, { references }, scope, target.id);
            const candidates = await db.chat.listWorkSources(owner, { projectId: a.id });
            assert.deepEqual(
                candidates.reports.map(item => item.id),
                [report.id],
            );
            assert.deepEqual(
                candidates.artifacts.map(item => item.id),
                [result.id],
            );
            assert.deepEqual(resolved.projectReferenceSessions, [source.id]);
            assert.match(resolved.instruction, /Project total/);
            assert.match(resolved.instruction, /34/);
            assert.doesNotMatch(resolved.instruction, /reference-context/);
            const requestId = 'read-evidence';
            const reader = await db.works.startChatTurn({
                ...owner,
                requestId,
                externalSessionId: 'chat:' + target.id,
                metadata: { source: 'internal_chat', chatId: target.id, analysisScope: scope },
            });
            const reading = { ...owner, workId: reader.workId, requestId };
            await assert.rejects(db.works.inspectChatEvidence({ ...reading, artifactId: result.id }), /Reference this result/);
            await db.works.finishChatTurn({ ...reading, outcome: 'completed' });
            await db.chat.appendMessage({
                ...owner,
                sessionId: target.id,
                message: {
                    ...owner,
                    sessionId: target.id,
                    id: 'reference-message',
                    role: 'user',
                    connectionId: null,
                    createdAt: new Date(),
                    parts: [{ type: 'text', text: 'Compare' }],
                    metadata: { projectScope: scope, projectContextId: scope.projectContextId, projectReferenceSessions: resolved.projectReferenceSessions },
                },
            });
            const history = () => loadProjectHistory(db, owner, scope, 'new-context', target.id, access);
            assert.equal((await history()).messages.length, 1);
            await db.workProjects.move({ ...owner, sessionId: source.id, projectId: b.id });
            const afterMove = await db.chat.listWorkSources(owner, { projectId: a.id });
            assert.deepEqual([...afterMove.reports, ...afterMove.artifacts], []);
            for (const reference of references) {
                await assert.rejects(resolveChatContext(db, owner, { references: [reference] }, scope, target.id), /outside this project/);
            }
            assert.deepEqual(await history(), { messages: [], contextId: 'new-context', reset: true });
            await db.workDocuments.archive({ ...owner, documentId: report.id, archived: true });
        });
        await t.test('a failed run can generate one report from its saved count and retry without replacing human edits', async () => {
            const { getRunReportStatus } = await import('@/lib/server/run-report-generation');
            const source = await db.works.startChatTurn({ ...owner, requestId: 'count-users', externalSessionId: 'users', title: 'User count' });
            const target = { ...owner, workId: source.workId };
            await db.works.finishChatTurn({ ...target, requestId: 'count-users', outcome: 'failed' });
            const attempt = { status: 'running' as const, requestId: 'promote', expiresAt: Date.now() + 60000 };
            assert.deepEqual(await getRunReportStatus(db, target), { status: 'idle' });
            const claim = () => db.works.replaceReportGeneration({ ...target, previous: null, next: attempt });
            assert.deepEqual((await Promise.all([claim(), claim()])).sort(), [false, true]);
            assert.equal(await db.works.replaceReportGeneration({ ...target, userId: 'stranger', previous: attempt, next: attempt }), false);
            assert.deepEqual(await getRunReportStatus(db, target), { status: 'running' });
            const failed = { status: 'failed' as const, requestId: 'promote', error: 'Temporary failure' };
            assert.ok(await db.works.replaceReportGeneration({ ...target, previous: attempt, next: failed }));
            assert.deepEqual(await getRunReportStatus(db, target), { status: 'failed', error: failed.error });
            const retry = { ...attempt, requestId: 'retry' };
            assert.ok(await db.works.replaceReportGeneration({ ...target, previous: failed, next: retry }));
            assert.equal(await db.works.replaceReportGeneration({ ...target, previous: attempt, next: failed }), false);

            const sql = 'SELECT COUNT(*) AS user_count FROM users';
            await db.resultSets.persistQueryResultSet({
                ...target,
                connectionId: 'users',
                sessionId: 'count-result',
                sessionSqlText: sql,
                resultSet: { sessionId: 'count-result', setIndex: 0, sqlText: sql, status: 'success' },
                rows: [{ user_count: 103 }],
            });
            const [artifact] = await db.artifacts.listByWork(target);
            const scope = { connectionIds: ['users'] };
            const document = await db.workDocuments.create({
                ...owner,
                title: 'Users',
                creationKey: `promote:${source.workId}`,
                scope,
                content: { markdown: 'Human introduction.', visuals: [], evidence: [], knowledge: [], sourceWorkId: source.workId },
            });
            const run = await db.works.startChatTurn({
                ...owner,
                externalSessionId: `report:${document.id}`,
                requestId: retry.requestId,
                metadata: { reportTarget: { documentId: document.id, sourceRunId: source.workId }, analysisScope: scope },
            });
            const reports = createWorkDocumentTools({
                ...owner,
                db,
                requestId: retry.requestId,
                chatId: 'users',
                documentId: document.id,
                requireUpdate: true,
                creationKey: `promote:${source.workId}`,
                runId: async () => run.workId,
                scope,
            });
            const update = (appendText: string) =>
                reports.tools.updateWorkReport.execute!(
                    {
                        documentId: document.id,
                        expectedRevision: document.revision,
                        patch: { edits: [], appendText, status: 'ready' },
                    },
                    call,
                ) as Promise<unknown>;
            await assert.rejects(update('There are 103 users.'), /Cite a saved result/);
            await update(`There are 103 users. [Source](dory://evidence/${artifact.id})`);
            await reports.assertReady();
            const saved = await db.workDocuments.completedAgent({ ...owner, documentId: document.id, requestId: retry.requestId });
            assert.ok(saved && saved.status === 'ready');
            assert.match(saved.content.markdown, /Human introduction\.[\s\S]*103 users/);
            assert.equal(Number(saved.content.evidence[0].rows[0].user_count), 103);
            assert.equal(saved.content.sourceWorkId, source.workId);
            assert.equal((await db.works.getById(target))?.status, 'error');
            assert.deepEqual(await db.works.listFindings(target), []);
            assert.ok(await db.works.replaceReportGeneration({ ...target, previous: retry, next: { status: 'ready', documentId: document.id, requestId: retry.requestId } }));
            assert.deepEqual(await getRunReportStatus(db, target), { status: 'ready', documentId: document.id });
            await db.workDocuments.archive({ ...owner, documentId: document.id, archived: true });
        });
        await t.test('stored attachments retain full text, enforce conversation ownership and work in SDK and MCP tools', async () => {
            const { getDoryArtifactStore } = await import('@dory/artifacts');
            const { prepareStoredAttachments, bindChatAttachments, readChatAttachment } = await import('@/lib/server/chat-attachments');
            const { createChatAnalysis } = await import('@/lib/server/chat-analysis');
            const session = await db.chat.createGlobalSession({ ...owner, id: 'files-chat', connectionId: null });
            const content = '中文内容'.repeat(100000) + '\nUNIQUE_TAIL_42';
            const manifest = await getDoryArtifactStore().chatAttachments.put(owner, {
                filename: 'folder/large.csv',
                mediaType: 'text/csv',
                chatId: null,
                bytes: Buffer.from(content),
            });
            const file = { type: 'file' as const, filename: 'forged.txt', mediaType: 'text/plain', url: `/api/chat/attachments/${manifest.id}` };
            const messages = [{ id: 'file-message', role: 'user' as const, parts: [file] }];
            const prepared = await prepareStoredAttachments(owner, session.id, messages, false);
            assert.equal((prepared.canonical[0].parts[0] as typeof file).filename, 'folder/large.csv');
            assert.match(JSON.stringify(prepared.model), /previewOnly.*true/);
            assert.doesNotMatch(JSON.stringify(prepared.model), /UNIQUE_TAIL_42/);
            await bindChatAttachments(owner, session.id, prepared.canonical);
            await db.chat.appendMessage({
                ...owner,
                sessionId: session.id,
                message: { ...owner, id: 'file-message', sessionId: session.id, role: 'user', parts: prepared.canonical[0].parts.filter(part => part.type === 'file') },
            });
            const tail = await readChatAttachment(db, owner, session.id, { attachmentId: manifest.id, offset: content.indexOf('UNIQUE_TAIL_42') });
            assert.equal('content' in tail && tail.content, 'UNIQUE_TAIL_42');
            const search = await readChatAttachment(db, owner, session.id, { attachmentId: manifest.id, query: 'UNIQUE_TAIL_42' });
            assert.equal('matches' in search && search.matches?.length, 1);
            await assert.rejects(prepareStoredAttachments(owner, 'other-chat', messages, false), /unavailable/);
            await assert.rejects(prepareStoredAttachments({ ...owner, userId: 'other' }, session.id, messages, false), /unavailable/);
            await assert.rejects(readChatAttachment(db, owner, session.id, { attachmentId: crypto.randomUUID() }), /unavailable/);
            const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZAAAAABJRU5ErkJggg==', 'base64');
            const image = await getDoryArtifactStore().chatAttachments.put(owner, { filename: 'chart.png', mediaType: 'image/png', chatId: null, bytes: imageBytes });
            const imageMessages = [
                {
                    id: 'image-message',
                    role: 'user' as const,
                    parts: [{ type: 'file' as const, filename: image.filename, mediaType: image.mediaType, url: `/api/chat/attachments/${image.id}` }],
                },
            ];
            await assert.rejects(prepareStoredAttachments(owner, session.id, imageMessages, false), /imagesUnsupported/);
            const vision = await prepareStoredAttachments(owner, session.id, imageMessages, true);
            assert.equal((vision.model[0].parts[0] as typeof file).url, `data:image/png;base64,${imageBytes.toString('base64')}`);
            assert.equal(await getDoryArtifactStore().chatAttachments.discardDraft(owner, manifest.id), false);
            assert.equal(await getDoryArtifactStore().chatAttachments.discardDraft(owner, image.id), true);
            const work = await db.works.startChatTurn({
                ...owner,
                requestId: 'files-turn',
                externalSessionId: 'chat:files-chat',
                metadata: { source: 'internal_chat', chatId: session.id, analysisScope: { connectionIds: [], connectionMode: 'auto' } },
            });
            const ctx = {
                organizationId: owner.organizationId,
                userId: owner.userId,
                access: (await resolveOrganizationAccess(owner.organizationId, owner.userId))!,
                currentConnectionId: null,
                locale: 'en' as const,
                runtime: 'desktop' as const,
                actor: { type: 'agent' as const, id: owner.userId, scopes: ['assets:read'] },
                requestId: 'files-turn',
                services: { db, agentTurn: { workId: work.workId, requestId: 'files-turn', responseMessageId: 'file-response' } },
            };
            const mcp = getAgentExecutionTools().find(tool => tool.name === 'dory_search_attachment')!;
            const result = await mcp.execute(ctx, { workId: work.workId, requestId: 'files-turn', attachmentId: manifest.id, query: 'UNIQUE_TAIL_42' });
            assert.match(JSON.stringify(result), /UNIQUE_TAIL_42/);
            const analysis = createChatAnalysis({
                db,
                ...owner,
                chatId: session.id,
                requestId: 'files-turn',
                connectionId: null,
                analysisScope: { connectionIds: [], connectionMode: 'auto' },
                locale: 'en',
                requestOrigin: 'http://localhost',
                signal: new AbortController().signal,
                resolveWork: async () => work,
            });
            const sdk = await analysis.tools.readAttachment.execute!(
                { attachmentId: manifest.id, offset: content.indexOf('UNIQUE_TAIL_42') },
                { ...call, toolCallId: 'file-read' },
            );
            assert.match(JSON.stringify(sdk), /UNIQUE_TAIL_42/);
        });
        await t.test('plugin refresh previews a new immutable artifact, requires confirmation and preserves previous chart and report snapshots', async () => {
            const { refreshChatChart, refreshReportComponent } = await import('@/lib/server/result-refresh');
            const { chatChartUpdateAction, chatChartRefreshAction } = await import('@/lib/actions/server/domains/chat');
            const { getOrganizationPermissionMap } = await import('@/lib/auth/organization-ac');
            const { readStoredChart, effectiveChart } = await import('@dory/shared/utils/chat-chart');
            const connectionId = 'app_unlisted',
                sessionId = 'plugin-chat';
            const analysisScope = { connectionIds: [connectionId] };
            await db.chat.createGlobalSession({ ...owner, id: sessionId, metadata: { analysisScope } });
            const { workId } = await db.works.startChatTurn({
                ...owner,
                requestId: 'plugin-request',
                externalSessionId: 'chat:' + sessionId,
                metadata: { chatId: sessionId, source: 'internal_chat', analysisScope },
            });
            const source = { appId: 'test.unknown', driverId: 'future', method: 'aggregate', scope: 'complete' as const, replayable: true };
            async function persist(amount: number, partial = false) {
                const { resultSetId } = await db.resultSets.persistPluginResult({
                    ...owner,
                    workId,
                    connectionId,
                    sessionId: 'plugin-source-' + amount,
                    source: partial ? { ...source, scope: 'partial', replayable: false } : source,
                    encryptedReplay: partial ? undefined : 'private',
                    title: 'Future',
                    columns: [
                        { name: 'region', type: 'TEXT' },
                        { name: 'amount', type: 'DOUBLE' },
                    ],
                    rows: [{ region: 'East', amount }],
                });
                return { artifactId: 'artifact_' + resultSetId, resultSetId };
            }
            const original = await persist(5);
            const artifact = await db.artifacts.get({ ...owner, artifactId: original.artifactId });
            assert.equal(artifact.connectionId, connectionId);
            assert.deepEqual(artifact.resultSet?.pluginSource, source);
            assert.deepEqual((await db.chat.readSession({ ...owner, sessionId }))?.metadata?.analysisScope, analysisScope);
            const changed = await persist(10);
            const incomplete = await persist(15, true);
            const input = { sessionId, messageId: 'msg-plugin', toolCallId: 'chart-plugin', expectedVersion: 0, artifactId: original.artifactId };
            const output = {
                type: 'chart',
                chartType: 'bar',
                dataState: 'ready',
                xKey: 'region',
                yKeys: [{ key: 'amount' }],
                data: [{ region: 'East', amount: 5 }],
                source: { artifactId: original.artifactId, pluginSource: source },
            };
            await db.chat.appendMessage({
                ...owner,
                sessionId,
                message: {
                    ...owner,
                    sessionId,
                    id: input.messageId,
                    role: 'assistant',
                    metadata: { responseStatus: 'completed' },
                    parts: [{ type: 'tool-chartBuilder', toolCallId: input.toolCallId, input: {}, state: 'output-available', output }],
                },
            });
            await db.works.finishChatTurn({ ...owner, workId, requestId: 'plugin-request', outcome: 'completed' });
            const ctx = {
                ...owner,
                actor: { type: 'user' as const, scopes: ['read', 'write'] },
                access: { isMember: true, permissions: getOrganizationPermissionMap('owner'), sourceScope: null },
                services: { db },
            };
            let requests = 0;
            const queries: NonNullable<Parameters<typeof refreshChatChart>[2]> = {
                workPluginSources: async () => [{ id: connectionId, appId: source.appId, name: 'Future', driverId: source.driverId, writable: false, revision: 'test' }],
                rerunPluginResult: async (_ctx, request) => {
                    assert.deepEqual(request, { artifactId: original.artifactId, chatId: sessionId, connectionIds: [connectionId] });
                    requests++;
                    return changed;
                },
            };
            const current = async () => {
                const message = await db.chat.readChartMessage({ ...owner, ...input });
                assert.deepEqual(readStoredChart(message!.parts[0])?.data, output.data);
                return effectiveChart(readStoredChart(message!.parts[0])!, message!.metadata, input.toolCallId);
            };
            assert.equal(chatChartUpdateAction.inputSchema.safeParse({ ...input, presentation: null, snapshot: output }).success, false);
            assert.equal(chatChartRefreshAction.inputSchema.safeParse({ ...input, rows: output.data }).success, false);
            await assert.rejects(refreshChatChart(ctx, { ...input, artifactId: changed.artifactId }, queries));
            await assert.rejects(refreshChatChart({ ...ctx, actor: { ...ctx.actor, metadata: { allowedConnectionIds: [] } } }, input, queries));
            await assert.rejects(refreshChatChart(ctx, input, { ...queries, rerunPluginResult: async () => incomplete }), /incomplete/);
            assert.equal(requests, 0);
            const preview = await refreshChatChart(ctx, input, queries);
            assert.ok('preview' in preview);
            assert.equal(preview.preview.data[0].amount, 10);
            assert.deepEqual((await current()).data, output.data);
            await assert.rejects(refreshChatChart(ctx, { ...input, confirm: 'invalid' }, queries));
            const apply = { ...input, confirm: preview.confirm };
            await assert.rejects(refreshChatChart(ctx, apply, { ...queries, workPluginSources: async () => [] }));
            assert.deepEqual((await current()).data, output.data);
            const refreshed = await refreshChatChart(ctx, apply, queries);
            assert.ok('entry' in refreshed);
            assert.equal(requests, 1);
            assert.equal((await current()).source?.artifactId, changed.artifactId);
            await assert.rejects(refreshChatChart(ctx, apply, queries));
            await db.chat.updateChartPresentation({ ...owner, ...input, expectedVersion: 1, presentation: null });
            assert.equal((await current()).data[0].amount, 10);

            const doc = await db.workDocuments.create({
                ...owner,
                title: 'Future',
                scope: analysisScope,
                chatId: sessionId,
                creationKey: 'plugin-report',
                content: { markdown: '', visuals: [], evidence: [], knowledge: [] },
            });
            const target = { ...owner, documentId: doc.id };
            const save = (artifactId: string, expectedRevision: number) =>
                saveWorkDraft(db, {
                    ...target,
                    expectedRevision,
                    source: 'user',
                    draft: {
                        title: 'Regional totals',
                        status: 'ready',
                        format: 'restricted-mdx',
                        markdown: '<Chart source="totals" />',
                        visuals: [{ id: 'totals', title: 'Totals', type: 'chart', chart: { type: 'bar', xKey: 'region', yKey: 'amount' }, evidenceId: artifactId }],
                    },
                });
            const first = await save(original.artifactId, doc.revision);
            const component = { documentId: doc.id, componentId: 'totals', artifactId: original.artifactId };
            assert.deepEqual(first.content.evidence[0].pluginSource, source);
            assert.equal(first.content.evidence[0].sql, null);
            await assert.rejects(refreshReportComponent(ctx, { ...component, componentId: 'other' }, queries));
            await assert.rejects(refreshReportComponent(ctx, { ...component, artifactId: changed.artifactId }, queries));
            await assert.rejects(refreshReportComponent(ctx, component, { ...queries, rerunPluginResult: async () => incomplete }), /incomplete/);
            const next = await refreshReportComponent(ctx, component, queries);
            assert.equal((await db.workDocuments.get(target)).revision, first.revision);
            assert.equal(next.rows[0].amount, 10);
            const saved = await save(next.artifactId, first.revision);
            assert.equal(saved.content.evidence[0].rows[0].amount, 10);
            assert.equal((await db.workDocuments.getVersion({ ...target, revision: first.revision })).content.evidence[0].rows[0].amount, 5);
            await assert.rejects(refreshReportComponent(ctx, component, queries));
            await db.workDocuments.archive({ ...owner, documentId: doc.id, archived: true });
            await db.chat.archiveSession({ ...owner, sessionId });
        });
        const start = (requestId: string, progressCheckpoints = false) =>
            db.works.startChatTurn({
                ...owner,
                requestId,
                externalSessionId: 'chat:reports',
                metadata: {
                    source: 'internal_chat',
                    progressCheckpoints,
                    chatId: 'reports',
                    reportCreationKey: 'reports:user-message',
                    analysisScope: { connectionIds: ['orders', 'ads'] },
                },
            });
        const run = await start('turn-1');
        const reports = createWorkDocumentTools({
            db,
            ...owner,
            chatId: 'reports',
            requestId: 'turn-1',
            creationKey: 'reports:user-message',
            requiredVisualTypes: ['metric', 'chart', 'table'],
            reportLayout: 'dashboard',
            scope: { connectionIds: ['orders', 'ads'], databasesByConnection: { orders: ['main', 'sales'] } },
            runId: async () => run.workId,
        });
        const instructions = await reports.instructions();
        assert.match(instructions, /"type":"metric"/);
        assert.doesNotMatch(instructions, /65\.63|0\.6563|37\.94|daily_sales|Orbit Coffee|\bSELECT\b.{0,120}\bFROM\b|\b(?:SUM|MIN|MAX|COUNT)\(\s*\w/i);
        assert.deepEqual(await db.workDocuments.list(owner), []);
        await assert.rejects(
            reports.tools.createWorkReport.execute!(
                { title: 'Sales analysis', markdown: '[Knowledge](dory://knowledge/model/definition)', visuals: [], status: 'draft' },
                call,
            ) as Promise<unknown>,
            /WORK_REFERENCE_INVALID[\s\S]*Draft exists: documentId=.*revision=1/,
        );
        await assert.rejects(reports.tools.readWorkReport.execute!({ documentId: 'work-invented' }, call) as Promise<unknown>, /not found/i);
        const created = await reports.tools.createWorkReport.execute!({ title: 'Sales analysis', markdown: '', visuals: [], status: 'draft' }, call);
        const retry = await reports.tools.createWorkReport.execute!({ title: 'Sales analysis', markdown: '', visuals: [], status: 'draft' }, call);
        assert.ok('id' in created && 'id' in retry);
        assert.equal(created.id, retry.id);
        assert.equal(created.status, 'draft');
        assert.equal(created.version, 1);
        assert.equal(await reports.completionStatus(), 'draft');
        await assert.rejects(reports.assertReady(), /still a draft/);
        // The SDK validates tool outputs as JSON before sending the next model step.
        assert.deepEqual(created, JSON.parse(JSON.stringify(created)));
        await t.test('report tools expose the exact edit target and append once without losing prose', async () => {
            const tools = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:append-regression',
                scope: { connectionIds: [] },
                runId: async () => run.workId,
            });
            const draft = await tools.tools.createWorkReport.execute!(
                { title: 'Append regression', format: 'restricted-mdx', markdown: '## Findings\n\nHuman note.', visuals: [], status: 'draft' },
                call,
            );
            assert.ok('id' in draft);
            const read = await tools.tools.readWorkReport.execute!({ documentId: draft.id }, call);
            assert.ok('editTarget' in read);
            assert.equal(read.editTarget.field, 'content.body');
            const input = { documentId: draft.id, expectedRevision: read.revision, patch: { edits: [], appendText: '## Outlook\n\nNew analysis.', status: 'draft' as const } };
            const saved = await tools.tools.updateWorkReport.execute!(input, call);
            const retry = await tools.tools.updateWorkReport.execute!(input, call);
            assert.ok('revision' in saved && 'revision' in retry);
            assert.equal(retry.revision, saved.revision);
            assert.match(saved.content.body!, /Human note\.[\s\S]*New analysis\./);
            assert.equal(saved.content.body!.split('New analysis.').length, 2);
            await assert.rejects(tools.tools.updateWorkReport.execute!({ ...input, patch: { ...input.patch, appendText: 'Stale write' } }, call) as Promise<unknown>, /changed/);
            await db.workDocuments.archive({ ...owner, documentId: draft.id, archived: true });
        });
        // Transport mocks below vary previews, while retention validates real persisted sources.
        for (const artifactId of ['orders', 'ads']) {
            const saved = await db.resultSets.persistQueryResultSet({
                ...owner,
                sessionId: `report-fixture-${artifactId}`,
                sessionSqlText: `SELECT revenue FROM ${artifactId}`,
                resultSet: { sessionId: `report-fixture-${artifactId}`, setIndex: 0, sqlText: `SELECT revenue FROM ${artifactId}`, status: 'success' },
                rows: [{ revenue: 42 }],
            });
            await database.update(schema.artifacts).set({ id: artifactId }).where(eq(schema.artifacts.sourceResultSetId, saved.resultSetId));
        }
        let expired = false;
        t.mock.method(db.artifacts, 'get', async ({ artifactId }: { artifactId: string }) => {
            if (expired) throw new Error('Expired');
            return {
                id: artifactId,
                title: 'Query',
                status: 'ready',
                connectionId: artifactId === 'outside' ? 'private' : artifactId,
                connectionName: artifactId,
                workId: run.workId,
                createdAt: new Date(),
                rowCount: 1,
                resultSet: { id: artifactId, sourceDatabaseName: 'main', sql: `SELECT revenue FROM ${artifactId}` },
            };
        });
        let dataAvailability: 'full' | 'preview-only' | 'none' = 'preview-only';
        t.mock.method(db.resultSets, 'readRows', async () => ({ columns: [{ name: 'revenue' }], rows: [{ revenue: 42 }], rowCount: 1, dataAvailability }));
        const draft = {
            title: 'Sales analysis',
            markdown: '## October\n\n![Orders](dory://visual/orders)\n\n![Advertising](dory://visual/ads)',
            status: 'ready' as const,
            visuals: [
                { id: 'orders', title: 'Orders', type: 'metric' as const, metric: { column: 'revenue', rowIndex: 0 }, evidenceId: 'orders' },
                { id: 'ads', title: 'Advertising', type: 'table' as const, evidenceId: 'ads' },
            ],
        };
        const patch = { edits: [{ oldText: '', newText: draft.markdown }], visuals: draft.visuals, status: 'ready' as const };
        await assert.rejects(
            reports.tools.updateWorkReport.execute!(
                { documentId: created.id, expectedRevision: 1, patch: { ...patch, visuals: [{ ...draft.visuals[0], evidenceId: 'outside' }, draft.visuals[1]] } },
                call,
            ) as Promise<unknown>,
            /outside/,
        );
        await assert.rejects(
            saveWorkDraft(db, {
                ...owner,
                documentId: created.id,
                expectedRevision: 1,
                draft,
                source: 'user',
                scope: { connectionIds: ['orders', 'ads'], databasesByConnection: { orders: ['sales', 'analytics'] } },
            }),
            /outside the selected database/,
        );
        const ready = await reports.tools.updateWorkReport.execute!({ documentId: created.id, expectedRevision: 1, patch }, call);
        await reports.assertReady();
        assert.ok('id' in ready);
        assert.equal(ready.version, 1);
        assert.equal(ready.content.layouts?.defaultLayout, 'dashboard');
        assert.equal(reports.currentVersion(), 1);
        assert.equal(ready.content.evidence.length, 2);
        assert.equal(ready.content.evidence[0].truncated, true);
        assert.deepEqual(ready.content.evidence[0].rows, [{ revenue: 42 }]);
        await t.test('paragraph evidence uses only report or current Work results, validates scope and preserves human review ownership', async t => {
            const current = await db.workDocuments.get({ ...owner, documentId: ready.id });
            const artifact = await db.artifacts.get({ ...owner, artifactId: 'orders' });
            t.mock.method(db.artifacts, 'listByWork', async () => ['work-result', 'cross-scope'].map(id => ({ ...artifact, id })));
            const getArtifact = db.artifacts.get.bind(db.artifacts);
            t.mock.method(db.artifacts, 'get', async (input: Parameters<typeof getArtifact>[0]) => {
                const result = await getArtifact({ ...input, artifactId: 'orders' });
                return { ...result, id: input.artifactId, connectionId: input.artifactId === 'cross-scope' ? 'private' : result.connectionId };
            });
            const update = t.mock.method(db.workDocuments, 'update', async (input: Parameters<typeof db.workDocuments.update>[0]) => ({
                ...current,
                content: input.content,
                title: input.title,
                status: input.status,
                revision: current.revision + 1,
            }));
            const evidenceDraft = (artifactId: string) => ({
                title: 'Supported conclusion',
                format: 'restricted-mdx' as const,
                markdown: 'Revenue changed. [Evidence](dory://evidence-group/revenue)',
                visuals: [],
                evidenceGroups: [{ id: 'revenue', references: [{ artifactId, explanation: 'Compared revenue.' }] }],
                status: 'draft' as const,
            });
            const target = { ...owner, documentId: ready.id, expectedRevision: current.revision, source: 'user' as const };
            const existingSource = await saveWorkDraft(db, { ...target, draft: evidenceDraft('orders') });
            assert.equal(existingSource.content.evidenceGroups?.[0].references[0].artifactId, 'orders');
            assert.equal(existingSource.content.evidenceGroups?.[0].needsReview, false);
            const workSource = await saveWorkDraft(db, { ...target, draft: evidenceDraft('work-result') });
            assert.equal(workSource.content.evidence[0].artifactId, 'work-result');
            assert.equal(workSource.content.evidence[0].truncated, true);
            assert.equal(update.mock.callCount(), 2);
            await assert.rejects(saveWorkDraft(db, { ...target, draft: evidenceDraft('other-work') }), /current Work/);
            await assert.rejects(saveWorkDraft(db, { ...target, draft: evidenceDraft('cross-scope') }), /outside the selected analysis scope/);
            await assert.rejects(
                saveWorkDraft(db, { ...target, draft: { ...evidenceDraft('orders'), markdown: '<Unknown />\n\n' + evidenceDraft('orders').markdown } }),
                /Fix the report syntax before saving evidence changes/,
            );
            await assert.rejects(saveWorkDraft(db, { ...target, source: 'agent', draft: { ...evidenceDraft('orders'), reviewedEvidenceGroupIds: ['revenue'] } }), /Only a person/);
            assert.equal(update.mock.callCount(), 2);
        });
        await t.test('saving a conversation chart resolves its original evidence and enforces its scope', async t => {
            t.mock.method(db.resultSets, 'readRows', async () => ({
                columns: [{ name: 'month' }, { name: 'revenue' }],
                rows: [{ month: '2026-06', revenue: 42 }],
                rowCount: 1,
                dataAvailability: 'full',
            }));
            const chart = {
                type: 'tool-chartBuilder',
                toolCallId: 'chart-call',
                state: 'output-available',
                output: {
                    type: 'chart',
                    chartType: 'bar',
                    title: 'Revenue',
                    xKey: 'month',
                    yKeys: [{ key: 'revenue' }],
                    source: { artifactId: 'orders' },
                    dataState: 'ready',
                    data: [{ month: 'forged', revenue: 999 }],
                },
            };
            t.mock.method(db.chat, 'listMessages', async () => [{ role: 'assistant', parts: [chart] }] as never);
            const tools = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:chat-chart',
                scope: { connectionIds: ['orders'] },
                runId: async () => run.workId,
            });
            const createdChart = await tools.tools.createWorkReport.execute!(
                { title: 'Saved chart', markdown: '## Results\n\n![Chart](dory://chart/chart-call)', visuals: [], status: 'ready' },
                call,
            );
            assert.ok('content' in createdChart);
            assert.equal(createdChart.status, 'ready');
            assert.equal(createdChart.content.visuals[0].evidenceId, 'orders');
            assert.match(createdChart.content.markdown, /dory:\/\/visual\/chat-chart-/);
            assert.deepEqual(createdChart.content.evidence[0].rows, [{ month: '2026-06', revenue: 42 }]);
            const denied = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:denied-chart',
                scope: { connectionIds: ['ads'] },
                runId: async () => run.workId,
            });
            await assert.rejects(
                denied.tools.createWorkReport.execute!({ title: 'Denied', markdown: '![Chart](dory://chart/chart-call)', visuals: [], status: 'ready' }, call) as Promise<unknown>,
                /outside the selected analysis scope/,
            );
            const unknown = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:unknown-chart',
                scope: { connectionIds: ['orders'] },
                runId: async () => run.workId,
            });
            await assert.rejects(
                unknown.tools.createWorkReport.execute!({ title: 'Unknown', markdown: '![Chart](dory://chart/missing)', visuals: [], status: 'ready' }, call) as Promise<unknown>,
                /WORK_REFERENCE_INVALID/,
            );
            const updated = await tools.tools.updateWorkReport.execute!(
                {
                    documentId: createdChart.id,
                    expectedRevision: createdChart.revision,
                    patch: { format: 'restricted-mdx', edits: [{ oldText: '## Results', newText: '## Results updated\n\n![Chart](dory://chart/chart-call)' }], status: 'ready' },
                },
                call,
            );
            assert.ok('content' in updated);
            assert.match(updated.content.body ?? '', /<Chart source="chat-chart-/);
            for (const creationKey of ['reports:chat-chart', 'reports:denied-chart', 'reports:unknown-chart']) {
                const document = await db.workDocuments.findByCreationKey({ ...owner, creationKey });
                assert.ok(document);
                await db.workDocuments.archive({ ...owner, documentId: document.id, archived: true });
            }
        });
        await t.test('automatic conversation charts save original evidence axes and reject derived aggregates', async t => {
            const { buildResultAutoChartProfile, toChartResultPart } = await import('@dory/analysis/core/result-chart-profile');
            const rows = [
                { continent: 'Asia', order_count: 42 },
                { continent: 'Europe', order_count: 18 },
            ];
            t.mock.method(db.resultSets, 'readRows', async () => ({
                columns: [{ name: 'continent' }, { name: 'order_count' }],
                rows,
                rowCount: rows.length,
                dataAvailability: 'full',
            }));
            const legacyChart = toChartResultPart(buildResultAutoChartProfile({ rows, overrides: { chartType: 'bar' } }));
            assert.ok(legacyChart);
            const output = { ...legacyChart, source: { artifactId: 'orders', toolCallId: 'auto-query' }, dataState: 'ready' };
            t.mock.method(
                db.chat,
                'listMessages',
                async () =>
                    [
                        {
                            role: 'assistant',
                            parts: [
                                {
                                    type: 'tool-chartBuilder',
                                    toolCallId: 'auto-chart',
                                    state: 'output-available',
                                    output,
                                },
                            ],
                        },
                    ] as never,
            );
            const tools = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:auto-chart',
                scope: { connectionIds: ['orders'] },
                runId: async () => run.workId,
            });
            const saved = await tools.tools.createWorkReport.execute!(
                {
                    title: 'Orders by continent',
                    markdown: '![Chart](dory://chart/auto-chart)',
                    visuals: [],
                    status: 'ready',
                },
                call,
            );
            assert.ok('content' in saved);
            assert.equal(saved.status, 'ready');
            assert.deepEqual(saved.content.visuals[0].chart, {
                type: 'bar',
                xKey: 'continent',
                yKeys: [{ key: 'order_count', label: 'Sum(order_count)' }],
                options: { xKeyType: 'category' },
            });
            assert.deepEqual(saved.content.evidence[0].rows, rows);
            const persisted = await db.workDocuments.agentView({ ...owner, documentId: saved.id, requestId: 'turn-1' });
            assert.deepEqual(persisted.content.visuals[0].chart, saved.content.visuals[0].chart);
            const updated = await tools.tools.updateWorkReport.execute!(
                {
                    documentId: saved.id,
                    expectedRevision: saved.revision,
                    patch: { edits: [{ oldText: saved.content.body ?? saved.content.markdown, newText: '## Updated\n\n![Chart](dory://chart/auto-chart)' }], status: 'ready' },
                },
                call,
            );
            assert.ok('content' in updated);
            assert.equal(updated.status, 'ready');
            assert.deepEqual(updated.content.visuals[0].chart, saved.content.visuals[0].chart);
            output.data[0].__value__ = 999;
            const invalid = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:forged-auto-chart',
                scope: { connectionIds: ['orders'] },
                runId: async () => run.workId,
            });
            await assert.rejects(
                invalid.tools.createWorkReport.execute!(
                    {
                        title: 'Invalid chart',
                        markdown: '![Chart](dory://chart/auto-chart)',
                        visuals: [],
                        status: 'ready',
                    },
                    call,
                ) as Promise<unknown>,
                /computed in SQL/,
            );
            for (const creationKey of ['reports:auto-chart', 'reports:forged-auto-chart']) {
                const document = await db.workDocuments.findByCreationKey({ ...owner, creationKey });
                assert.ok(document);
                await db.workDocuments.archive({ ...owner, documentId: document.id, archived: true });
            }
        });
        await t.test('report creation saves all chart series and rejects an invalid secondary evidence column', async t => {
            const assertTurn = db.works.assertChatTurn.bind(db.works);
            t.mock.method(db.works, 'assertChatTurn', async (input: Parameters<typeof assertTurn>[0]) => {
                const active = await assertTurn(input);
                return {
                    ...active,
                    metadata: { ...active.metadata, chatTurn: { ...(active.metadata?.chatTurn as object), reportRequirements: { requireChart: true, chartType: 'line' } } },
                };
            });
            t.mock.method(db.resultSets, 'readRows', async () => ({
                columns: [{ name: 'month' }, { name: 'net_revenue' }, { name: 'order_count' }],
                rows: [{ month: '2026-06', net_revenue: 181273.27, order_count: 421 }],
                rowCount: 1,
                dataAvailability: 'full',
            }));
            const tools = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:multi-metric',
                scope: { connectionIds: ['orders'] },
                runId: async () => run.workId,
            });
            const { workDraftSchema } = await import('@/lib/work-documents/schema');
            const input = workDraftSchema.parse({
                title: 'Monthly trends',
                markdown: '![Trends](dory://visual/revenue_trend)',
                status: 'ready',
                visuals: [
                    {
                        id: 'revenue_trend',
                        type: 'chart',
                        title: 'Monthly trends',
                        evidenceId: 'orders',
                        chart: {
                            type: 'line',
                            xKey: 'month',
                            yKeys: [
                                { key: 'net_revenue', label: '净收入' },
                                { key: 'order_count', label: '订单数' },
                            ],
                        },
                    },
                ],
            });
            await assert.rejects(
                tools.tools.createWorkReport.execute!({ ...input, markdown: 'No chart yet.', visuals: [] }, call) as Promise<unknown>,
                /requested chart must be embedded/,
            );
            const invalid = structuredClone(input);
            const invalidChart = invalid.visuals[0].chart;
            assert.ok(invalidChart && 'yKeys' in invalidChart);
            invalidChart.yKeys[1].key = 'invented';
            await assert.rejects(tools.tools.createWorkReport.execute!(invalid, call) as Promise<unknown>, error => {
                assert.ok(error instanceof Error);
                assert.match(error.message, /Chart columns do not match/);
                assert.match(error.message, /"visualId":"revenue_trend"/);
                assert.match(error.message, /"evidenceId":"orders"/);
                assert.match(error.message, /"missingKeys":\["invented"\]/);
                assert.match(error.message, /"availableColumns":\["month","net_revenue","order_count"\]/);
                return true;
            });
            const pending = await db.workDocuments.findByCreationKey({ ...owner, creationKey: 'reports:multi-metric' });
            assert.ok(pending);
            const latest = await tools.tools.readWorkReport.execute!({ documentId: pending.id }, call);
            assert.ok('revision' in latest);
            const saved = await tools.tools.updateWorkReport.execute!(
                {
                    documentId: pending.id,
                    expectedRevision: latest.revision,
                    patch: { edits: [{ oldText: '', newText: input.markdown }], visuals: input.visuals, status: 'ready' },
                },
                call,
            );
            assert.ok('id' in saved);
            assert.equal(saved.status, 'ready');
            assert.deepEqual(saved.content.visuals, input.visuals);
            assert.equal(saved.content.evidence[0].rows[0].order_count, 421);
            assert.equal(await tools.completionStatus(), 'ready');
            assert.deepEqual((await db.workDocuments.get({ ...owner, documentId: saved.id })).content.visuals, []);
            await tools.assertReady();
            assert.deepEqual((await db.workDocuments.get({ ...owner, documentId: saved.id })).content.visuals, input.visuals);
            await assert.rejects(
                tools.tools.updateWorkReport.execute!(
                    {
                        documentId: saved.id,
                        expectedRevision: saved.revision,
                        patch: { edits: [], visuals: invalid.visuals, status: 'ready' },
                    },
                    call,
                ) as Promise<unknown>,
                /"missingKeys":\["invented"\]/,
            );
            const preserved = await db.workDocuments.get({ ...owner, documentId: saved.id });
            assert.equal(preserved.revision, saved.revision);
            assert.deepEqual(preserved.content.visuals, saved.content.visuals);
            await db.workDocuments.archive({ ...owner, documentId: saved.id, archived: true });
        });
        await t.test('chart saves validate numeric series and require complete pie aggregates', async t => {
            let rows: Array<{ category: string; count: string | number }> = [{ category: 'active', count: 'invalid' }];
            let truncated = false;
            t.mock.method(db.resultSets, 'readRows', async () => ({
                columns: [{ name: 'category' }, { name: 'count' }],
                rows,
                rowCount: rows.length,
                dataAvailability: truncated ? 'preview-only' : 'full',
            }));
            const tools = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:numeric-pie',
                scope: { connectionIds: ['orders'] },
                runId: async () => run.workId,
            });
            const input = {
                title: 'Verified pie',
                format: 'restricted-mdx' as const,
                markdown: '<Chart source="pie" />',
                status: 'ready' as const,
                visuals: [
                    {
                        id: 'pie',
                        type: 'chart' as const,
                        title: 'Counts',
                        evidenceId: 'orders',
                        allowSubset: true,
                        chart: { type: 'pie' as const, xKey: 'category', yKey: 'count' },
                    },
                ],
            };
            await assert.rejects(tools.tools.createWorkReport.execute!(input, call) as Promise<unknown>, /numeric values/);
            rows = [{ category: 'active', count: -1 }];
            await assert.rejects(tools.tools.createWorkReport.execute!(input, call) as Promise<unknown>, /non-negative/);
            rows = [
                { category: 'active', count: '200' },
                { category: 'inactive', count: 1800 },
            ];
            truncated = true;
            await assert.rejects(tools.tools.createWorkReport.execute!(input, call) as Promise<unknown>, /complete aggregate result/);
            truncated = false;
            const saved = await tools.tools.createWorkReport.execute!(input, call);
            assert.ok('id' in saved);
            assert.equal(saved.status, 'ready');
            assert.deepEqual(saved.content.evidence[0].rows, rows);
            assert.equal(saved.content.evidence[0].truncated, false);
            await db.workDocuments.archive({ ...owner, documentId: saved.id, archived: true });
        });
        await t.test('requested cards and tables cannot be replaced by prose statistics', async t => {
            const assertTurn = db.works.assertChatTurn.bind(db.works);
            t.mock.method(db.works, 'assertChatTurn', async (input: Parameters<typeof assertTurn>[0]) => {
                const active = await assertTurn(input);
                return {
                    ...active,
                    metadata: { ...active.metadata, chatTurn: { ...(active.metadata?.chatTurn as object), reportRequirements: { visualTypes: ['metric', 'table'] } } },
                };
            });
            t.mock.method(db.resultSets, 'readRows', async () => ({ columns: [{ name: 'revenue' }], rows: [{ revenue: 42 }], rowCount: 1, dataAvailability: 'full' }));
            const tools = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:required-components',
                scope: { connectionIds: ['orders'] },
                runId: async () => run.workId,
            });
            const draft = { title: 'Required components', markdown: 'Revenue is 42.', visuals: [], status: 'ready' as const };
            await assert.rejects(tools.tools.createWorkReport.execute!(draft, call) as Promise<unknown>, /Requested report components are missing: metric, table/);
            const saved = await tools.tools.createWorkReport.execute!(
                {
                    ...draft,
                    visuals: [
                        { id: 'rows', type: 'table', title: 'Rows', evidenceId: 'orders' },
                        { id: 'metric', type: 'metric', title: 'Revenue', evidenceId: 'orders', metric: { column: 'revenue', rowIndex: 0 } },
                    ],
                },
                call,
            );
            assert.ok('id' in saved);
            assert.match(saved.content.body!, /<Metric source="metric"/);
            assert.match(saved.content.body!, /<DataTable source="rows"/);
            assert.ok(!('publishWorkReport' in tools.tools));
            await db.workDocuments.archive({ ...owner, documentId: saved.id, archived: true });
        });
        await t.test('MDX updates default to the saved body and automatically embed new visuals', async t => {
            t.mock.method(db.resultSets, 'readRows', async () => ({ columns: [{ name: 'revenue' }], rows: [{ revenue: 42 }], rowCount: 1, dataAvailability: 'full' }));
            const tools = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId: 'turn-1',
                creationKey: 'reports:mdx-update',
                scope: { connectionIds: ['orders'] },
                runId: async () => run.workId,
            });
            const body = '## Results\n\n<DataTable source="rows" />';
            const created = await tools.tools.createWorkReport.execute!(
                { title: 'MDX', format: 'restricted-mdx', markdown: body, visuals: [{ id: 'rows', type: 'table', title: 'Rows', evidenceId: 'orders' }], status: 'ready' },
                call,
            );
            assert.ok('id' in created);
            await assert.rejects(
                tools.tools.updateWorkReport.execute!(
                    {
                        documentId: created.id,
                        expectedRevision: created.revision,
                        patch: { edits: [{ oldText: body, newText: body + '\n\n<Metrics source="rows" />' }], status: 'draft' },
                    },
                    call,
                ) as Promise<unknown>,
                /WORK_REFERENCE_INVALID: Line 5:.*Offending text:.*Metrics.*No changes were saved/,
            );
            const preserved = await db.workDocuments.agentView({ ...owner, documentId: created.id, requestId: 'turn-1' });
            assert.equal(preserved.revision, created.revision);
            assert.equal(preserved.content.body, body);
            const saved = await tools.tools.updateWorkReport.execute!(
                {
                    documentId: created.id,
                    expectedRevision: created.revision,
                    patch: {
                        edits: [{ oldText: body, newText: body + '\n\nReviewed.' }],
                        visuals: [{ id: 'total', type: 'metric', title: 'Total', evidenceId: 'orders', metric: { column: 'revenue', rowIndex: 0 } }],
                        status: 'ready',
                    },
                },
                call,
            );
            assert.ok('id' in saved);
            assert.match(saved.content.body!, /<Metric source="total"/);
            assert.match(saved.content.body!, /Reviewed/);
            assert.equal(saved.content.visuals.length, 2);
            await db.workDocuments.archive({ ...owner, documentId: saved.id, archived: true });
        });
        expired = true;
        const human = await saveWorkDraft(db, {
            ...owner,
            documentId: created.id,
            expectedRevision: ready.revision,
            source: 'user',
            draft: { ...draft, title: 'Human reviewed', markdown: draft.markdown + '\n\nHuman note' },
        });
        assert.ok((await reports.instructions()).includes('Human reviewed'));
        await assert.rejects(
            reports.tools.updateWorkReport.execute!({ documentId: created.id, expectedRevision: ready.revision, patch }, call) as Promise<unknown>,
            /latest version/,
        );
        const editRun = await start('edit-turn');
        const updateTools = createWorkDocumentTools({
            db,
            ...owner,
            chatId: 'reports',
            documentId: created.id,
            requestId: 'edit-turn',
            creationKey: 'reports:user-message',
            scope: human.scope,
            runId: async () => editRun.workId,
        });
        const staged = await updateTools.tools.updateWorkReport.execute!({ documentId: created.id, expectedRevision: human.revision, patch: { edits: [], status: 'draft' } }, call);
        assert.ok('revision' in staged);
        const saved = await db.workDocuments.get({ ...owner, documentId: created.id });
        assert.equal(saved.title, 'Human reviewed');
        assert.equal(saved.revision, human.revision);
        assert.equal(saved.content.evidence.length, 2);
        const edited = await updateTools.tools.updateWorkReport.execute!(
            {
                documentId: created.id,
                expectedRevision: staged.revision,
                patch: { edits: [{ oldText: '## October', newText: '## October reviewed' }], visuals: [{ ...draft.visuals[0], title: 'Orders reviewed' }], status: 'ready' },
            },
            call,
        );
        assert.ok('content' in edited && edited.content.markdown.trimEnd().endsWith('Human note'));
        assert.equal(edited.content.visuals.length, 2);
        assert.equal(edited.content.visuals.find(item => item.id === 'orders')?.title, 'Orders reviewed');
        assert.deepEqual(
            edited.content.visuals.find(item => item.id === 'ads'),
            draft.visuals[1],
        );
        const next = await start('turn-2');
        assert.equal((next.metadata?.chatTurn as { reportCreationKey: string }).reportCreationKey, 'reports:user-message');
        await assert.rejects(
            reports.tools.updateWorkReport.execute!({ documentId: created.id, expectedRevision: human.revision, patch }, call) as Promise<unknown>,
            /no longer active/,
        );
        assert.equal((await db.workDocuments.list(owner)).length, 1);
        await db.chat.createGlobalSession({ ...owner, id: 'reports', connectionId: null });
        const localTurn = await start('local-turn');
        const access = await resolveOrganizationAccess(owner.organizationId, owner.userId);
        assert.ok(access);
        const context = {
            ...owner,
            access,
            currentConnectionId: null,
            actor: {
                type: 'agent' as const,
                id: owner.userId,
                scopes: ['connections:read', 'schema:read', 'query:read', 'tabs:read', 'tabs:write', 'knowledge:read', 'assets:read'],
            },
            audit: { record: () => undefined },
            services: { db, agentTurn: { workId: localTurn.workId, requestId: 'local-turn', responseMessageId: 'msg_local-turn' } },
        };
        const tools = getAgentExecutionTools();
        const finish = tools.find(tool => tool.name === 'dory_finish_work')!;
        // Another user message has its own stable report key.
        await db.works.startChatTurn({
            ...owner,
            requestId: 'local-turn-2',
            externalSessionId: 'chat:reports',
            metadata: {
                source: 'internal_chat',
                chatId: 'reports',
                workReadOnly: true,
                reportReadOnly: false,
                outputIntent: 'report',
                reportCreationKey: 'reports:local-message',
                analysisScope: { connectionIds: ['orders', 'ads'] },
            },
        });
        context.services.agentTurn = { ...context.services.agentTurn, requestId: 'local-turn-2', responseMessageId: 'msg_local-turn-2' };
        const draftInput = {
            workId: localTurn.workId,
            status: 'active',
            findings: [],
            steps: ['Prepare report'],
            report: { draft: { ...draft, status: 'draft', markdown: '', visuals: [] } },
        };
        await assert.rejects(finish.execute(context, { ...draftInput, findings: ['Extra finding'] }), /Cannot save findings/);
        const partial = (await finish.execute(context, draftInput)) as { reportDocumentId: string; reportRevision: number; incomplete: boolean };
        assert.equal(partial.incomplete, true);
        assert.equal((await db.works.getById({ ...owner, workId: localTurn.workId }))?.status, 'active');
        assert.equal((await db.workDocuments.get({ ...owner, documentId: partial.reportDocumentId })).status, 'draft');
        const read = (await finish.execute(context, {
            workId: localTurn.workId,
            status: 'active',
            findings: [],
            steps: ['Read latest Work'],
            report: { documentId: partial.reportDocumentId, read: true },
        })) as { reportRevision: number; report: { markdown: string; body: string; format: string } };
        assert.equal(read.reportRevision, partial.reportRevision);
        assert.equal(read.report.markdown, '');
        assert.equal(read.report.body, '');
        assert.equal(read.report.format, 'restricted-mdx');
        assert.equal((await db.workDocuments.versions({ ...owner, documentId: partial.reportDocumentId })).length, 0);
        expired = false;
        dataAvailability = 'none';
        await assert.rejects(
            finish.execute(context, {
                ...draftInput,
                status: 'completed',
                finalAnswer: 'Ready',
                report: { documentId: partial.reportDocumentId, expectedRevision: partial.reportRevision, patch },
            }),
            /no longer available/,
        );
        dataAvailability = 'full';
        await finish.execute(context, {
            ...draftInput,
            status: 'completed',
            finalAnswer: 'The report is ready.',
            report: { documentId: partial.reportDocumentId, expectedRevision: partial.reportRevision, patch },
        });
        assert.equal((await db.workDocuments.get({ ...owner, documentId: partial.reportDocumentId })).status, 'ready');
        const reportTurn = (await db.works.getById({ ...owner, workId: localTurn.workId }))?.metadata?.chatTurn as { summarySaved?: boolean; summarySave?: unknown };
        assert.equal(reportTurn.summarySaved, undefined);
        assert.equal(reportTurn.summarySave, undefined);
        const reportReply = (await db.chat.listMessages({ ...owner, sessionId: 'reports' })).find(message => message.id === 'msg_local-turn-2');
        assert.equal(reportReply?.metadata?.reportSaved, true);
        assert.equal(reportReply?.metadata?.summarySaved, false);
        assert.equal(reportReply?.metadata?.reportDocumentId, partial.reportDocumentId);
        assert.equal((await db.works.listFindings({ ...owner, workId: localTurn.workId })).length, 0);
        assert.equal((await db.workDocuments.list(owner)).length, 2);
        const summaries = await db.workDocuments.list(owner);
        assert.equal(summaries.find(item => item.id === partial.reportDocumentId)?.sourceMessageId, 'local-message');
        assert.ok(summaries.find(item => item.id === partial.reportDocumentId)?.summary);
        assert.equal((await db.workDocuments.findByCreationKey({ ...owner, creationKey: 'reports:local-message' }))?.id, partial.reportDocumentId);
        assert.equal(await db.workDocuments.findByCreationKey({ ...owner, userId: 'someone-else', creationKey: 'reports:local-message' }), null);
        const referenced = await resolveChatContext(db, owner, { references: [{ kind: 'report', id: partial.reportDocumentId, title: 'forged name' }] }, { connectionIds: [] });
        assert.notEqual(referenced.references[0].title, 'forged name');
        assert.match(referenced.instruction, /revision/);
        assert.match(referenced.instruction, /do not expand/);
        await t.test('report mentions read the selected revision and reject missing or archived versions', async () => {
            const original = await db.workDocuments.get({ ...owner, documentId: partial.reportDocumentId });
            const pinned = await db.workDocuments.create({
                ...owner,
                creationKey: 'mention-versions',
                title: 'Pinned original',
                scope: original.scope,
                content: { ...original.content, markdown: 'Original revenue: 42' },
            });
            const ref = { kind: 'report' as const, id: pinned.id, title: pinned.title, revision: 1 };
            await db.workDocuments.update({
                ...owner,
                documentId: pinned.id,
                expectedRevision: 1,
                title: 'Updated title',
                scope: pinned.scope,
                status: 'ready',
                source: 'user',
                content: { ...original.content, markdown: 'Updated revenue: 99' },
            });
            const resolved = await resolveChatContext(db, owner, { references: [ref] }, { connectionIds: [] });
            assert.equal(resolved.references[0].title, 'Pinned original');
            assert.match(resolved.instruction, /Original revenue: 42/);
            assert.doesNotMatch(resolved.instruction, /Updated revenue: 99/);
            const legacy = await resolveChatContext(db, owner, { references: [{ ...ref, revision: undefined }] }, { connectionIds: [] });
            assert.match(legacy.instruction, /Updated revenue: 99/);
            assert.equal(legacy.references[0].kind === 'report' && legacy.references[0].revision, 2);
            await assert.rejects(resolveChatContext(db, owner, { references: [{ ...ref, revision: 999 }] }, { connectionIds: [] }), /REPORT_VERSION_REMOVED/);
            await assert.rejects(resolveChatContext(db, { ...owner, userId: 'outsider' }, { references: [ref] }, { connectionIds: [] }));
            await assert.rejects(
                resolveChatContext(db, owner, { references: [ref], mentionSpans: [{ start: 0, end: 999, referenceKey: 'invalid' }] }, { connectionIds: [] }),
                /positions/,
            );
            await db.workDocuments.archive({ ...owner, documentId: pinned.id, archived: true });
            await assert.rejects(resolveChatContext(db, owner, { references: [ref] }, { connectionIds: [] }), /archived/);
        });

        await writeFile(join(directory, 'references.sqlite'), '');
        await database.insert(schema.connections).values({
            id: 'reference-source',
            organizationId: owner.organizationId,
            type: 'sqlite',
            engine: 'sqlite',
            name: 'References',
            path: join(directory, 'references.sqlite'),
        });
        await t.test('explicit Knowledge selections have server-resolved provenance independent from the SQL scope', async () => {
            const { validateAnalysisScope } = await import('@/lib/server/work-documents');
            const create = (name: string) => db.knowledge.createModel({ organizationId: owner.organizationId, name, connectionIds: ['reference-source'] });
            const first = await create('Orders');
            const second = await create('Customers');
            const inputs = { connectionMode: 'none', connectionIds: [], knowledgeMode: 'manual' };
            const selection = await validateAnalysisScope(db, owner, {
                ...inputs,
                knowledgeModelIds: [second.id, first.id, second.id],
                knowledgeModelId: 'ignored-legacy-id',
                knowledgeSourceIds: ['forged'],
                projectId: 'forged',
                projectRevision: 5,
                projectArtifactIds: ['forged'],
                projectContextId: 'forged',
            });
            assert.equal(selection.connectionMode, 'none');
            assert.deepEqual(selection.connectionIds, []);
            assert.deepEqual(selection.knowledgeModelIds, [second.id, first.id]);
            assert.equal(selection.knowledgeModelId, null);
            assert.deepEqual(selection.knowledgeSourceIds, ['reference-source']);
            assert.equal(selection.projectId ?? selection.projectRevision ?? selection.projectArtifactIds ?? selection.projectContextId, undefined);
            const legacy = await validateAnalysisScope(db, owner, { ...inputs, knowledgeModelId: first.id });
            assert.deepEqual(legacy.knowledgeModelIds, [first.id]);
            assert.equal(legacy.knowledgeModelId, first.id);
            await assert.rejects(validateAnalysisScope(db, owner, { ...inputs, knowledgeModelIds: [first.id, 'unknown'] }), /unavailable/);
            await assert.rejects(validateAnalysisScope(db, owner, { ...inputs, knowledgeModelIds: [], knowledgeModelId: first.id }), /Select a knowledge/);
            await assert.rejects(validateAnalysisScope(db, owner, { ...inputs, connectionIds: ['reference-source'] }), /empty connection list/);
            const snapshot = { organizationId: owner.organizationId, id: 'app_reference', name: 'Plugin', driverId: 'example' };
            await db.knowledge.registerSnapshotSource(owner.organizationId, snapshot);
            const plugin = await db.knowledge.createModel({ organizationId: owner.organizationId, name: 'Snapshot', connectionIds: [snapshot.id] });
            const pluginScope = await validateAnalysisScope(db, owner, { ...inputs, knowledgeModelIds: [plugin.id] });
            assert.deepEqual(pluginScope.knowledgeSourceIds, [snapshot.id]);
            assert.deepEqual(pluginScope.connectionIds, []);
            await assert.rejects(validateAnalysisScope(db, owner, { connectionMode: 'manual', connectionIds: [snapshot.id] }), /unavailable/);
        });
        const { ensureConnectionPoolForUser } = await import('@/lib/connection/utils');
        const { destroyDriverPool } = await import('@dory/drivers/core');
        const { entry } = await ensureConnectionPoolForUser(owner.userId, owner.organizationId, 'reference-source');
        const described: string[] = [];
        t.mock.method(entry.instance, 'describeTable', async (database: string) => {
            described.push(database);
            return [];
        });
        try {
            const multiReferences = await resolveChatContext(
                db,
                owner,
                { references: ['main', 'sales'].map(database => ({ kind: 'table', title: 'orders', table: 'orders', schema: null, connectionId: 'reference-source', database })) },
                { connectionIds: ['reference-source'], databasesByConnection: { 'reference-source': ['main', 'sales'] } },
            );
            assert.equal(multiReferences.references.length, 2);
            assert.deepEqual(described, ['main', 'sales']);
        } finally {
            await destroyDriverPool(entry.config.id);
        }
        const artifactReference = await resolveChatContext(db, owner, { references: [{ kind: 'artifact', id: 'outside', title: 'forged' }] }, { connectionIds: ['orders'] });
        assert.equal(artifactReference.references[0].title, 'Query');
        assert.match(artifactReference.instruction, /private/);
        await assert.rejects(
            resolveChatContext(
                db,
                owner,
                { references: [{ kind: 'table', title: 'orders', table: 'orders', schema: null, connectionId: 'outside', database: 'main' }] },
                { connectionIds: ['orders'] },
            ),
            /outside/,
        );
        await assert.rejects(
            resolveChatContext(db, { ...owner, userId: 'outsider' }, { references: [{ kind: 'report', id: partial.reportDocumentId, title: 'Report' }] }, { connectionIds: [] }),
            /denied/,
        );
        await assert.rejects(
            resolveChatContext(
                db,
                owner,
                { references: [{ kind: 'table', title: 'orders', table: 'orders', schema: null, connectionId: 'orders', database: 'analytics' }] },
                { connectionIds: ['orders'], databasesByConnection: { orders: ['main', 'sales'] } },
            ),
            /outside the selected data source\/database/,
        );
        dataAvailability = 'none';
        await assert.rejects(resolveChatContext(db, owner, { references: [{ kind: 'artifact', id: 'outside', title: 'Query' }] }, { connectionIds: [] }), /expired/);
        dataAvailability = 'full';
        const required = createWorkDocumentTools({
            db,
            ...owner,
            chatId: 'reports',
            requestId: 'local-turn-2',
            creationKey: 'reports:missing',
            scope: { connectionIds: ['orders'] },
            requireReport: true,
            runId: async () => localTurn.workId,
        });
        assert.equal(await required.completionStatus(), 'missing');
        await assert.rejects(required.assertReady(), /requested report/);
        await assert.rejects(required.tools.updateWorkReport.execute!({ documentId: created.id, expectedRevision: 1, patch }, call) as Promise<unknown>, /new report/);

        await db.works.startChatTurn({
            ...owner,
            requestId: 'missing-report',
            externalSessionId: 'chat:reports',
            metadata: { source: 'internal_chat', chatId: 'reports', outputIntent: 'report', reportCreationKey: 'reports:missing' },
        });
        context.services.agentTurn = { ...context.services.agentTurn, requestId: 'missing-report', responseMessageId: 'msg_missing-report' };
        await assert.rejects(finish.execute(context, { workId: localTurn.workId, status: 'completed', findings: [], steps: ['Finish'], finalAnswer: 'Done' }), /requested report/);
        await t.test('explaining a report never permits a report write through SDK or bound MCP', async () => {
            const requestId = 'explain-report';
            const turn = await db.works.startChatTurn({
                ...owner,
                requestId,
                externalSessionId: 'chat:reports',
                metadata: { source: 'internal_chat', chatId: 'reports', workReadOnly: true, reportReadOnly: true },
            });
            const explain = createWorkDocumentTools({
                db,
                ...owner,
                chatId: 'reports',
                requestId,
                creationKey: 'reports:explain',
                scope: { connectionIds: [] },
                documentId: created.id,
                reportReadOnly: true,
                runId: async () => turn.workId,
            });
            assert.match(await explain.instructions(), /Do not save changes/);
            await assert.rejects(explain.tools.createWorkReport.execute!(draft, call) as Promise<unknown>, /does not allow report changes/);
            const services = { db, agentTurn: { workId: turn.workId, requestId, responseMessageId: 'msg_explain' } };
            await assert.rejects(finish.execute({ ...context, services }, draftInput), /Do not modify reports/);
        });
        await t.test('external MCP saves completed reports and requires write scope', async () => {
            const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
            const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
            const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
            const { registerDoryMcpTools } = await import('@/lib/server/mcp/tools');
            const server = new McpServer({ name: 'report-publications-test', version: '1' });
            registerDoryMcpTools(server, { ...owner, tokenId: 'report-token', scopes: ['read', 'write'], access });
            const client = new Client({ name: 'report-client', version: '1' });
            const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
            try {
                await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
                const args = {
                    requestId: 'external-report',
                    title: 'External report',
                    body: '## Overview\n\nVerified findings.',
                    visuals: [],
                    scope: { connectionMode: 'auto', connectionIds: [] },
                };
                const first = await client.callTool({ name: 'dory_create_report', arguments: args });
                assert.notEqual(first.isError, true, JSON.stringify(first));
                const initial = z.object({ document: z.object({ id: z.string(), revision: z.number() }) }).parse(first.structuredContent).document;
                const retry = await client.callTool({ name: 'dory_create_report', arguments: args });
                assert.equal(z.object({ document: z.object({ id: z.string() }) }).parse(retry.structuredContent).document.id, initial.id);
                const target = { ...owner, documentId: initial.id };
                assert.equal((await db.workDocuments.versions(target)).length, 1);
                const invalid = await client.callTool({
                    name: 'dory_update_report',
                    arguments: { documentId: initial.id, expectedRevision: initial.revision, title: args.title, body: '{process.exit()}', visuals: [] },
                });
                assert.equal(invalid.isError, true);
                const risky = await client.callTool({
                    name: 'dory_update_report',
                    arguments: { documentId: initial.id, expectedRevision: initial.revision, title: args.title, body: 'Replaced findings.', visuals: [] },
                });
                assert.notEqual(risky.isError, true, JSON.stringify(risky));
                assert.equal(z.object({ document: z.object({ pendingReview: z.literal(true) }) }).safeParse(risky.structuredContent).success, true);
                const [pending] = await db.workDocuments.pendingAgentEdits(target);
                assert.equal(pending.draft.content.body, 'Replaced findings.');
                await db.workDocuments.cancelAgentEdit({ ...target, requestId: pending.draft.requestId, token: pending.token });
                const valid = await db.workDocuments.get(target);
                assert.equal(valid.revision, initial.revision);
                assert.ok(!tools.some(tool => tool.name === 'dory_publish_report'));
                const readOnly = { ...context, actor: { type: 'mcp' as const, scopes: ['read'] }, services: { db } };
                await assert.rejects(
                    tools
                        .find(tool => tool.name === 'dory_update_report')!
                        .execute(readOnly, { documentId: initial.id, expectedRevision: valid.revision, title: args.title, body: 'Forbidden', visuals: [] }),
                    /scope/,
                );
                const foreign = { ...readOnly, userId: 'another-user' };
                await assert.rejects(tools.find(tool => tool.name === 'dory_get_report')!.execute(foreign, { documentId: initial.id }), /not found/);
            } finally {
                await client.close();
                await server.close();
            }
        });
        await t.test('MCP transport preserves the advertised schema and guards malformed saves before validation', async () => {
            const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js');
            const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
            const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
            const { registerDoryMcpTools } = await import('@/lib/server/mcp/tools');
            const server = new McpServer({ name: 'conclusion-test', version: '1' });
            registerDoryMcpTools(server, { ...owner, tokenId: 'test-token', scopes: ['query:read', 'assets:read'], access });
            const client = new Client({ name: 'conclusion-client', version: '1' });
            const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
            try {
                await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
                const advertised = (await client.listTools()).tools.find(tool => tool.name === 'dory_finish_work')!;
                assert.ok(advertised.inputSchema.required?.includes('findings'));
                await start('transport');
                const args = { workId: localTurn.workId, requestId: 'transport', status: 'completed', finalAnswer: 'Available answer', findings: 'invalid', steps: ['Read data'] };
                const first = await client.callTool({ name: 'dory_finish_work', arguments: args });
                assert.equal(first.isError, true);
                const retry = await client.callTool({ name: 'dory_finish_work', arguments: { ...args, findings: [] } });
                assert.equal(retry.isError, true);
                assert.match(JSON.stringify(retry.structuredContent), /CONCLUSION_SAVE_STOPPED/);
                assert.match(JSON.stringify(retry.structuredContent), /"retryable":false/);
                const events = await db.works.listEvents({ ...owner, workId: localTurn.workId });
                assert.equal(events.filter(event => event.toolName === 'dory_finish_work' && event.inputSummary?.requestId === 'transport').length, 1);
                await start('transport-next');
                const saved = await client.callTool({
                    name: 'dory_finish_work',
                    arguments: { ...args, requestId: 'transport-next', findings: [{ title: 'Explicitly saved conclusion' }] },
                });
                assert.notEqual(saved.isError, true);
                await db.works.finishChatTurn({ ...owner, workId: localTurn.workId, requestId: 'transport-next', outcome: 'completed' });
                const replay = await client.callTool({ name: 'dory_finish_work', arguments: { ...args, requestId: 'transport-next', findings: [] } });
                assert.notEqual(replay.isError, true);
                assert.deepEqual(replay.structuredContent, saved.structuredContent);
                await start('transport-progress', true);
                const progressArgs = { workId: localTurn.workId, requestId: 'transport-progress' };
                const malformed = await client.callTool({ name: 'dory_publish_progress', arguments: progressArgs });
                assert.notEqual(malformed.isError, true);
                assert.match(JSON.stringify(malformed.structuredContent), /"published":false/);
                const published = await client.callTool({
                    name: 'dory_publish_progress',
                    arguments: { ...progressArgs, checkpointId: 'transport-progress:0', text: '我先核对现有订单知识的口径，再确认需要查询的数据。', nextStage: 'reference' },
                });
                assert.match(JSON.stringify(published.structuredContent), /"published":true/);
                const duplicate = await client.callTool({
                    name: 'dory_publish_progress',
                    arguments: { ...progressArgs, checkpointId: 'transport-progress:0', text: '重复的发布不应显示第二次。', nextStage: 'reference' },
                });
                assert.match(JSON.stringify(duplicate.structuredContent), /"duplicate":true/);
                const gated = await client.callTool({ name: 'dory_list_connections', arguments: progressArgs });
                assert.equal(gated.isError, true);
                assert.doesNotMatch(JSON.stringify(gated.structuredContent), /progress_required/);
                const progressEvents = await db.works.listEvents({ ...owner, workId: localTurn.workId });
                assert.equal(progressEvents.filter(event => event.inputSummary?.requestId === 'transport-progress' && event.toolName !== 'chat_checkpoints').length, 1);
            } finally {
                await client.close();
                await server.close();
            }
        });
    } finally {
        await resetPgliteClient();
        await rm(directory, { recursive: true, force: true });
    }
});

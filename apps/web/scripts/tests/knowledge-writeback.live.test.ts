import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { request } from '@playwright/test';
import { appliedFromEvents } from '../../lib/agent-runs/applied-knowledge';
import { reportHandoffOptions } from '../../lib/work-documents/sql-handoff';
import type { ReportUpdateContext, ReportUpdateItem } from '@dory/shared/types/report-updates';
import { chatTrace } from './knowledge-ledger.fixture';
import type { ProposalResponse, ProposalPreview, ProposalReceipt } from '@dory/shared/types/knowledge-proposal';
import type { SqlHandoffRun, SqlHandoffPreview } from '@dory/shared/types/sql-handoff';

const baseURL = process.env.DORY_KNOWLEDGE_TEST_URL;
const fixture = process.env.DORY_WRITEBACK_FIXTURE;
const fromReport = process.env.DORY_WRITEBACK_ENTRY === 'report';

// Use a synthetic, deterministic equivalent when an anonymized export is unavailable.
// Repeated authors across days distinguish author-days from unique authors.
function sampleRows() {
    const rows: [string, string, number][] = [];
    const add = (repo: string, day: string, count: number) => {
        for (let i = 1; i <= count; i++) rows.push([repo, day, i]);
    };
    add('openclaw/openclaw', '2026-11-02', 36);
    add('openclaw/openclaw', '2026-11-10', 19);
    add('openclaw/openclaw', '2026-11-25', 11);
    add('openclaw/openclaw', '2026-12-01', 14);
    add('ggml-org/llama.cpp', '2026-11-03', 8);
    for (let id = 7; id <= 10; id++) rows.push(['ggml-org/llama.cpp', '2026-11-26', id]);
    add('ollama/ollama', '2026-11-03', 3);
    return rows;
}

const corrected =
    "SELECT r.repo, COUNT(DISTINCT p.author_id) AS pr_authors FROM repositories r LEFT JOIN pr_opened p ON r.repo=p.repo AND p.day BETWEEN '2026-11-02' AND '2026-12-01' GROUP BY r.repo ORDER BY 2 DESC";
function prepare(file: string, rows: [string, string, number][]) {
    const db = new Database(file);
    try {
        db.exec('CREATE TABLE pr_opened(repo TEXT, day TEXT, author_id INTEGER)');
        const insert = db.prepare('INSERT INTO pr_opened VALUES (?,?,?)');
        db.transaction(() => {
            for (const row of rows) insert.run(...row);
        })();
        db.exec('CREATE TABLE repositories AS SELECT DISTINCT repo FROM pr_opened');
        const counts = (sql: string) => db.prepare(sql).pluck().all();
        const authors = (from: string) =>
            db
                .prepare(corrected.replace('2026-11-02', from))
                .all()
                .map(row => (row as { pr_authors: number }).pr_authors);
        const days = (from: string) =>
            counts("SELECT COUNT(*) FROM (SELECT DISTINCT repo, day, author_id FROM pr_opened WHERE day >= '" + from + "') GROUP BY repo ORDER BY 1 DESC");
        assert.deepEqual(authors('2026-11-02'), [36, 10, 3]);
        assert.deepEqual(days('2026-11-02'), [80, 12, 3]);
        assert.deepEqual(authors('2026-11-25'), [14, 4, 0]);
        assert.equal(days('2026-11-25')[0], 25);
    } finally {
        db.close();
    }
}

test('the GitHub fixture distinguishes author-days, unique authors and zero-value repositories', () => prepare(':memory:', sampleRows()));

test(
    fromReport ? 'Report: approve a rule with SQL and reuse it for seven days' : 'Work: approve a rule without SQL and reuse it for seven days',
    { skip: !baseURL || !fixture, timeout: 600000 },
    async () => {
        assert.ok(baseURL && fixture && ['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname));
        const http = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL } });
        const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-github-'));
        const file = path.join(directory, 'github.sqlite');
        try {
            prepare(file, fixture === 'sample' ? sampleRows() : JSON.parse(await readFile(fixture, 'utf8')));
            for (const url of ['/api/auth/sign-in/anonymous', '/api/auth/anonymous/bootstrap']) assert.ok((await http.post(url, { data: {} })).ok());
            async function action<T>(actionId: string, input: unknown) {
                const response = await http.post('/api/actions/execute', { data: { actionId, input }, timeout: 60000 });
                const result = await response.json();
                assert.ok(result.ok, actionId + ' ' + result.message + ' ' + response.status());
                return result.data as T;
            }
            const { connection } = await action<{ connection: { id: string } }>('connection.create', {
                payload: { connection: { name: 'GitHub', type: 'sqlite', engine: 'sqlite', database: 'main', path: file } },
            });
            const { id: knowledgeModelId } = await action<{ id: string }>('knowledge.create', { name: 'GitHub', connectionIds: [connection.id] });
            const list = () => action<{ sources: { id: string; systemRole: string | null }[] }>('knowledge.listKnowledgeSources', { knowledgeModelId });
            const baseline = await list();
            assert.ok(baseline.sources.every(s => s.systemRole === 'analysis_rules'));
            const analysisScope = { connectionMode: 'manual', connectionIds: [connection.id], knowledgeMode: 'manual', knowledgeModelIds: [knowledgeModelId] };
            async function chat(prompt: string, chatId: string, sqlHandoffId?: string) {
                const id = randomUUID();
                const result = await http.post('/api/chat', {
                    timeout: 200000,
                    data: { id, chatId, sqlHandoffId, analysisScope, messages: [{ id, role: 'user', parts: [{ type: 'text', text: prompt }] }] },
                });
                const raw = await result.text();
                assert.ok(result.ok(), 'chat ' + result.status() + ' ' + raw.slice(0, 250));
                const events = raw
                    .split('\n')
                    .filter(l => l.startsWith('data: {'))
                    .map(l => JSON.parse(l.slice(6)));
                const workId = events.map(e => e.messageMetadata?.agentRunId).find(Boolean);
                const trace = chatTrace(raw);
                assert.ok(workId, 'Expected a Work run ' + trace.answer.slice(0, 80));
                const response = await http.get('/api/works/' + workId + '/snapshot');
                const { data } = await response.json();
                return { messageId: id, workId, trace, artifacts: data.artifacts, events: data.events };
            }
            const chatId = randomUUID();
            const initial = await chat(
                'For each GitHub repository, run a query for total PR author-days. Sum daily distinct author counts from pr_opened over the 30 days ending December 1, 2026. Show the figures.',
                chatId,
            );
            const sourceArtifactId = initial.artifacts.find((a: { type: string }) => a.type === 'result_set')?.id;
            assert.ok(sourceArtifactId, initial.trace.answer.slice(0, 150));
            const workId = initial.workId;
            async function workHandoff() {
                const run = await action<SqlHandoffRun>('work.runHandoffSql', { workId, chatId, sourceArtifactId, sql: corrected });
                assert.deepEqual(
                    run.results[0].preview.map(row => Number(row.pr_authors)),
                    [36, 10, 3],
                );
                return action<SqlHandoffPreview>('work.prepareSqlHandoff', {
                    source: 'work',
                    workId,
                    chatId,
                    items: [{ sourceArtifactId, result: run.results[0].pointer, executedSql: corrected }],
                });
            }
            async function reportHandoff() {
                const { document } = await action<{ document: { id: string; revision: number; chatId: string } }>('report.create', {
                    requestId: randomUUID(),
                    sourceWorkId: workId,
                    scope: analysisScope,
                    title: 'PR authors',
                    body: '## PR author-days\n\n<DataTable source="authors" />',
                    visuals: [{ id: 'authors', type: 'table', title: 'PR author-days', evidenceId: sourceArtifactId }],
                });
                assert.equal(document.chatId, chatId);
                const report = { documentId: document.id, revision: document.revision };
                const load = () => action<ReportUpdateContext>('report.updates.get', { ...report, workId });
                const draft = await load();
                const original = draft.bindings[sourceArtifactId];
                assert.ok(original);
                const tabId = randomUUID();
                const sessionId = randomUUID();
                const { connectionId, database } = original;
                await action('tab.save', { connectionId, workId, tabId, state: { tabType: 'sql', content: corrected, databaseName: database } });
                const stream = await http.post('/api/sql-console/query/stream', {
                    data: {
                        currentConnectionId: connectionId,
                        input: {
                            connectionId,
                            reportWorkId: workId,
                            sessionId,
                            tabId,
                            source: 'user_sql_console',
                            database,
                            sql: corrected,
                        },
                    },
                });
                assert.ok(stream.ok(), 'Report SQL execution failed ' + stream.status());
                const events = (await stream.text())
                    .trim()
                    .split('\n')
                    .map(line => JSON.parse(line));
                const output = events.find(e => e.type === 'session-finished')?.payload;
                assert.equal(output?.session.status, 'success', events.find(e => e.type === 'error')?.payload.message);
                const set = output.queryResultSets[0];
                assert.ok(set.resultSetId);
                const edit: ReportUpdateItem = {
                    id: randomUUID(),
                    tabId,
                    sourceTabId: original.tabId,
                    title: 'PR authors',
                    originalSql: original.sql,
                    sql: corrected,
                    executedSql: corrected,
                    results: [{ connectionId, tabId, sessionId, database, sql: corrected, rowCount: 3, resultSetId: set.resultSetId, setIndex: set.setIndex }],
                };
                await action('report.updates.save', { ...report, workId, baseRevision: draft.baseRevision, expectedDraftRevision: draft.draftRevision, items: [edit] });
                const items = reportHandoffOptions(edit, draft.bindings);
                assert.equal(items.length, 1);
                const handoff = await action<SqlHandoffPreview>('work.prepareSqlHandoff', { source: 'report', workId, report, items });
                assert.equal((await load()).latestRevision, report.revision);
                return handoff;
            }
            const handoff = await (fromReport ? reportHandoff() : workHandoff());
            assert.equal(handoff.chatId, chatId);
            assert.ok(handoff.evidence.sourceMessageId);
            assert.equal(handoff.evidence.items[0].result.sql, corrected);
            const { handoffId } = handoff;
            const { messageId } = await chat('Continue with this revised SQL.', chatId, handoffId);
            let status: ProposalResponse | undefined;
            for (let attempt = 0; attempt < 100; attempt++) {
                status = await action<ProposalResponse>('knowledge.getProposal', { handoffId, messageId, chatId });
                if (['ready', 'skipped', 'failed'].includes(status.status)) break;
                await wait(1500);
            }
            assert.equal(status?.status, 'ready', status?.error ?? status?.status);
            const proposal = status.proposals.find(p => p.payload.kind === 'metric') ?? status.proposals[0];
            assert.ok(proposal);
            assert.equal(proposal.payload.inferred, true);
            assert.equal(proposal.targets[0]?.id, knowledgeModelId);
            assert.deepEqual(await list(), baseline);
            const review = {
                id: proposal.id,
                knowledgeModelId,
                fileName: 'GitHub PR authors.md',
                includeSql: fromReport,
                contentText: [proposal.payload.definition, proposal.payload.conditions, proposal.payload.exceptions].filter(Boolean).join('\n\n'),
            };
            const preview = await action<ProposalPreview>('knowledge.previewProposal', review);
            assert.equal(preview.sql, fromReport ? corrected : null);
            assert.deepEqual(await list(), baseline);
            const save = { ...review, token: preview.token, expectedRevision: preview.expectedRevision, requestId: randomUUID() };
            await assert.rejects(action('knowledge.confirmProposal', { ...save, contentText: 'Substituted after preview' }), /409/);
            assert.deepEqual(await list(), baseline);
            const receipt = await action<ProposalReceipt>('knowledge.confirmProposal', save);
            assert.equal(receipt.revision, 1);
            assert.deepEqual(await action('knowledge.confirmProposal', save), receipt);
            assert.equal((await list()).sources.length, baseline.sources.length + 1);
            const version = await action<{ sqlExample: { sql: string } | null }>('knowledge.getVersion', receipt);
            assert.equal(version.sqlExample?.sql, fromReport ? corrected : undefined);
            const fresh = await chat(
                'How many GitHub PR authors did each repository have in the seven days ending December 1, 2026? Include every repository. Show the figures and sources.',
                randomUUID(),
            );
            const query = fresh.trace.calls
                .slice()
                .reverse()
                .find(call => ['sqlRunner', 'dory_run_readonly_sql'].includes(call.name));
            assert.ok(query, 'Expected an executed query');
            const rows = (query.output.previewRows ?? query.output.result) as Record<string, unknown>[];
            assert.deepEqual(
                rows.map(row => Number(Object.values(row).find(v => Number.isFinite(Number(v))))).sort((a, b) => b - a),
                [14, 4, 0],
            );
            const sql = String(query.input.sql);
            assert.match(sql, /count\s*\(\s*distinct/i);
            assert.match(sql, /2026-11-25|[- ]6 day/i);
            if (process.env.DORY_TRACE_KNOWLEDGE === '1')
                console.info(
                    JSON.stringify({
                        calls: fresh.trace.calls.map(c => [c.name, c.input.usedKnowledgeRefs, c.output.appliedKnowledge]),
                        events: fresh.events.map((e: { toolName: string; outputSummary?: Record<string, unknown> }) => [
                            e.toolName,
                            e.outputSummary?.sourceVersion,
                            e.outputSummary?.appliedKnowledge,
                        ]),
                    }),
                );
            const used = appliedFromEvents(fresh.events, fresh.workId);
            assert.ok(
                used.some(record => record.ref.endsWith('/' + receipt.sourceId) && record.sourceVersion === 1),
                'Expected a versioned adoption record on the actual successful SQL event',
            );
        } finally {
            await http.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    },
);

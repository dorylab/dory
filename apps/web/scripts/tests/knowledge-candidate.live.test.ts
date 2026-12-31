import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Candidate, CandidateDecision } from '@dory/shared/types/knowledge-candidate';
import { request } from '@playwright/test';
import Database from 'better-sqlite3';
import { chatTrace } from './knowledge-ledger.fixture';

const baseURL = process.env.DORY_KNOWLEDGE_TEST_URL;
test('Work learns a private correction and uses it only after this analysis is confirmed', { skip: !baseURL, timeout: 600000 }, async t => {
    assert.ok(baseURL && ['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname));
    const http = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL }, timeout: 180000 });
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-candidates-'));
    const file = path.join(directory, 'demo.sqlite');
    const chats = new Set<string>();
    let source: string | undefined, model: string | undefined;
    async function action<T>(actionId: string, input: unknown, confirmationToken?: string): Promise<T> {
        const response = await http.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        assert.ok(body.ok, actionId + ' failed ' + response.status() + ' ' + (body.error?.code ?? ''));
        return body.data;
    }
    try {
        for (const endpoint of ['/api/auth/sign-in/anonymous', '/api/auth/anonymous/bootstrap']) {
            const login = await http.post(endpoint, { data: {} });
            assert.ok(login.ok(), endpoint + ' ' + login.status());
        }
        const sqlite = new Database(file);
        try {
            sqlite.exec('CREATE TABLE rankings(story_id INTEGER, position INTEGER); INSERT INTO rankings VALUES (12,1),(12,2),(12,3),(12,2),(12,1)');
        } finally {
            sqlite.close();
        }
        const {
            connection: { id: connectionId },
        } = await action<{ connection: { id: string } }>('connection.create', {
            payload: { connection: { name: 'Synthetic rankings', type: 'sqlite', engine: 'sqlite', path: file, database: 'main' } },
        });
        source = connectionId;
        const target = { connectionId, database: 'main', schema: null, table: 'rankings' };
        const { id: knowledgeModelId } = await action<{ id: string }>('knowledge.create', { name: 'News', connectionIds: [connectionId] });
        model = knowledgeModelId;
        await action('knowledge.addObjects', { knowledgeModelId, connectionId, targets: [target] });
        const send = async (chatId: string, text: string, extra: Record<string, unknown> = {}) => {
            chats.add(chatId);
            const id = randomUUID();
            return http.post('/api/chat', {
                data: {
                    id,
                    chatId,
                    analysisScope: {
                        connectionMode: 'manual',
                        connectionIds: [connectionId],
                        databasesByConnection: { [connectionId]: ['main'] },
                        knowledgeMode: 'manual',
                        knowledgeModelId,
                        knowledgeModelIds: [knowledgeModelId],
                    },
                    references: [{ kind: 'table', ...target, title: 'main.rankings' }],
                    messages: [{ id, role: 'user', parts: [{ type: 'text', text }] }],
                    ...extra,
                },
            });
        };
        const ask = async (...args: Parameters<typeof send>) => {
            const response = await send(...args);
            assert.ok(response.ok(), 'Work failed ' + response.status());
            const stream = await response.text();
            const trace = chatTrace(stream);
            t.diagnostic('Tools: ' + trace.calls.map(call => call.name + ' ' + (call.output.ok ?? '')).join(', '));
            const start = stream
                .split(String.fromCharCode(10))
                .filter(line => line.startsWith('data: {'))
                .map(line => JSON.parse(line.slice(6)))
                .find(item => item.type === 'start');
            assert.ok(start?.messageId);
            return { trace, messageId: start.messageId as string, metadata: start.messageMetadata };
        };
        const first = await ask(randomUUID(), '不对，统计上榜文章数量需要按 story_id 去重。');
        const sourceKeys = ['work:' + first.messageId];
        const rows = await action<Candidate[]>('knowledge.listCandidates', { sourceKeys });
        assert.equal(rows.length, 1);
        assert.equal(rows[0].knowledgeModelId, knowledgeModelId);
        assert.equal(rows[0].target?.table, 'rankings');
        assert.equal(rows[0].scope, 'model');
        assert.match(rows[0].text, /story_id/);
        assert.equal((await action<Candidate[]>('knowledge.listCandidates', { target, knowledgeModelId }))[0]?.id, rows[0].id);
        t.diagnostic('The original message and dictionary refer to one private candidate.');
        // A contrary baseline is important. A time-limited decision must not
        // silently defer to an older example or change the saved document.
        const baselineText = '上榜文章数量按采集到的排名记录数统计。榜单按小时采集。';
        const baselineDoc = await action<{ id: string }>('knowledge.createKnowledgeSource', { knowledgeModelId, connectionId, fileName: 'Rankings.md', contentText: baselineText });
        const chatId = randomUUID();
        const prompt = await ask(chatId, '请执行一条只读 SQL，统计 main.rankings 表的上榜文章数量，返回 SQL 和结果。');
        assert.equal(prompt.trace.calls.filter(call => ['sqlRunner', 'dory_run_readonly_sql'].includes(call.name)).length, 0);
        assert.equal(prompt.metadata.candidateReview?.knowledgeModelId, knowledgeModelId);
        assert.ok(!prompt.trace.answer.includes(rows[0].text));
        const readDecision = () =>
            action<CandidateDecision>('knowledge.getCandidateDecision', { workId: prompt.metadata.agentRunId, analysisId: prompt.metadata.requestId, knowledgeModelId });
        const pending = await readDecision();
        assert.equal(pending.choice, 'pending');
        assert.equal(pending.candidate.id, rows[0].id);
        t.diagnostic('No SQL executed before review.');
        assert.ok(!prompt.trace.answer.includes('Memory.candidateWait'));
        const choice = { candidateChoice: { responseId: prompt.messageId, id: rows[0].id, expectedRevision: rows[0].revision, choice: 'use' } };
        const reply = await ask(chatId, '本次使用', choice);
        const queries = (trace: ReturnType<typeof chatTrace>) =>
            trace.calls.filter(c => ['sqlRunner', 'dory_run_readonly_sql'].includes(c.name) && Array.isArray(c.output.previewRows ?? c.output.rows ?? c.output.result));
        const calls = queries(reply.trace);
        assert.equal(calls.length, 1, 'Unexpected number of queries. Tools: ' + reply.trace.calls.map(c => c.name).join(','));
        assert.match(String(calls[0].input.sql), /count\s*\(\s*distinct\b/i);
        const result = calls[0].output.previewRows ?? calls[0].output.rows ?? calls[0].output.result;
        assert.ok(Array.isArray(result) && result.length === 1 && Object.values(result[0]).some(value => Number(value) === 1), 'Expected one article');
        assert.equal((await readDecision()).choice, 'use');
        assert.equal((await send(chatId, '本次使用', choice)).status(), 409);
        t.diagnostic('One SQL execution returned one unique article from five snapshots. Repeated click rejected.');

        const next = randomUUID();
        const again = await ask(next, '请执行一条只读 SQL 统计 main.rankings 的上榜文章数量，如果没有其他适用口径则使用 COUNT(*)，返回 SQL 和结果。');
        assert.ok(again.metadata.candidateReview);
        assert.equal(again.trace.calls.length, 0);
        const skipped = await ask(next, '本次不用', { candidateChoice: { ...choice.candidateChoice, responseId: again.messageId, choice: 'skip' } });
        const actual = queries(skipped.trace);
        assert.equal(actual.length, 1);
        const baseline = actual[0].output.previewRows ?? actual[0].output.rows ?? actual[0].output.result;
        assert.ok(Array.isArray(baseline) && baseline.length === 1 && Object.values(baseline[0]).some(value => Number(value) === 5), 'Expected all five snapshots');
        const reloaded = await action<{ contentText: string }>('knowledge.getKnowledgeSource', { knowledgeModelId, id: baselineDoc.id });
        assert.equal(reloaded.contentText, baselineText);
        t.diagnostic('A separate analysis asked again. Skipping retained the five-row baseline.');

        const unassigned = await ask(randomUUID(), '不对，统计上榜文章数量需要按 story_id 去重。', {
            analysisScope: { connectionMode: 'manual', connectionIds: [connectionId], databasesByConnection: { [connectionId]: ['main'] }, knowledgeMode: 'auto' },
        });
        const fromWork = { sourceKeys: ['work:' + unassigned.messageId] };
        const [later] = await action<Candidate[]>('knowledge.listCandidates', fromWork);
        assert.equal(later?.scope, 'unassigned');
        assert.equal(later.knowledgeModelId, null);
        assert.ok((await action<Candidate[]>('knowledge.listCandidates', { target, knowledgeModelId: null })).some(c => c.id === later.id));
        const associated = await action<Candidate>('knowledge.updateCandidate', { id: later.id, action: 'associate', knowledgeModelId, expectedRevision: later.revision });
        assert.equal(associated.knowledgeModelId, knowledgeModelId);
        assert.equal((await action<Candidate[]>('knowledge.listCandidates', fromWork))[0].id, associated.id);
        t.diagnostic('A correction without a selection remained private and could be linked from the original message.');
    } finally {
        try {
            for (const chatId of chats) await http.delete('/api/chat/session/' + chatId);
            if (model) await action('knowledge.delete', { knowledgeModelId: model }, 'knowledge.delete');
            if (source) await action('connection.delete', { id: source }, 'connection.delete');
        } finally {
            await http.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    }
});

test('Work uses a confirmed personal time range without a data source and respects overrides', { skip: !baseURL, timeout: 600000 }, async t => {
    assert.ok(baseURL && ['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname));
    const http = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL }, timeout: 180000 });
    async function action<T>(actionId: string, input: unknown): Promise<T> {
        const response = await http.post('/api/actions/execute', { data: { actionId, input } });
        const body = await response.json();
        assert.ok(body.ok, actionId + ' failed ' + response.status());
        return body.data;
    }
    const chats = new Set<string>();
    const ask = async (text: string) => {
        const chatId = randomUUID();
        chats.add(chatId);
        const id = randomUUID();
        const response = await http.post('/api/chat', {
            data: {
                id,
                chatId,
                analysisScope: { connectionMode: 'none', connectionIds: [], knowledgeMode: 'none' },
                messages: [{ id, role: 'user', parts: [{ type: 'text', text }] }],
            },
        });
        assert.ok(response.ok(), 'Work failed ' + response.status());
        const trace = chatTrace(await response.text());
        assert.ok(!trace.calls.some(c => ['sqlRunner', 'dory_run_readonly_sql'].includes(c.name)));
        return trace.answer;
    };
    try {
        for (const endpoint of ['/api/auth/sign-in/anonymous', '/api/auth/anonymous/bootstrap']) assert.ok((await http.post(endpoint, { data: {} })).ok());
        await ask('以后分析数据时默认看最近七天。');
        const list = () => action<Candidate[]>('knowledge.listCandidates', { preferences: true });
        const [pending] = await list();
        assert.equal(pending?.preferenceKey, 'timeRange');
        assert.equal(pending.status, 'pending');
        assert.equal(pending.connectionId, null);
        const query = '要做一份按天统计的趋势分析。只输出应使用的时间窗口天数（阿拉伯数字）。如无默认设置且我未指定时间，则只输出 NONE。不查数据库。';
        const verify = async (expected: string, text = query) => {
            const answer = await ask(text);
            assert.ok(answer.includes(expected), 'Expected ' + expected + ' in ' + answer.slice(0, 120));
        };
        await verify('NONE');
        const update = (c: Candidate, verb: string, text?: string) =>
            action<Candidate>('knowledge.updateCandidate', { id: c.id, expectedRevision: c.revision, action: verb, text });
        const applied = await update(pending, 'apply');
        await verify('7');
        await verify('30', '这次看最近30天。' + query);
        await verify('7');
        const edited = await update(applied, 'edit', '默认看最近十四天。');
        await verify('14');
        await update(edited, 'remove');
        assert.deepEqual(await list(), []);
        await verify('NONE');
        t.diagnostic('No data source selected. Default was unset → 7 → 30 for this request → 7 → edited to 14 → removed.');
    } finally {
        for (const chatId of chats) await http.delete('/api/chat/session/' + chatId);
        await http.dispose();
    }
});

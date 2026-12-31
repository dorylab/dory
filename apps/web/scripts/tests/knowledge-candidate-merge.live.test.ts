import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Candidate } from '@dory/shared/types/knowledge-candidate';
import type { MergePreview, MergeReceipt, MergeTarget } from '@dory/shared/types/knowledge-candidate-merge';
import { request } from '@playwright/test';
import Database from 'better-sqlite3';

const baseURL = process.env.DORY_KNOWLEDGE_TEST_URL;

test('a captured Work correction is merged by the configured model into only the selected knowledge base', { skip: !baseURL, timeout: 600000 }, async t => {
    assert.ok(baseURL && ['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname));
    const http = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL }, timeout: 180000 });
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-merge-'));
    const file = path.join(directory, 'stories.sqlite');
    const chatId = randomUUID();
    const models: string[] = [];
    let source: string | undefined;
    type Document = { id: string; fileName: string; contentText: string; currentRevision: number };
    async function action<T>(actionId: string, input: unknown, confirmationToken?: string): Promise<T> {
        const response = await http.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        assert.ok(body.ok, [actionId, response.status(), body.code, String(body.message ?? '').slice(0, 160)].join(' '));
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
        for (const name of ['News', 'Operations']) {
            const { id: knowledgeModelId } = await action<{ id: string }>('knowledge.create', { name, connectionIds: [connectionId] });
            models.push(knowledgeModelId);
            await action('knowledge.addObjects', { knowledgeModelId, connectionId, targets: [target] });
        }
        const [news, ops] = models;
        const id = randomUUID();
        const response = await http.post('/api/chat', {
            data: {
                id,
                chatId,
                analysisScope: {
                    connectionMode: 'manual',
                    connectionIds: [connectionId],
                    databasesByConnection: { [connectionId]: ['main'] },
                    knowledgeMode: 'manual',
                    knowledgeModelId: news,
                    knowledgeModelIds: [news],
                },
                references: [{ kind: 'table', ...target, title: 'main.rankings' }],
                messages: [{ id, role: 'user', parts: [{ type: 'text', text: '不对，统计上榜文章数量需要按 story_id 去重。' }] }],
            },
        });
        assert.ok(response.ok(), 'Work failed ' + response.status());
        const stream = await response.text();
        const start = stream
            .split('\n')
            .filter(line => line.startsWith('data: {'))
            .map(line => JSON.parse(line.slice(6)))
            .find(item => item.type === 'start');
        assert.ok(start?.messageId);
        const pending = () => action<Candidate[]>('knowledge.listCandidates', { sourceKeys: ['work:' + start.messageId] });
        const rows = await pending();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].knowledgeModelId, news);
        assert.equal(rows[0].kind, 'business');
        t.diagnostic('One private candidate from the original Work was captured.');
        const original = '新闻口径：使用新闻日报中的文章总数。';
        const unchanged = '保留原始发布时间作为排序依据。';
        const before = unchanged + '\n\n运营口径：统计上榜文章数量时按记录行数计数。';
        const create = (knowledgeModelId: string, contentText: string) =>
            action<Document>('knowledge.createKnowledgeSource', { knowledgeModelId, connectionId, fileName: 'Rankings.md', contentText });
        const read = (knowledgeModelId: string, id: string) => action<Document>('knowledge.getKnowledgeSource', { knowledgeModelId, id });
        const first = await create(news, original);
        const second = await create(ops, before);
        const ref = { id: rows[0].id, revision: rows[0].revision };
        const options = await action<MergeTarget[]>('knowledge.candidateTargets', ref);
        for (const model of models) assert.ok(options.some(item => item.id === model && item.documents.length === 1));
        const selection = { ...ref, knowledgeModelId: ops, sourceId: second.id, fileName: second.fileName };
        const preview = await action<MergePreview>('knowledge.previewCandidateMerge', selection);
        assert.equal(preview.previousText, before);
        assert.equal(preview.expectedRevision, second.currentRevision);
        assert.equal(preview.manual, false, 'The configured model did not return a usable structured merge.');
        assert.ok(preview.contentText.includes(unchanged));
        assert.match(preview.contentText, /story_id/i);
        assert.ok(!preview.contentText.includes(original));
        assert.equal((await read(ops, second.id)).contentText, before);
        assert.equal((await pending()).length, 1);
        t.diagnostic('A structured merge preserved the unaffected paragraph. Preview left both the candidate and the document intact.');
        const finalText = preview.contentText + '\n\n运营团队确认。';
        const payload = { ...selection, expectedRevision: preview.expectedRevision, token: preview.token, contentText: finalText, requestId: randomUUID() };
        const confirm = () => action<MergeReceipt>('knowledge.confirmCandidateMerge', payload);
        const saved = await confirm();
        assert.deepEqual(await confirm(), saved);
        assert.equal(saved.revision, second.currentRevision + 1);
        assert.equal(saved.knowledgeModelId, ops);
        assert.equal(saved.sourceId, second.id);
        assert.equal((await read(news, first.id)).contentText, original);
        const latest = await read(ops, second.id);
        assert.equal(latest.contentText, finalText);
        assert.equal(latest.currentRevision, saved.revision);
        assert.equal((await pending()).length, 0);
        t.diagnostic('Two submissions created one revision in Operations. The source document stayed unchanged.');
    } finally {
        try {
            if (source) await http.delete('/api/chat/session/' + chatId);
            for (const knowledgeModelId of models) await action('knowledge.delete', { knowledgeModelId }, 'knowledge.delete');
            if (source) await action('connection.delete', { id: source }, 'connection.delete');
        } finally {
            await http.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    }
});

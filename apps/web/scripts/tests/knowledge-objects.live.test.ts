import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createMCPClient } from '@ai-sdk/mcp';
import { request } from '@playwright/test';
import Database from 'better-sqlite3';
import type { ObjectDocument } from '@dory/shared/types/knowledge-object';
import { chatTrace, type Trace } from './knowledge-ledger.fixture';

const baseURL = process.env.DORY_KNOWLEDGE_TEST_URL;
const question =
    '请按当前知识库 main.orders 表说明的销售额业务口径，用当前连接和 main 数据库执行一条只读聚合 SQL，计算全部订单的销售额总计。请直接回复 SQL 和金额，无需新建标签页。';
const units = '实付和退款字段均以元为单位，原值无需换算。';
const policies = {
    finance: '财务核算标准。销售额为实付金额合计减去退款金额合计。实付字段为 paid_amount，退款字段为 refund_amount。' + units,
    operations: '运营统计标准。销售额只计算所有订单的实付金额 paid_amount 合计，退款不作扣减。' + units,
    revised: '新版运营标准。销售额为所有订单的实付金额 paid_amount 减去退款金额 refund_amount 后的合计。' + units,
};

type Policy = keyof typeof policies;
type Tool = Trace['calls'][number];
type Model = { id: string; name: string };

function verifyTurn(stream: string, policy: Policy, expected: number, diagnostic: (message: string) => void) {
    const events = stream
        .split('\n')
        .filter(line => line.startsWith('data: {'))
        .map(line => JSON.parse(line.slice(6)));
    assert.ok(!events.some(event => event.type === 'error'), 'Work returned a stream error');
    const references = events.filter(event => event.type === 'data-memory').flatMap(event => event.data?.references ?? []);
    assert.ok(
        references.some(ref => ref.excerpt?.includes(policies[policy])),
        'Work must report the selected object document',
    );
    for (const other of Object.values(policies)) if (other !== policies[policy]) assert.ok(!stream.includes(other), 'Another definition appeared in the response');
    const trace = chatTrace(stream);
    const totals = (call: Tool) => {
        const rows = call.output.previewRows ?? call.output.result ?? call.output.rows;
        return Array.isArray(rows) && rows.length === 1
            ? Object.values(rows[0] ?? {})
                  .map(Number)
                  .filter(n => Number.isFinite(n) && Math.abs(n) <= 1000)
            : [];
    };
    const queries = trace.calls.filter(c => c.name === 'sqlRunner');
    for (const query of queries) {
        // Print only allowlisted SQL tokens and small numbers from the synthetic table.
        const shape = String(query.input.sql).match(/\b(?:SELECT|SUM|AVG|COALESCE|CAST|ROUND|FROM|orders|paid_amount|refund_amount|WHERE|CASE|WHEN|THEN|ELSE|END)\b|[-+*/()]/giu);
        diagnostic(policy + ' SQL: ' + (shape ?? []).join(' ') + ' → ' + (totals(query).join(', ') || 'no result'));
    }
    const call = queries.find(query => totals(query).includes(expected));
    assert.ok(call, 'Expected an executed sales total of ' + expected + ', received no matching output in ' + queries.length + ' SQL attempts');
    const sql = String(call.input.sql);
    assert.ok(/\bsum\s*\(/iu.test(sql) && /\borders\b/iu.test(sql) && /\bpaid_amount\b/iu.test(sql), 'Expected an aggregate over orders.paid_amount');
    assert.equal(/\brefund_amount\b/iu.test(sql), policy !== 'operations', 'SQL did not follow the selected refund policy');
    assert.ok(new RegExp('(?:^|[^0-9])' + expected + '(?:$|[^0-9])').test(trace.answer), 'Answer is missing the executed amount');
    return sql;
}

// The server supplies the model. Use only a disposable local server. Never read
// the browser profile or forward its credentials to an external model provider.
test('Work and MCP isolate two definitions of sales on one table and use the latest confirmed revision', { skip: !baseURL, timeout: 600000 }, async t => {
    assert.ok(baseURL && ['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname));
    const http = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL }, timeout: 90000 });
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-object-agent-'));
    const file = path.join(directory, 'sales.sqlite');
    const modelIds: string[] = [];
    let source: string | undefined;
    let tokenId: string | undefined;
    let client: Awaited<ReturnType<typeof createMCPClient>> | undefined;
    async function action<T>(actionId: string, input: unknown, confirmationToken?: string): Promise<T> {
        const response = await http.post('/api/actions/execute', { data: { actionId, input, confirmationToken } });
        const body = await response.json();
        assert.ok(body.ok, actionId + ' failed (HTTP ' + response.status() + ')');
        return body.data;
    }
    try {
        for (const endpoint of ['/api/auth/sign-in/anonymous', '/api/auth/anonymous/bootstrap']) {
            const login = await http.post(endpoint, { data: {} });
            assert.ok(login.ok(), endpoint + ' ' + login.status());
        }
        const sqlite = new Database(file);
        try {
            sqlite.exec('CREATE TABLE orders(id INTEGER PRIMARY KEY, paid_amount INTEGER, refund_amount INTEGER); INSERT INTO orders VALUES (1,100,20),(2,80,0)');
        } finally {
            sqlite.close();
        }
        const { connection } = await action<{ connection: { id: string } }>('connection.create', {
            payload: { connection: { name: 'Synthetic shop', type: 'sqlite', engine: 'sqlite', path: file, database: 'main' } },
        });
        source = connection.id;
        const target = { connectionId: connection.id, database: 'main', schema: null, table: 'orders' };
        async function save(knowledgeModelId: string, policy: Policy, expectedRevision: number | null) {
            const doc = await action<ObjectDocument>('knowledge.saveObjectDocument', { target, knowledgeModelId, expectedRevision, contentText: policies[policy] });
            assert.equal(doc.revision, (expectedRevision ?? 0) + 1);
            return doc;
        }
        async function seed(name: string, policy: Policy) {
            const model = await action<Model>('knowledge.create', { name, connectionIds: [connection.id] });
            modelIds.push(model.id);
            await action('knowledge.addObjects', { connectionId: connection.id, knowledgeModelId: model.id, targets: [target] });
            return save(model.id, policy, null);
        }
        const finance = await seed('Finance', 'finance');
        const operations = await seed('Operations', 'operations');
        assert.notEqual(finance.sourceId, operations.sourceId);
        const submit = (id: string, chatId: string, knowledgeModelId?: string) =>
            http.post('/api/chat', {
                timeout: 180000,
                data: {
                    id,
                    chatId,
                    analysisScope: {
                        connectionMode: 'manual',
                        connectionIds: [connection.id],
                        databasesByConnection: { [connection.id]: ['main'] },
                        ...(knowledgeModelId ? { knowledgeMode: 'manual', knowledgeModelId, knowledgeModelIds: [knowledgeModelId] } : { knowledgeMode: 'auto' }),
                    },
                    references: [{ kind: 'table', ...target, title: 'main.orders' }],
                    messages: [{ id, role: 'user', parts: [{ type: 'text', text: question }] }],
                },
            });
        const firstId = randomUUID();
        const firstChat = randomUUID();
        const pending = await submit(firstId, firstChat);
        assert.equal(pending.status(), 409, 'Expected a knowledge choice before any SQL');
        const choice = await pending.json();
        assert.equal(choice.error, 'CHAT_KNOWLEDGE_REQUIRED');
        assert.equal(choice.messageId, firstId);
        assert.deepEqual(choice.choices.map((item: Model) => item.name).sort(), ['Finance', 'Operations']);
        assert.ok(modelIds.every(id => choice.choices.some((item: Model) => item.id === id)));
        assert.ok(!Object.values(policies).some(text => JSON.stringify(choice).includes(text)));
        t.diagnostic('Ambiguous request stopped before execution. Two knowledge bases offered.');
        async function check(doc: ObjectDocument, policy: Policy, expected: number, id = randomUUID(), chatId = randomUUID()) {
            const response = await submit(id, chatId, doc.knowledgeModelId);
            assert.ok(response.ok(), 'Selected Work request failed (HTTP ' + response.status() + ')');
            const sql = verifyTurn(await response.text(), policy, expected, message => t.diagnostic(message));
            t.diagnostic(policy + ' revision ' + doc.revision + ' applied. Executed sales total = ' + expected + '.');
            return sql;
        }
        const credentials = await http.post('/api/mcp/tokens', {
            data: { name: 'Synthetic sales validation', scopes: ['read', 'connections:read', 'query:read', 'analysis:run', 'assets:read', 'knowledge:read'] },
        });
        assert.equal(credentials.status(), 201);
        const { data } = await credentials.json();
        tokenId = data.record.id;
        client = await createMCPClient({ transport: { type: 'http', url: new URL('/api/mcp', baseURL).href, headers: { Authorization: 'Bearer ' + data.token } } });
        async function tool(name: string, args: Record<string, unknown>) {
            assert.ok(client);
            const output = (await client.callTool({ name, arguments: args })) as { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { text?: string }[] };
            assert.ok(!output.isError, name + ' returned an error');
            return output.structuredContent ?? JSON.parse(output.content?.[0]?.text ?? '{}');
        }
        const readMcp = async (workId?: string) => {
            const result = await tool('dory_read_memory', { workId, connectionId: connection.id, target: { database: 'main', table: 'orders' } });
            return result.documents as { knowledgeModelId: string | null; revision: number; markdown: string }[];
        };
        const externalWork = async (doc: ObjectDocument) => {
            const run = await tool('dory_create_work', { connectionId: connection.id, knowledgeModelId: doc.knowledgeModelId, title: 'Synthetic sales validation' });
            assert.ok(typeof run.workId === 'string');
            return run.workId as string;
        };
        async function verifyMcp(workId: string, doc: ObjectDocument) {
            const documents = await readMcp(workId);
            assert.equal(documents.length, 1);
            assert.ok(
                documents[0].knowledgeModelId === doc.knowledgeModelId && documents[0].markdown === doc.contentText && documents[0].revision === doc.revision,
                'Expected the selected revision through MCP',
            );
        }
        assert.equal((await readMcp()).length, 0);
        const financeWork = await externalWork(finance);
        const operationsWork = await externalWork(operations);
        await verifyMcp(financeWork, finance);
        await verifyMcp(operationsWork, operations);
        t.diagnostic('Unscoped MCP omitted object documents. Both scoped reads matched exactly.');
        await check(finance, 'finance', 160, firstId, firstChat);
        const priorSQL = await check(operations, 'operations', 180);
        const revised = await save(operations.knowledgeModelId, 'revised', operations.revision);
        assert.equal(revised.sourceId, operations.sourceId);
        await verifyMcp(operationsWork, revised);
        await verifyMcp(financeWork, finance);
        t.diagnostic('MCP read the updated operations revision. The finance document was unchanged.');
        const updatedSQL = await check(revised, 'revised', 160);
        assert.notEqual(priorSQL, updatedSQL);
    } finally {
        try {
            await client?.close();
            if (tokenId) await http.delete('/api/mcp/tokens/' + tokenId);
            for (const knowledgeModelId of modelIds) await action('knowledge.delete', { knowledgeModelId }, 'knowledge.delete');
            if (source) await action('connection.delete', { id: source }, 'connection.delete');
        } finally {
            await http.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    }
});

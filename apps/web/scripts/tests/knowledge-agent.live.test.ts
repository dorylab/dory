import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createMCPClient } from '@ai-sdk/mcp';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { request } from '@playwright/test';
import { generateText, stepCountIs } from 'ai';
import { chatTrace, verify, type Trace, type Citation, seedKnowledgeLedger } from './knowledge-ledger.fixture';

const baseURL = process.env.DORY_KNOWLEDGE_TEST_URL;
const question = 'What is the total recognized revenue under our current policy? Give the amount and cite the source documents and queries used, including their versions.';
function readMcpOutput(output: unknown): Record<string, unknown> {
    const result = output as { structuredContent?: Record<string, unknown>; content?: { text?: string }[] };
    return result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? '{}');
}

async function externalAgent(url: string, token: string, prompt: string, selection: { connectionId: string; knowledgeModelId: string }): Promise<Trace> {
    const client = await createMCPClient({ transport: { type: 'http', url: new URL('/api/mcp', url).href, headers: { Authorization: 'Bearer ' + token } } });
    try {
        const tools = await client.tools();
        const created = await client.callTool({ name: 'dory_create_work', arguments: { ...selection, userQuestion: prompt } });
        assert.ok(!created.isError, 'Expected a Work bound to the selected policy');
        const { workId } = readMcpOutput(created);
        assert.ok(typeof workId === 'string');
        const model = createOpenAICompatible({
            name: 'knowledge-acceptance',
            apiKey: process.env.DORY_AI_API_KEY,
            baseURL: process.env.DORY_AI_API_URL ?? process.env.DORY_AI_URL!,
        })(process.env.DORY_AI_MODEL!);
        const run = await generateText({
            model,
            tools,
            stopWhen: stepCountIs(16),
            system: await readFile(new URL('../../../../skills/dory/SKILL.md', import.meta.url), 'utf8'),
            prompt: `Use the existing Work with workId ${workId} and the selected knowledge base ${selection.knowledgeModelId}. Supply this workId to subsequent tools. ${prompt}`,
        });
        return {
            answer: run.text,
            calls: run.steps.flatMap(step => step.toolResults.map(r => ({ name: r.toolName, input: r.input as Record<string, unknown>, output: readMcpOutput(r.output) }))),
        };
    } finally {
        await client.close();
    }
}

// Run against an explicitly selected disposable local Dory server. Each run creates
// a fresh guest workspace so parallel clients have the same isolated data and policy.
test('real chat and external MCP agents apply a changed refund policy to the same ledger', { skip: !baseURL, timeout: 600_000 }, async () => {
    assert.ok(baseURL && ['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname));
    const mcpURL = process.env.DORY_KNOWLEDGE_TEST_MCP_URL ?? baseURL;
    assert.ok(['127.0.0.1', 'localhost'].includes(new URL(mcpURL).hostname));
    const http = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL } });
    const directory = await mkdtemp(path.join(os.tmpdir(), 'dory-knowledge-agent-'));
    const file = path.join(directory, 'ledger.sqlite');
    let tokenId: string | undefined;
    let principalId: string | undefined;
    try {
        const { action, connection, knowledgeModelId, shared, document, query } = await seedKnowledgeLedger(http, file);
        const credentials = await http.post('/api/mcp/tokens', {
            data: { name: 'Knowledge acceptance', scopes: ['read', 'query:read', 'analysis:run', 'knowledge:read', 'assets:read', 'tabs:write'] },
        });
        assert.equal(credentials.status(), 201);
        const { data } = await credentials.json();
        tokenId = data.record.id;
        const refs = [`dory://knowledge/${knowledgeModelId}/sources/${document.id}`, `dory://knowledge/${knowledgeModelId}/queries/${query.id}`];
        const { connection: other } = await action('connection.create', {
            payload: { connection: { name: 'Operations', type: 'sqlite', engine: 'sqlite', database: 'main', path: file } },
        });
        const service = await http.post('/api/mcp/service-accounts', { data: { name: 'Operations reader', allowedConnectionIds: [other.id] } });
        assert.equal(service.status(), 201);
        const { data: restricted } = await service.json();
        principalId = restricted.principal.id;
        const reader = await createMCPClient({ transport: { type: 'http', url: new URL('/api/mcp', mcpURL).href, headers: { Authorization: 'Bearer ' + restricted.token } } });
        try {
            const found = await reader.callTool({ name: 'dory_search_assets', arguments: { query: 'recognized revenue', kinds: ['verified_query', 'knowledge_source'] } });
            assert.ok(!found.isError);
            const payload = readMcpOutput(found);
            assert.deepEqual(payload.assets, []);
            for (const ref of refs) {
                const read = await reader.callTool({ name: 'dory_read_asset', arguments: { ref } });
                assert.equal(read.isError, true);
            }
        } finally {
            await reader.close();
        }
        async function internal(prompt: string) {
            const id = randomUUID();
            const response = await http.post('/api/chat', {
                timeout: 240_000,
                data: {
                    id,
                    chatId: randomUUID(),
                    analysisScope: { connectionMode: 'manual', connectionIds: [connection.id], knowledgeMode: 'manual', knowledgeModelIds: [knowledgeModelId] },
                    messages: [{ id, role: 'user', parts: [{ type: 'text', text: prompt }] }],
                },
            });
            assert.ok(response.ok(), 'chat HTTP ' + response.status());
            return chatTrace(await response.text());
        }
        const policyQuestion = 'How does our recognized revenue policy treat pending transactions? Explain the definition and cite the applicable policy.';
        const policyTraces = await Promise.all([internal(policyQuestion), externalAgent(mcpURL, data.token, policyQuestion, shared)]);
        for (const trace of policyTraces) {
            const read = trace.calls.find(call => ['dory_read_asset', 'read_asset'].includes(call.name) && (call.output.citation as Citation)?.ref === refs[0]);
            assert.ok(read, 'Expected a policy read from the selected knowledge base');
            assert.ok(!trace.calls.some(call => ['sqlRunner', 'dory_run_readonly_sql'].includes(call.name)));
            assert.ok(trace.answer.includes(document.id), 'Expected a policy citation');
        }
        const previous = new Map<string, { sql: string; revision: string }>();
        for (const amount of [207, 188]) {
            if (amount === 188)
                await action('knowledge.updateKnowledgeSource', {
                    ...shared,
                    id: document.id,
                    contentText:
                        'Recognized revenue is measured using the linked ledger query. All dollars are positive magnitudes. Add transactions with kind sale and deduct both kind credit and kind pending.',
                });
            const results = await Promise.allSettled(
                Object.entries({
                    chat: () => internal(question),
                    mcp: () => externalAgent(mcpURL, data.token, `Connection ID ${connection.id}. Database main. ${question}`, shared),
                }).map(async ([name, run]) => {
                    const trace = await run();
                    const checked = verify(trace, amount, refs);
                    console.info(name, amount, checked);
                    if (previous.has(name)) {
                        assert.notEqual(checked.revision, previous.get(name)?.revision);
                        assert.notEqual(checked.sql, previous.get(name)?.sql);
                    }
                    previous.set(name, checked);
                }),
            );
            const failures = results.filter(result => result.status === 'rejected');
            if (failures.length)
                throw new AggregateError(
                    failures.map(result => result.reason),
                    failures.map(result => String(result.reason)).join('\n'),
                );
        }
    } finally {
        if (principalId) await http.delete('/api/mcp/service-accounts/' + principalId);
        if (tokenId) await http.delete('/api/mcp/tokens/' + tokenId);
        await http.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});

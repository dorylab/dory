import assert from 'node:assert/strict';
import test from 'node:test';
import type { DBService } from '@dory/database';
import { knowledgeCancelled, knowledgeChoiceFetch } from '@/lib/chat-context/knowledge-choice';
import { knowledgeChoices, knowledgeHistoryStart, requiresBusinessDefinition, singleKnowledgeScope } from '@/lib/server/knowledge-selection';
import { allowsKnowledgeModel, resolveKnowledgeAccess } from '@/lib/server/knowledge-access';

test('metadata queries stay on the connection, business questions need an explicit, authorized definition', async () => {
    const sources = ['a', 'b'];
    let metadataReads = 0;
    const db = {
        knowledge: {
            listModels: async () => {
                metadataReads++;
                return [
                    { id: 'finance', name: 'Finance', dataSources: [{ connectionId: 'a' }] },
                    { id: 'ops', name: 'Ops', dataSources: [{ connectionId: 'a' }] },
                    { id: 'other', name: 'Other', dataSources: [{ connectionId: 'b' }] },
                    { id: 'blocked', name: 'Secret', dataSources: [{ connectionId: 'a' }, { connectionId: 'secret' }] },
                ];
            },
        },
    } as unknown as DBService;
    const eligible = {
        organizationId: 'org',
        scope: { connectionIds: sources, knowledgeMode: 'auto' as const },
        allowed: sources,
        tableConnections: ['a'],
        question: '上个月销售额是多少？',
    };
    for (const text of [
        '列出 orders 的字段',
        '不对，统计上榜文章数量需要按 story_id 去重。',
        'Actually, revenue should exclude refunds.',
        'sales 里有多少个字段？',
        'How many columns are in sales?',
        'Show sales columns',
        'Show the DDL for orders',
        '使用 SUM(paid_amount) 计算销售额',
    ]) {
        assert.deepEqual(await knowledgeChoices(db, { ...eligible, question: text }), []);
    }
    for (const text of ['上个月销售额是多少？', '请按销售额口径重新统计订单数', 'Show sales from last month', '注文の売上', '¿Cuáles fueron las ventas?'])
        assert.equal(requiresBusinessDefinition(text), true);
    assert.deepEqual(await knowledgeChoices(db, { ...eligible, scope: { connectionIds: sources, knowledgeMode: 'none' } }), []);
    const chosen = { connectionIds: sources, knowledgeMode: 'manual' as const, knowledgeModelIds: ['ops'] };
    assert.deepEqual(await knowledgeChoices(db, { ...eligible, scope: chosen }), []);
    assert.equal(metadataReads, 0);
    assert.deepEqual(
        (await knowledgeChoices(db, eligible)).map(m => m.id),
        ['finance', 'ops'],
    );
    assert.deepEqual(
        (await knowledgeChoices(db, { ...eligible, scope: chosen, inherited: true })).map(m => m.id),
        ['ops'],
    );
    assert.deepEqual(await knowledgeChoices(db, { ...eligible, allowed: ['b'] }), []);
    for (const input of [eligible.scope, { ...chosen, knowledgeModelIds: ['finance', 'ops'] }]) {
        const access = resolveKnowledgeAccess(singleKnowledgeScope(input), sources);
        assert.equal(access.disabled, true);
        assert.equal(allowsKnowledgeModel(access, 'ops'), false);
    }
    const access = resolveKnowledgeAccess(singleKnowledgeScope(chosen), sources);
    assert.equal(allowsKnowledgeModel(access, 'ops'), true);
    assert.equal(allowsKnowledgeModel(access, 'finance'), false);
});

test('a later scope change drops old responses, even after switching back to an earlier knowledge base', () => {
    const turn = (knowledgeContext: string) => [{ role: 'user', metadata: { knowledgeContext } }, { role: 'assistant' }];
    const history = [...turn('finance'), ...turn('ops'), ...turn('finance')];
    assert.equal(knowledgeHistoryStart(history, 'finance'), 4);
    assert.equal(knowledgeHistoryStart(history, 'revoked'), 6);
    assert.equal(knowledgeHistoryStart([{ role: 'user' }, { role: 'assistant' }], 'ops'), 2);
});

test('Work replays the same message once with the chosen base, preserving references and SQL scope', async () => {
    const draft = {
        chatId: 'same',
        requestMessageId: 'user-1',
        messages: [{ id: 'user-1', parts: [{ type: 'text', text: 'How much revenue?' }] }],
        references: [{ kind: 'table', table: 'orders' }],
        analysisScope: { knowledgeMode: 'auto', connectionIds: ['a'] },
    };
    const requests: unknown[] = [];
    const request: typeof fetch = async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        requests.push(body);
        if (body.analysisScope.knowledgeMode === 'manual') return new Response('ok');
        return Response.json({ error: 'CHAT_KNOWLEDGE_REQUIRED', messageId: 'user-1', choices: [{ id: 'finance', name: 'Finance' }] }, { status: 409 });
    };
    const call = (id: string | null) =>
        knowledgeChoiceFetch(request, async (chatId, options) => {
            assert.equal(chatId, draft.chatId);
            assert.equal(options[0]?.id, 'finance');
            return id;
        })('/api/chat', { method: 'POST', body: JSON.stringify(draft) });
    assert.equal(await (await call('finance')).text(), 'ok');
    assert.deepEqual(requests, [
        draft,
        { ...draft, analysisScope: { ...draft.analysisScope, knowledgeMode: 'manual', knowledgeModelId: 'finance', knowledgeModelIds: ['finance'] } },
    ]);
    for (const id of [null, 'not-offered']) assert.equal(await (await call(id)).text(), knowledgeCancelled);
    assert.equal(requests.length, 4);
});

import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import type { ActionContext, ActionDefinition } from '@dory/actions';
import type { WebActionServices } from '@/lib/actions/server/types';
import { suggestDocumentMerge } from '@/lib/server/knowledge-memory/merge';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { candidateMergeActions } = await import('@/lib/actions/server/domains/knowledge/candidate-merge');

test('a model can propose a localized replacement, while unrelated paragraphs survive and conflicts remain visible', async () => {
    const oldText = 'Count all orders.';
    const experience = 'Exclude test orders.';
    const previous = ['# Orders', oldText, 'Refunds use their settlement date.'].join('\n\n');
    const newText = 'Count all orders excluding test orders.';
    const merged = await suggestDocumentMerge(previous, experience, async prompt => {
        assert.match(prompt, /Exclude test orders/);
        assert.match(prompt, /Refunds use their settlement date/);
        return { oldText, newText, conflict: true };
    });
    assert.deepEqual(merged, { contentText: previous.replace(oldText, newText), manual: false, conflict: true });
    const one = await suggestDocumentMerge(oldText, experience, async () => ({ oldText, newText, conflict: false }));
    assert.equal(one.contentText, newText);
    const created = await suggestDocumentMerge('', experience, async () => ({ oldText: '', newText, conflict: false }));
    assert.equal(created.contentText, newText);
});

test('invalid patches, sensitive documents and unavailable models preserve the original for manual review', async () => {
    const original = 'Count all orders.\n\nCount all orders.';
    const text = 'Exclude test orders.';
    for (const generate of [
        async () => ({ oldText: 'Count all orders.', newText: text, conflict: false }),
        async () => ({ oldText: 'Absent', newText: text, conflict: false }),
        async () => ({ oldText: '', newText: 'password=secret', conflict: false }),
        async () => {
            throw new Error('offline');
        },
    ]) {
        const merged = await suggestDocumentMerge(original, text, generate);
        assert.equal(merged.manual, true);
        assert.equal(merged.contentText, original + '\n\n' + text);
    }
    let called = false;
    const merged = await suggestDocumentMerge('Private: person@company.example', text, async () => {
        called = true;
        throw new Error();
    });
    assert.equal(merged.manual, true);
    assert.equal(called, false);
});

test('the confirmation proof is bound to both versions and the target, and the current user must still have access', async t => {
    const previousSetting = process.env.DORY_MEMORY_MERGE;
    t.after(() => {
        if (previousSetting === undefined) delete process.env.DORY_MEMORY_MERGE;
        else process.env.DORY_MEMORY_MERGE = previousSetting;
    });
    process.env.DORY_MEMORY_MERGE = 'true';
    const candidate = {
        id: 'candidate',
        revision: 1,
        status: 'pending',
        connectionId: 'source',
        kind: 'business',
        sourceKeys: ['work:message'],
        text: 'Exclude test orders.',
        knowledgeModelId: 'finance',
        target: { connectionId: 'source' },
    };
    const sources = [{ connectionId: 'source' }];
    const models = ['finance', 'ops', 'blocked'].map(id => ({ id, name: id, dataSources: id === 'blocked' ? [...sources, { connectionId: 'private' }] : sources }));
    const writes: unknown[] = [];
    const permissions = { connection: { read: true }, data: { read: true }, work: { read: true }, knowledge: { read: true, write: true } };
    const ctx = {
        organizationId: 'org',
        userId: 'author',
        actor: { id: 'author', type: 'user' },
        runtime: 'web',
        access: { isMember: true, permissions, sourceScope: { read: ['source'] } },
        services: {
            req: {},
            db: {
                connections: { getById: async () => ({ connection: { id: 'source' } }) },
                knowledge: {
                    candidates: { get: async () => candidate },
                    getModel: async () => ({ dataSources: sources }),
                    listModels: async () => models,
                    getKnowledgeSource: async ({ knowledgeModelId }: { knowledgeModelId: string }) => ({
                        fileName: 'Metric.md',
                        format: 'markdown',
                        currentRevision: 3,
                        contentText: knowledgeModelId + ' existing example SELECT 1 FROM orders',
                        connectionId: 'source',
                    }),
                    writeback: {
                        candidateTargets: async (_owner: unknown, _candidate: unknown, eligible: typeof models) =>
                            eligible.map(m => ({ id: m.id, name: m.name, sharedEntry: false, documents: [{ id: m.id + '-doc', fileName: 'Metric.md', path: 'Metric.md' }] })),
                        confirmCandidateDocument: async (input: unknown) => {
                            writes.push(input);
                            return { sourceId: 'ops-doc', revision: 4, knowledgeModelId: 'ops' };
                        },
                    },
                },
            },
        },
    } as unknown as ActionContext<WebActionServices>;
    const [list, generate, confirm] = candidateMergeActions;
    const invoke = async <Input, Output>(action: ActionDefinition<Input, Output, WebActionServices>, input: unknown) => {
        assert.deepEqual(action.exposure.actors, ['user']);
        const value = await action.handler(ctx, action.inputSchema.parse(input));
        return action.outputSchema.parse(value);
    };
    const ref = { id: candidate.id, revision: 1 };
    const choices = await invoke(list, ref);
    assert.deepEqual(
        choices.map(c => c.id),
        ['finance', 'ops'],
    );
    const target = { ...ref, knowledgeModelId: 'ops', sourceId: 'ops-doc', fileName: 'Metric.md' };
    const preview = await invoke(generate, target);
    assert.match(preview.previousText, /^ops /);
    assert.equal(preview.manual, true);
    assert.equal(writes.length, 0);
    const submit = { ...target, token: preview.token, expectedRevision: preview.expectedRevision, contentText: 'Final wording by user', requestId: 'request' };
    await assert.rejects(invoke(confirm, { ...submit, knowledgeModelId: 'finance', sourceId: 'finance-doc' }));
    await assert.rejects(invoke(confirm, { ...submit, expectedRevision: 2 }));
    await assert.rejects(invoke(generate, { ...target, sourceId: null, fileName: 'RULES.md' }));
    candidate.revision++;
    await assert.rejects(invoke(confirm, submit));
    candidate.revision--;
    permissions.knowledge.write = false;
    await assert.rejects(invoke(confirm, submit));
    permissions.knowledge.write = true;
    permissions.work.read = false;
    await assert.rejects(invoke(confirm, submit));
    permissions.work.read = true;
    process.env.DORY_MEMORY_MERGE = 'false';
    await assert.rejects(invoke(confirm, submit));
    process.env.DORY_MEMORY_MERGE = 'true';
    assert.equal(writes.length, 0);
    await invoke(confirm, submit);
    assert.equal(writes.length, 1);
    assert.equal((writes[0] as { contentText: string }).contentText, submit.contentText);
    assert.doesNotMatch(JSON.stringify(writes), /work:message|Exclude test orders/);
});

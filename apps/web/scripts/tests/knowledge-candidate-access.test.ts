import assert from 'node:assert/strict';
import test from 'node:test';
import type { DBService } from '@dory/database';
import type { Candidate, CandidateCapture } from '@dory/shared/types/knowledge-candidate';
import { candidateActions } from '../../lib/actions/server/domains/knowledge/candidates';
import { captureCorrection } from '../../lib/server/knowledge-memory/capture';

const owner = { organizationId: 'org', userId: 'alice' };
const target = { connectionId: 'news', database: 'main', schema: null, table: 'rankings' };
const example = { text: '不对，统计文章数量需要按 story_id 去重。', ...owner, model: 'fixture', modelName: 'test' };
function fixture() {
    const saved: Candidate[] = [];
    const db = {
        connections: { getById: async () => ({ connection: { id: 'news' } }) },
        knowledge: {
            getModel: async ({ knowledgeModelId }: { knowledgeModelId: string }) => ({
                dataSources: [{ connectionId: 'news' }, ...(knowledgeModelId === 'hidden' ? [{ connectionId: 'private' }] : [])],
            }),
            candidates: {
                capture: async (input: CandidateCapture) => {
                    const value: Candidate = {
                        ...input,
                        sourceModelId: input.knowledgeModelId,
                        createdAt: new Date().toISOString(),
                        status: 'pending',
                        revision: 1,
                        id: 'c-' + saved.length,
                        scope: input.kind === 'preference' ? 'personal' : input.knowledgeModelId ? 'model' : 'unassigned',
                        muted: false,
                        sourceKeys: [input.sourceKey],
                    };
                    saved.push(value);
                    return value;
                },
                list: async (input: typeof owner) => {
                    assert.equal(input.userId, owner.userId);
                    return saved;
                },
                get: async (input: { id: string }) => saved.find(row => row.id === input.id),
                update: async (input: { id: string }) => saved.find(row => row.id === input.id),
            },
        },
    } as unknown as DBService;
    const ctx = {
        ...owner,
        runtime: 'web',
        actor: { type: 'user', id: owner.userId },
        access: { isMember: true, permissions: { connection: { read: true }, data: { read: true }, knowledge: { read: true, write: false } }, sourceScope: { read: ['news'] } },
        services: { db, req: {} },
    };
    async function invoke(actionId: string, raw: unknown) {
        const action = candidateActions.find(a => a.id === actionId)!;
        assert.deepEqual(action.exposure.actors, ['user']);
        const input = action.inputSchema.parse(raw);
        return action.outputSchema.parse(await action.handler(ctx as never, input as never));
    }
    return { ctx, db, saved, invoke };
}

test('private corrections use verified assistant messages and reject ambiguous objects', async () => {
    const { db, saved } = fixture();
    const source = { messageId: 'response', connectionId: 'news', target, useModel: false };
    assert.equal(await captureCorrection(db, example, { ...source, ambiguous: true }), undefined);
    assert.equal(await captureCorrection(db, example, { ...source, connectionId: 'other' }), undefined);
    assert.equal(await captureCorrection(db, { ...example, text: '这次看最近七天' }, source), undefined);
    await captureCorrection(db, example, source);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].scope, 'unassigned');
    assert.deepEqual(saved[0].sourceKeys, ['work:response']);
    await captureCorrection(db, { ...example, text: '以后默认用中文回答。' }, { ...source, messageId: 'prefs' });
    assert.equal(saved[1].scope, 'personal');
    assert.equal(saved[1].target, null);
    assert.equal(saved[1].connectionId, null);
});
test('private updates recheck the persisted source and all model links even for knowledge readers', async () => {
    const { db, ctx, saved, invoke } = fixture();
    await captureCorrection(db, example, { messageId: 'response', connectionId: 'news', target, useModel: false });
    const update = (knowledgeModelId: string) => invoke('knowledge.updateCandidate', { id: saved[0].id, action: 'associate', expectedRevision: 1, knowledgeModelId });
    await update('visible');
    await assert.rejects(update('hidden'));
    const list = () => invoke('knowledge.listCandidates', { sourceKeys: ['work:response'] });
    assert.deepEqual(await list(), saved);
    ctx.access.sourceScope.read = [];
    assert.deepEqual(await list(), []);
    await assert.rejects(update('visible'));
    ctx.actor.id = 'bob';
    await assert.rejects(list());
    await assert.rejects(invoke('knowledge.listCandidates', { preferences: true, userId: 'alice' }));
});

test('a storage timezone belongs to the known database and an unknown table cannot widen a partition constraint', async () => {
    const { db, saved } = fixture();
    const source = { messageId: 'timezone', connectionId: 'news', useModel: false };
    const time = { ...example, text: '这个数据库的时间都是 UTC' };
    assert.equal(await captureCorrection(db, time, source), undefined);
    await captureCorrection(db, time, { ...source, target });
    assert.deepEqual(saved[0].target, { ...target, table: null });
    assert.equal(await captureCorrection(db, { ...example, text: '这个表很大，记得加分区条件' }, source), undefined);
    assert.equal(saved.length, 1);
});

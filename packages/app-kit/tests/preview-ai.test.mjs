import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { previewAi } from '../src/preview-ai.mjs';

test('offline retrieval uses deterministic vectors and field-scoped rerank projections', async () => {
    const ai = previewAi();
    const models = await ai.run('data', 'ai.listModels', {});
    const embedding = { text: 'Amber circle', table: 'images', version: 4, modelId: models[0].id, revision: models[0].revision, column: 'text_embedding' };
    const request = { ...embedding, purpose: 'embedding' };
    assert.equal(ai.authorize('data', [], request), false);
    assert.equal(ai.authorize('data', ['ai.embed'], request), true);
    const vector = await ai.run('data', 'ai.embed', embedding);
    assert.equal(vector.length, 64);
    assert.ok(Math.abs(Math.hypot(...vector) - 1) < 1e-6);
    assert.ok(vector[crc32('amber') % 64] > 0);
    await assert.rejects(ai.run('other', 'ai.embed', embedding), /FORBIDDEN/);
    const fields = ['caption'];
    const rank = { text: 'circle', table: 'images', version: 4, modelId: models[1].id, revision: models[1].revision, fields };
    const rowIds = ['3', '1'];
    assert.ok(ai.authorize('data', ['ai.rerank'], { ...rank, purpose: 'rerank', candidateK: 2 }));
    assert.deepEqual(
        await ai.run('data', 'ai.rerank', { ...rank, rowIds }, async projection => {
            assert.deepEqual(projection, { table: 'images', version: 4, fields, rowIds });
            return ['jade square', 'amber circle'];
        }),
        [
            { index: 1, score: 1 },
            { index: 0, score: 0 },
        ],
    );
    for (const patch of [{ rowIds: ['1', '2', '3'] }, { fields: ['other'] }, { version: 1 }])
        await assert.rejects(ai.run('data', 'ai.rerank', { ...rank, rowIds, ...patch }, assert.fail), /FORBIDDEN/);
    ai.clear();
    await assert.rejects(ai.run('data', 'ai.embed', embedding), /FORBIDDEN/);
});

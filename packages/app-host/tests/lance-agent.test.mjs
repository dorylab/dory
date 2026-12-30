import test from 'node:test';
import assert from 'node:assert/strict';
import { lanceInput, readLance } from '../src/lance-agent.ts';

const info = {
    version: 2,
    latest: 3,
    total: 123,
    fields: [
        { name: 'id', kind: 'scalar', type: 'Int32' },
        { name: 'name', kind: 'scalar', type: 'Utf8' },
        { name: 'image', kind: 'binary', type: 'Binary' },
        { name: 'embedding', kind: 'vector', type: 'FixedSizeList[3]<Float32>', dimensions: 3 },
    ],
    indexes: [{ name: 'idx', type: 'IVF_FLAT', columns: ['embedding'], metric: 'cosine' }],
    versions: [{ version: 2, timestamp: '2026-01-01T00:00:00.000Z', total: '123' }],
    tags: [{ name: 'sample', version: 2 }],
};
const base = { workId: 'work1', connectionId: 'app_1', operation: 'search', table: 'records', version: 2 };
const vector = { ...base, mode: 'vector', metric: 'cosine', rowId: '0', vectorColumn: 'embedding' };
const fts = { ...base, mode: 'fts', textColumn: 'name', text: 'bottle' };
const results = {
    rows: [{ rowId: '1', row: { id: 2, name: 'data:image/png;base64,bad', embedding: [1, 2, 3], image: 'secret' }, distance: 0.1 }],
    plan: 'secret',
    sdkCode: 'secret',
};
test('fixed allowlist rejects SQL, vectors, unbounded requests and unprojectable columns', async () => {
    for (const patch of [{ sql: 'select 1' }, { operation: 'invoke' }, { limit: 21 }, { vector: [1, 2, 3] }, { workId: '' }, { requestId: 1 }]) {
        assert.equal(lanceInput.safeParse({ ...base, ...patch }).success, false);
    }
    for (const patch of [{ columns: ['embedding'] }, { columns: ['image'] }, { rowId: undefined }, { metric: undefined }, { version: 1 }]) {
        await assert.rejects(readLance({ ...vector, ...patch }, async () => info));
    }
});
test('describe returns metadata and search projects scalar values with pinned low-volume replay', async () => {
    const metadata = await readLance({ ...base, operation: 'describe' }, async () => info);
    assert.equal(metadata.data.indexes[0].metric, 'cosine');
    assert.equal(metadata.data.tags[0].name, 'sample');
    for (const input of [vector, fts, { ...vector, ...fts, mode: 'hybrid' }]) {
        const calls = [];
        const out = await readLance(input, async request => {
            calls.push(request.params.method);
            return request.params.method === 'describeSnapshot' ? info : results;
        });
        assert.deepEqual(calls, ['describeSnapshot', 'searchRows']);
        assert.equal(out.replay.version, 2);
        assert.equal(out.replay.mode, input.mode);
        assert.deepEqual(out.replay.columns, ['id', 'name']);
        assert.deepEqual(out.data.rows, [{ rowId: '1', distance: 0.1, row: { id: 2, name: null } }]);
        assert.doesNotMatch(JSON.stringify(out), /secret|data:image|workId/);
    }
});
test('table enumeration and row retrieval support pagination without producing search replays', async () => {
    const listing = await readLance({ ...base, operation: 'list_tables', offset: 1 }, async request => {
        assert.equal(request.method, 'listTables');
        return ['a', 'b'];
    });
    assert.deepEqual(listing.data, { tables: ['b'], total: 2 });
    const result = await readLance({ ...base, operation: 'query', offset: 10, limit: 3 }, async request => {
        if (request.params.method === 'describeSnapshot') return info;
        assert.equal(request.params.method, 'queryRows');
        assert.equal(request.params.args.offset, 10);
        return { ...results, hasMore: true, nextOffset: 11 };
    });
    assert.equal(result.data.nextOffset, 11);
    assert.equal(result.replay, undefined);
});

test('compare_search keeps the metric, filter and version constant and strips explain details', async () => {
    const input = { ...vector, operation: 'compare_search', limit: 3, filter: [{ column: 'id', op: 'gte', value: '2' }] };
    const calls = [];
    const sample = (ids, path, plan) => ({ path, rows: ids.map(rowId => ({ rowId, row: { id: rowId } })), plan, elapsedMs: 1 });
    const out = await readLance(input, async ({ params }) => {
        if (params.method === 'describeSnapshot') return info;
        calls.push(params.args);
        return params.args.exact
            ? sample(['2', '1', '3'], 'scan', '  KNNVectorDistance secret')
            : sample(['1', '2', '4'], 'mixed', 'ANNIvfPartition secret\nSecretValue\n  UnionExec');
    });
    assert.deepEqual(calls, [out.replay, { ...out.replay, exact: true }]);
    assert.deepEqual(calls[0].filter, input.filter);
    assert.equal(calls[1].version, 2);
    assert.equal(calls[1].metric, 'cosine');
    assert.deepEqual(out.data.operators, ['ANNIvfPartition', 'UnionExec']);
    assert.deepEqual(out.data.comparison.exact.operators, ['KNNVectorDistance']);
    assert.deepEqual(out.data.comparison.missing, ['3']);
    assert.deepEqual(out.data.comparison.added, ['4']);
    assert.equal(out.data.comparison.rankChanges.length, 2);
    assert.equal(out.data.comparison.recall, 2 / 3);
    assert.doesNotMatch(JSON.stringify(out), /secret/i);
    for (const [path, fallback, ids, reason] of [
        ['scan', 'scan', ['1'], 'NO_INDEX_PATH'],
        ['index', 'unknown', ['1'], 'EXACT_PATH_UNVERIFIED'],
        ['index', 'scan', [], 'EMPTY_REFERENCE'],
    ]) {
        const { data } = await readLance(input, async ({ params }) => (params.method === 'describeSnapshot' ? info : sample(ids, params.args.exact ? fallback : path)));
        assert.equal(data.comparison.reason, reason);
        assert.equal(data.comparison.recall, null);
    }
    await assert.rejects(
        readLance({ ...fts, operation: 'compare_search' }, async () => info),
        /INVALID_VECTOR_SEARCH/,
    );
});

test('Lance preserves an empty scalar schema and distinguishes clipping from an explicit search range', async () => {
    const { normalizeLanceResult } = await import('../src/work-agent.ts');
    const run = async (input, response, total = 0) => {
        const { data } = await readLance(input, async request => {
            if (request.params.method === 'describeSnapshot') return { ...info, total };
            if (input.topK) assert.equal(request.params.args.limit, Math.min(input.topK, 20));
            return response;
        });
        return normalizeLanceResult(input, { ...data, connectionId: input.connectionId });
    };
    const query = { ...base, operation: 'query' };
    const empty = await run(query, { rows: [], hasMore: false });
    assert.equal(empty.scope, 'complete');
    assert.deepEqual(empty.columns, [
        { name: 'id', type: 'Int32' },
        { name: 'name', type: 'Utf8' },
    ]);
    assert.equal((await run(query, { rows: [], hasMore: false }, 10)).scope, 'partial');
    const matched = { rows: [{ rowId: '1', row: { id: 1, name: 'first' }, distance: 0.1 }], path: 'index' };
    assert.equal((await run({ ...vector, topK: 1 }, matched)).scope, 'topK');
    assert.equal((await run({ ...vector, topK: 21 }, matched)).scope, 'partial');
    assert.equal((await run({ ...vector, topK: 1 }, results)).scope, 'partial');
});

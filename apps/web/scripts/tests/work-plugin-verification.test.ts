import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { verifyStudio } from '@dory/app-host/legacy-work-verification';

const require = createRequire(import.meta.url);
const serverOnlyPath = require.resolve('server-only');
require.cache[serverOnlyPath] = { id: serverOnlyPath, filename: serverOnlyPath, loaded: true, exports: {} } as NodeJS.Module;
const { verifyWithModel } = await import('@/lib/server/work-plugin-verification');
const signal = new AbortController().signal;

test('a repeated model tool call performs a single read and cannot override contradictory evidence', async () => {
    let reads = 0;
    const result = await verifyWithModel(
        async () => {
            reads++;
            return 'mismatch';
        },
        async read => {
            await Promise.all([read(), read()]);
            return { model: 'test', answer: 'matched' };
        },
    );
    assert.deepEqual(result, { status: 'mismatch' });
    assert.equal(reads, 1);
});

test('model failures fall back to a read, but failed reads never count as confirmation', async () => {
    const unavailable = async (): Promise<never> => {
        throw Error('unavailable');
    };
    assert.deepEqual(await verifyWithModel(async () => 'matched', unavailable), { status: 'matched' });
    assert.deepEqual(
        await verifyWithModel(unavailable, async read => {
            await read();
            return { model: 'test', answer: 'matched' };
        }),
        { status: 'inconclusive' },
    );
    assert.deepEqual(
        await verifyWithModel(
            async () => 'matched',
            async () => ({ answer: 'matched', model: 'test' }),
        ),
        { status: 'matched' },
    );
});

test('MongoDB read-back binds the reviewed ID and compares typed BSON, never leaking the document', async () => {
    const input = { connectionId: 'app_m', driver: 'mongodb', table: 'shop.orders', operation: 'insert', id: 'A', values: { amount: 18 } } as const;
    const verify = (value: unknown) =>
        verifyStudio(
            input,
            async call => {
                assert.deepEqual(call, { method: 'invoke', params: { method: 'getDocument', args: { database: 'shop', collection: 'orders', id: 'A' } } });
                return { document: { _id: 'A', amount: value, extra: 'private' } };
            },
            signal,
        );
    assert.deepEqual(await verify({ $numberInt: '18' }), { verdict: 'matched' });
    assert.deepEqual(await verify('18'), { verdict: 'mismatch' });
    await assert.rejects(
        verifyStudio(
            { ...input, operation: 'delete', version: 'a'.repeat(64) },
            async () => {
                throw Error('offline');
            },
            signal,
        ),
    );
});

test('Elasticsearch partial search cannot confirm a delete and mismatched fields do not pass', async () => {
    const input = { driver: 'elasticsearch', table: 'orders', connectionId: 'app_es', id: 'A' } as const;
    await assert.rejects(
        verifyStudio(
            { ...input, operation: 'delete', version: { seqNo: 1, primaryTerm: 1 } },
            async () => ({
                rows: [],
                total: { relation: 'eq', value: 0 },
                timedOut: false,
                shards: { failed: 1, successful: 1 },
            }),
            signal,
        ),
    );
    assert.deepEqual(
        await verifyStudio(
            { ...input, operation: 'update', version: { seqNo: 1, primaryTerm: 1 }, values: { status: 'paid' } },
            async () => ({ document: { status: 'open' } }),
            signal,
        ),
        { verdict: 'mismatch' },
    );
});

test('LanceDB refuses ambiguous snapshots and checks vector contents beyond row counts', async () => {
    const input = { connectionId: 'app_l', driver: 'lancedb' as const, table: 'orders', operation: 'insert' as const, version: 9, values: { vector: [1, 2] } };
    const verify = (version: number) =>
        verifyStudio(
            input,
            async call => {
                if (call.method !== 'invoke') throw Error('unexpected call');
                const { method, args } = call.params;
                const old = args.version === 9;
                if (method === 'describeSnapshot')
                    return { version: old ? 9 : version, total: old ? 0 : 1, fields: [{ name: 'vector', kind: 'vector', type: 'FixedSizeList[2]<Float32>' }] };
                if (method === 'queryRows') return { rows: old ? [] : [{ rowId: '5' }], hasMore: false };
                assert.equal(method, 'readRow');
                return { vector: [1, 3] };
            },
            signal,
        );
    assert.deepEqual(await verify(11), { verdict: 'inconclusive' });
    assert.deepEqual(await verify(10), { verdict: 'mismatch' });
});

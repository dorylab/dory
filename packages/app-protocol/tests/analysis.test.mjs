import assert from 'node:assert/strict';
import test from 'node:test';
import { tableMetadataSchema, tableResultSchema } from '@getdory/app-protocol';
import { tableContinuationSchema, tableMetadata, tableResult } from '@getdory/app-protocol/driver';

const id = { name: 'id', type: 'BIGINT' };
const amount = { name: '  amount  ', type: 'DECIMAL(38, 6)', nullable: true };
const columns = [id, amount, { name: 'extra', type: 'JSON' }];
const rows = [{ id: '9999999999999999999', '  amount  ': '100000000000000000.123456', extra: { nested: [true, null, 12.2] } }];
const input = { columns, rows, scope: 'complete', replayable: true };

test('typed tabular reads preserve exact values, column names, ordering and empty schemas', () => {
    const result = tableResult(input);
    assert.deepEqual(result, { kind: 'dory.table.v1', ...input });
    assert.deepEqual(tableResultSchema.parse(JSON.parse(JSON.stringify(result))).rows, rows);
    assert.deepEqual(tableResult({ ...input, rows: [] }).columns, columns);
    assert.equal(tableResult({ ...input, rows: [{ ...rows[0], '  amount  ': null }] }).rows[0]['  amount  '], null);
});

test('the driver cannot inject source context, omit cells or silently round integer IDs', () => {
    for (const patch of [
        { connectionId: 'app_other' },
        { source: 'private' },
        { columns: [] },
        { columns: [id, id] },
        { columns: [{ ...id, name: 'constructor' }] },
        { columns: [{ ...id, name: ' ' }] },
        { rows: [{ id: '1' }] },
        { rows: [{ ...rows[0], extraField: 10 }] },
        ...[Number.MAX_SAFE_INTEGER + 1, Infinity, undefined, 123n].map(value => ({ rows: [{ ...rows[0], id: value }] })),
        { topK: 1 },
        { scope: 'topK' },
        { scope: 'unknown' },
    ])
        assert.throws(() => tableResult({ ...input, ...patch }));
    assert.equal(tableResultSchema.safeParse(input).success, false);
});

test('continuation pages require stable row keys, version, valid offsets and exact totals', () => {
    const page = { offset: 0, total: 3, rowKey: 'id', nextCursor: 'next' };
    const first = { ...input, page, scope: 'partial', version: 'v1' };
    assert.deepEqual(tableResult(first).page, page);
    assert.deepEqual(tableContinuationSchema.parse({ cursor: page.nextCursor, version: first.version }), { cursor: 'next', version: 'v1' });
    for (const patch of [
        { scope: 'complete' },
        { version: undefined },
        { rows: [] },
        { page: { ...page, rowKey: 'extra' } },
        { page: { ...page, rowKey: 'not_returned' } },
        { page: { ...page, offset: 3 } },
        { page: { ...page, nextCursor: '' } },
    ])
        assert.throws(() => tableResult({ ...first, ...patch }));
});

test('metadata records declared or sampled origin independently from field coverage', () => {
    const input = { columns, coverage: 'partial', origin: 'sampled' };
    assert.deepEqual(tableMetadata(input), { ...input, version: 1 });
    for (const patch of [{ coverage: undefined }, { origin: 'inferred' }, { version: 2 }, { rows }]) {
        assert.equal(tableMetadataSchema.safeParse({ version: 1, ...input, ...patch }).success, false);
    }
});

test('bounded result pages bind the query, schema and data across driver sessions', async () => {
    const { tableResultPage } = await import('@getdory/app-protocol/driver');
    const data = {
        columns: [{ name: '_rowNumber', type: 'text' }],
        rows: Array.from({ length: 120 }, (_, i) => ({ _rowNumber: String(i) })),
        identity: { table: 'orders' },
        replayable: true,
    };
    const first = await tableResultPage(data);
    assert.equal(first.page.rowKey, '__rowNumber');
    assert.equal(first.page.total, 120);
    const doryPage = { cursor: first.page.nextCursor, version: first.version };
    const second = await tableResultPage({ ...data, doryPage });
    const last = await tableResultPage({ ...data, doryPage: { ...doryPage, cursor: second.page.nextCursor } });
    assert.deepEqual(
        [first, second, last].map(r => r.rows.length),
        [50, 50, 20],
    );
    assert.equal(last.page.nextCursor, undefined);
    assert.equal(last.rows.at(-1).__rowNumber, 120);
    for (const patch of [
        { identity: { table: 'other' } },
        { rows: data.rows.slice(0, 110) },
        { columns: [{ name: '_rowNumber', type: 'JSON' }] },
        { partial: true },
        { pageSize: 25 },
    ]) {
        await assert.rejects(tableResultPage({ ...data, doryPage, ...patch }), /SNAPSHOT_CHANGED/);
    }
    const partial = await tableResultPage({ ...data, partial: true });
    assert.equal(partial.scope, 'partial');
    assert.equal(partial.replayable, false);
    assert.equal(partial.page, undefined);
    const large = await tableResultPage({ ...data, rows: [{ _rowNumber: 'a'.repeat(25000) }, { _rowNumber: 'b'.repeat(25000) }] });
    assert.equal(large.page.nextCursor, '1');
    assert.equal(JSON.stringify(large).length < 48000, true);
    await assert.rejects(tableResultPage({ ...data, rows: [{ _rowNumber: 'a'.repeat(50000) }] }), /RESULT_ROW_TOO_LARGE/);
});
